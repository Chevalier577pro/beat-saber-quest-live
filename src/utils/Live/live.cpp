#include "live.hpp"
#include "spectator-output.hpp"
#include "game-avatar.hpp"
#include "vivify-support.hpp"

#include "config.hpp"
#include "main.hpp"
#include "beatsaber-hook/shared/utils/hooking.hpp"
#include "hollywood/shared/CustomTypes/CameraCapture.hpp"
#include "GlobalNamespace/BloomPrePass.hpp"
#include "GlobalNamespace/BloomPrePassEffectContainerSO.hpp"
#include "GlobalNamespace/BloomPrePassRendererSO.hpp"
#include "GlobalNamespace/MainEffectContainerSO.hpp"
#include "GlobalNamespace/MainEffectController.hpp"
#include "GlobalNamespace/VRController.hpp"
#include "GlobalNamespace/VRCenterAdjust.hpp"
#include "GlobalNamespace/PlayerTransforms.hpp"
#include "UnityEngine/Behaviour.hpp"
#include "UnityEngine/Application.hpp"
#include "UnityEngine/Camera.hpp"
#include "UnityEngine/CameraClearFlags.hpp"
#include "UnityEngine/Collider.hpp"
#include "UnityEngine/Color32.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Material.hpp"
#include "UnityEngine/Mesh.hpp"
#include "UnityEngine/MeshFilter.hpp"
#include "UnityEngine/PrimitiveType.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/Rendering/GraphicsDeviceType.hpp"
#include "UnityEngine/RenderTexture.hpp"
#include "UnityEngine/RenderTextureFormat.hpp"
#include "UnityEngine/RenderTextureReadWrite.hpp"
#include "UnityEngine/Renderer.hpp"
#include "UnityEngine/Shader.hpp"
#include "UnityEngine/StereoTargetEyeMask.hpp"
#include "UnityEngine/SystemInfo.hpp"
#include "UnityEngine/Time.hpp"
#include "UnityEngine/TextureWrapMode.hpp"
#include "UnityEngine/FilterMode.hpp"
#include "UnityEngine/Transform.hpp"
#include "System/Type.hpp"
#include "UnityEngine/XR/XRNode.hpp"
#include "utils/quest_discord.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <fstream>
#include <mutex>
#include <regex>
#include <thread>
#include <vector>
#include "nlohmann/json.hpp"
#include <unistd.h>

namespace {
    using namespace UnityEngine;
    using GlobalNamespace::VRController;
    using Clock = std::chrono::steady_clock;
    using Bytes = std::vector<uint8_t>;

    constexpr auto settingsPath = "/sdcard/ModData/com.beatgames.beatsaber/Mods/DiscordRichPresence/live.json";
    constexpr size_t maxSegmentSize = 1'500'000;
    constexpr int frameRate = 24;
    std::mutex activityMutex;
    std::string activitySnapshot;

    struct Settings {
        std::string url;
        std::string key;
    };

    Settings ReadSettings() {
        std::ifstream input(settingsPath, std::ios::binary);
        std::array<char, 2048> buffer;
        input.read(buffer.data(), buffer.size());
        if (!input.eof()) return {};
        const auto parsed = nlohmann::json::parse(buffer.data(), buffer.data() + input.gcount(), nullptr, false);
        if (!parsed.is_object()) return {};
        if (!parsed.contains("url") || !parsed["url"].is_string() ||
            !parsed.contains("publishKey") || !parsed["publishKey"].is_string()) return {};
        Settings settings{parsed["url"].get<std::string>(), parsed["publishKey"].get<std::string>()};
        while (settings.url.ends_with('/')) settings.url.pop_back();
        static const std::regex origin(R"(^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/[A-Za-z0-9._~-]+)*$)");
        static const std::regex key(R"(^[A-Za-z0-9_+/-]{32,128}={0,2}$)");
        if (!std::regex_match(settings.url, origin) || !std::regex_match(settings.key, key)) return {};
        return settings;
    }

    struct Session {
        const Settings settings;
        const std::string id;
        std::atomic<Clock::rep> povLastSeen{};
        std::atomic<int> streamMode{};
        std::mutex mutex;
        std::condition_variable changed;
        Bytes pending;
        bool stopped = false;
        mutable std::mutex urlMutex;
        std::string currentUrl;

        explicit Session(Settings config)
            : settings(std::move(config)),
              id(fmt::format("{:016x}{:08x}", Clock::now().time_since_epoch().count(),
                             static_cast<unsigned>(getpid()))),
              currentUrl(settings.url) {}

        std::string Url() const {
            std::lock_guard lock(urlMutex);
            return currentUrl;
        }

        bool PovActive() const {
            const auto value = povLastSeen.load();
            return value != 0 && Clock::now() - Clock::time_point(Clock::duration(value)) < std::chrono::seconds(10);
        }

        bool LegacyPovActive() const { return streamMode.load() == 1 && PovActive(); }

        void Queue(Bytes bytes) {
            std::lock_guard lock(mutex);
            if (stopped) return;
            pending = std::move(bytes);
            changed.notify_one();
        }

        void Stop() {
            std::lock_guard lock(mutex);
            stopped = true;
            changed.notify_one();
        }

        void Run() {
            int previousStatus = 0;
            auto nextCheck = Clock::now();
            auto nextShaderCheck = Clock::now();
            std::string lastActivity;
            auto nextActivityAttempt = Clock::now();
            int previousActivityStatus = 0;
            auto nextResolve = Clock::now();
            const bool discovery = settings.url.find(".github.io") != std::string::npos;
            while (true) {
                Bytes work;
                {
                    std::unique_lock lock(mutex);
                    changed.wait_until(lock, std::min(nextCheck, Clock::now() + std::chrono::seconds(1)), [this] { return stopped || !pending.empty(); });
                    if (stopped) return;
                    work.swap(pending);
                }
                // The workflow can publish a new quick-tunnel address while the
                // game is open. Refresh it without blocking the Unity thread.
                if (discovery && Clock::now() >= nextResolve) {
                    auto resolved = QuestLive::ResolveUrl(settings.url);
                    if (!resolved.empty()) {
                        std::lock_guard lock(urlMutex);
                        currentUrl = std::move(resolved);
                    }
                    nextResolve = Clock::now() + std::chrono::seconds(60);
                }
                const auto url = Url();
                if (Clock::now() >= nextShaderCheck) {
                    try {
                        VivifySupport::PrepareSingleViewMaps();
                    } catch (const std::exception& error) {
                        logger.warn("Quest Live could not prepare Vivify camera shaders: {}", error.what());
                    }
                    nextShaderCheck = Clock::now() + std::chrono::seconds(30);
                }
                if (Clock::now() >= nextCheck) {
                    const auto status = QuestLive::PovStatus(url);
                    if (status >= 0) {
                        streamMode = status;
                        povLastSeen = status > 0 ? Clock::now().time_since_epoch().count() : 0;
                    }
                    nextCheck = Clock::now() + std::chrono::seconds(3);
                }
                std::string activity;
                {
                    std::lock_guard lock(activityMutex);
                    activity = activitySnapshot;
                }
                if (!activity.empty() && activity != lastActivity && Clock::now() >= nextActivityAttempt) {
                    const auto bytes = std::span(reinterpret_cast<const uint8_t*>(activity.data()), activity.size());
                    const int status = QuestLive::Upload(url + "/api/ingest/activity", settings.key, id, bytes);
                    if (status == 204) lastActivity = std::move(activity);
                    else nextActivityAttempt = Clock::now() + std::chrono::seconds(3);
                    if (status != previousActivityStatus) {
                        logger.info("Live activity upload HTTP {}", status);
                        previousActivityStatus = status;
                    }
                }
                if (!work.empty() && LegacyPovActive()) {
                    const auto status = QuestLive::Upload(url + "/api/ingest/avatar", settings.key, id, work);
                    if (status != previousStatus) {
                        logger.info("Live spectator upload HTTP {}", status);
                        previousStatus = status;
                    }
                }
            }
        }
    };

    // MediaCodec emits Annex B access units. A segment starts on an IDR and
    // includes the current parameter sets so playback can begin mid-session.
    class Gop {
    public:
        void Push(const std::shared_ptr<Session>& session, const uint8_t* data, size_t size) {
            if (!data || size < 5 || size > maxSegmentSize) return;
            bool keyframe = false;
            bool hasSlice = false;
            for (size_t start = FindNal(data, size, 0); start < size;) {
                const size_t header = start + (data[start + 2] == 1 ? 3 : 4);
                if (header >= size) break;
                const size_t end = FindNal(data, size, header + 1);
                const int type = data[header] & 31;
                if (type == 7) sps.assign(data + start, data + end);
                if (type == 8) pps.assign(data + start, data + end);
                keyframe |= type == 5;
                hasSlice |= type == 1 || type == 5;
                start = end;
            }
            if (!hasSlice) return;
            if (keyframe) {
                if (!segment.empty()) session->Queue(std::move(segment));
                segment.clear();
                started = !sps.empty() && !pps.empty();
                frames = 0;
            }
            if (!started) return;
            const size_t prefixSize = keyframe ? sps.size() + pps.size() : 0;
            const size_t payloadSize = size + prefixSize;
            if (segment.size() + 4 + payloadSize > maxSegmentSize || ++frames > frameRate * 5) {
                started = false;
                segment.clear();
                return;
            }
            for (int shift = 24; shift >= 0; shift -= 8) segment.push_back(payloadSize >> shift);
            if (keyframe) {
                segment.insert(segment.end(), sps.begin(), sps.end());
                segment.insert(segment.end(), pps.begin(), pps.end());
            }
            segment.insert(segment.end(), data, data + size);
        }

    private:
        static size_t FindNal(const uint8_t* data, size_t size, size_t from) {
            for (size_t i = from; i + 3 < size; ++i) {
                if (data[i] == 0 && data[i + 1] == 0 &&
                    (data[i + 2] == 1 || (data[i + 2] == 0 && data[i + 3] == 1))) return i;
            }
            return size;
        }

        Bytes sps;
        Bytes pps;
        Bytes segment;
        int frames = 0;
        bool started = false;
    };

    std::shared_ptr<Session> broadcast;
    UnityW<Camera> headCamera;
    UnityW<Camera> spectatorCamera;
    UnityW<RenderTexture> spectatorTexture;
    int surfaceOutput = 0;
    std::string boundSurface;
    std::string captureSurface;
    Clock::time_point nextSurfacePoll;
    Clock::time_point nextRender;
    Clock::time_point nextEffectPoll;
    int64_t renderedAt = 0;
    std::array<UnityW<VRController>, 2> controllers;
    UnityW<Transform> playerOrigin;
    UnityW<Behaviour> vivifyApplier;
    UnityW<Behaviour> singleViewShaders;
    constexpr int avatarLayer = 30;
    constexpr int firstPersonLayer = 6;
    constexpr int thirdPersonLayer = 3;
    bool restoreHeadMask = false;
    int lastFrame = -1;
    Clock::time_point nextStartAttempt;
    Clock::time_point nextCameraAttempt;
    bool presenceLive = false;
    Vector3 Add(Vector3 a, Vector3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
    Vector3 Subtract(Vector3 a, Vector3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }

    void StopCapture() {
        if (restoreHeadMask && headCamera) {
            headCamera->set_cullingMask(headCamera->get_cullingMask() | (1 << avatarLayer));
        }
        restoreHeadMask = false;
        if (surfaceOutput) SpectatorOutput::Close(surfaceOutput);
        surfaceOutput = 0;
        boundSurface.clear();
        renderedAt = 0;
        nextRender = {};
        if (spectatorCamera) {
            if (auto capture = spectatorCamera->GetComponent<Hollywood::CameraCapture*>()) capture->Stop();
            Object::Destroy(spectatorCamera->get_gameObject().ptr());
        }
        if (spectatorTexture) Object::Destroy(spectatorTexture.ptr());
        spectatorTexture = nullptr;
        GameAvatar::Pause();
        spectatorCamera = headCamera = nullptr;
        playerOrigin = nullptr;
        vivifyApplier = singleViewShaders = nullptr;
    }

    void SyncModEffects() {
        if (Clock::now() < nextEffectPoll) return;
        nextEffectPoll = Clock::now() + std::chrono::milliseconds(500);
        auto destination = spectatorCamera->get_gameObject();
        static const auto applierClass = il2cpp_utils::GetClassFromName("Vivify", "CameraApplier");
        static const auto keywordClass = il2cpp_utils::GetClassFromName("Vivify", "MultipassKeywordController");
        static const auto singleViewClass = il2cpp_utils::GetClassFromName("Vivify", "SingleViewCameraShaders");
        // Resolve optional mod components at runtime, without requiring Vivify
        // to be installed or linking against a specific native C++ class layout.
        const auto mirror = [&](const char* name, Il2CppClass* klass, UnityW<Behaviour>& attached) {
            if (!klass) return;
            auto type = reinterpret_cast<System::Type*>(il2cpp_utils::GetSystemType(klass));
            auto source = headCamera->get_gameObject()->GetComponent(type);
            if (!source && !attached) return;
            if (!attached && source) {
                auto component = destination->AddComponent(type);
                attached = reinterpret_cast<Behaviour*>(component.ptr());
                logger.info("Quest Live attached optional Vivify {}", name);
            }
            if (attached) {
                attached->set_enabled(source && reinterpret_cast<Behaviour*>(source.ptr())->get_enabled());
            }
        };
        mirror("CameraApplier", applierClass, vivifyApplier);
        mirror("MultipassKeywordController", keywordClass, singleViewShaders);
        // Newer Vivify versions provide single-view twins of multiview shaders.
        if (singleViewClass) {
            auto type = reinterpret_cast<System::Type*>(il2cpp_utils::GetSystemType(singleViewClass));
            if (!destination->GetComponent(type)) destination->AddComponent(type);
        }
    }

    void CopyCameraEffects(GameObject* destination) {
        using namespace GlobalNamespace;
        // Both cameras use the same scene effect assets. The spectator
        // prepass allocates its own render data instead of reusing the VR buffer.
        if (auto source = headCamera->GetComponent<BloomPrePass*>();
            source && source->get_enabled() && source->_bloomPrepassRenderer && source->_bloomPrePassEffectContainer) {
            auto prepass = destination->AddComponent<BloomPrePass*>();
            prepass->_bloomPrepassRenderer = source->_bloomPrepassRenderer;
            prepass->_bloomPrePassEffectContainer = source->_bloomPrePassEffectContainer;
            prepass->SetMode(BloomPrePass::Mode::RenderAndSetData);
        }
        if (auto source = headCamera->GetComponent<MainEffectController*>();
            source && source->get_enabled() && source->_mainEffectContainer) {
            auto effect = destination->AddComponent<MainEffectController*>();
            effect->_mainEffectContainer = source->_mainEffectContainer;
            effect->_fadeValue = source->_fadeValue;
        }
    }

    void CreateCamera(const std::shared_ptr<Session>& session, Vector3 position, Quaternion rotation, int mask) {
        auto object = GameObject::New_ctor("Quest Live Spectator");
        object->SetActive(false);
        spectatorCamera = object->AddComponent<Camera*>();
        auto* camera = spectatorCamera.ptr();
        camera->CopyFrom(headCamera.ptr());
        camera->set_enabled(false);
        camera->set_targetTexture(nullptr);
        const auto clear = camera->get_clearFlags();
        if (clear == CameraClearFlags::Depth || clear == CameraClearFlags::Nothing) {
            camera->set_clearFlags(CameraClearFlags::SolidColor);
        }
        camera->set_nearClipPlane(0.13f);
        camera->set_depth(headCamera->get_depth() - 1.0f);
        camera->set_stereoTargetEye(StereoTargetEyeMask::None);
        camera->set_cullingMask(mask);
        camera->get_transform()->SetPositionAndRotation(position, rotation);
        if (playerOrigin) camera->get_transform()->SetParent(playerOrigin->get_parent().ptr(), true);
        camera->ResetProjectionMatrix();
        camera->ResetWorldToCameraMatrix();
        CopyCameraEffects(object);

        if (!captureSurface.empty()) {
            spectatorTexture = RenderTexture::New_ctor(SpectatorOutput::width, SpectatorOutput::height, 24,
                RenderTextureFormat::Default, RenderTextureReadWrite::Default);
            spectatorTexture->set_wrapMode(TextureWrapMode::Clamp);
            spectatorTexture->set_filterMode(FilterMode::Bilinear);
            if (!spectatorTexture->Create()) throw std::runtime_error("Spectator render texture was not created");
            camera->set_targetTexture(spectatorTexture.ptr());
            camera->set_aspect(static_cast<float>(SpectatorOutput::width) / SpectatorOutput::height);
            camera->set_fieldOfView(66.0f);
            camera->set_pixelRect({0, 0, static_cast<float>(SpectatorOutput::width), static_cast<float>(SpectatorOutput::height)});
            camera->set_rect({0, 0, 1, 1});
            const auto texture = reinterpret_cast<uintptr_t>(spectatorTexture->GetNativeTexturePtr().m_value.convert());
            auto window = QuestLive::AcquireSpectatorSurface(captureSurface);
            if (!window) throw std::runtime_error("The capture app did not provide a spectator surface");
            surfaceOutput = SpectatorOutput::Open(window, static_cast<unsigned int>(texture));
            boundSurface = captureSurface;
        } else {
            auto capture = object->AddComponent<Hollywood::CameraCapture*>();
            capture->onOutputUnit = [session, gop = Gop{}](uint8_t* data, size_t size) mutable {
                try {
                    gop.Push(session, data, size);
                } catch (const std::exception&) {
                    logger.warn("Live encoder output was dropped");
                }
            };
            capture->Init(640, 360, frameRate, 1'100'000, 66.0f, false);
        }
        object->SetActive(true);
    }

    bool Enabled() {
        return getConfig().BroadcastLive.GetValue() && getConfig().UseQuestDiscord.GetValue();
    }

    void StartCapture(const std::shared_ptr<Session>& session, UnityW<Camera> camera) {
        headCamera = camera;
        if (auto player = Object::FindObjectOfType<GlobalNamespace::PlayerTransforms*>()) playerOrigin = player->_originTransform;
        auto headPose = headCamera->get_transform();
        const auto position = headPose->get_position();
        const auto spectatorPosition = Add(position, {1.65f, 0.48f, -2.45f});
        const auto focus = Add(position, {0, -0.38f, 1.05f});
        const auto mask = headCamera->get_cullingMask();
        const int avatarBit = 1 << avatarLayer;
        restoreHeadMask = (mask & avatarBit) != 0;
        headCamera->set_cullingMask(mask & ~avatarBit);
        GameAvatar::Start(headPose.ptr(), avatarLayer);
        const int spectatorMask = (mask | avatarBit | (1 << thirdPersonLayer)) & ~(1 << firstPersonLayer);
        CreateCamera(session, spectatorPosition, Quaternion::LookRotation(Subtract(focus, spectatorPosition)), spectatorMask);
        logger.info("Quest Live spectator capture started");
    }

    std::shared_ptr<Session> CurrentSession() {
        auto session = std::atomic_load(&broadcast);
        if (!Enabled()) {
            GameAvatar::Release();
            if (session) {
                session->Stop();
                std::atomic_store(&broadcast, std::shared_ptr<Session>{});
            }
            return {};
        }
        if (session || Clock::now() < nextStartAttempt) return session;
        nextStartAttempt = Clock::now() + std::chrono::seconds(5);
        auto settings = ReadSettings();
        if (settings.url.empty()) return {};
        session = std::make_shared<Session>(std::move(settings));
        std::thread([session] {
            try {
                session->Run();
            } catch (const std::exception&) {
                logger.warn("Quest Live upload worker ended unexpectedly");
            }
        }).detach();
        std::atomic_store(&broadcast, session);
        return session;
    }

    void Tick() {
        const auto session = CurrentSession();
        const bool live = session && session->PovActive();
        if (live != presenceLive) {
            presenceLive = live;
            QuestDiscord::Refresh();
        }
        if (session && Clock::now() >= nextSurfacePoll) {
            captureSurface = QuestLive::SpectatorSession();
            nextSurfacePoll = Clock::now() + std::chrono::milliseconds(750);
        }
        const bool capture = session && (!captureSurface.empty() || session->LegacyPovActive());
        if (!capture || !Application::get_isFocused()) {
            if (spectatorCamera || headCamera) StopCapture();
            return;
        }
        auto current = Camera::get_main();
        if (!current || !headCamera || !spectatorCamera || current.ptr() != headCamera.ptr()
            || boundSurface != captureSurface || (surfaceOutput && SpectatorOutput::Failed(surfaceOutput))) {
            StopCapture();
            if (!current || Clock::now() < nextCameraAttempt) return;
            if (SystemInfo::get_graphicsDeviceType() != Rendering::GraphicsDeviceType::OpenGLES3) return;
            StartCapture(session, current);
        }
        const auto now = Clock::now();
        if (surfaceOutput) {
            const bool render = now >= nextRender;
            spectatorCamera->set_enabled(render);
            // Skinning, IK and camera reflection only need to run for captured frames.
            if (!render) return;
        }
        auto pose = headCamera->get_transform();
        const auto trackedHand = [&](size_t side) -> Transform* {
            auto controller = controllers[side];
            if (!controller || !controller->get_poseValid() || !controller->get_active()) return nullptr;
            auto hand = controller->get_transform();
            // Disconnected controllers can retain an origin/default pose.
            if (Subtract(hand->get_position(), pose->get_position()).get_sqrMagnitude() > 1.6f) return nullptr;
            return hand.ptr();
        };
        GameAvatar::Update(pose.ptr(), playerOrigin ? playerOrigin.ptr() : nullptr,
            trackedHand(0), trackedHand(1));
        spectatorCamera->set_cullingMask((headCamera->get_cullingMask() | (1 << avatarLayer) | (1 << thirdPersonLayer)) & ~(1 << firstPersonLayer));
        spectatorCamera->set_farClipPlane(headCamera->get_farClipPlane());
        spectatorCamera->set_depthTextureMode(headCamera->get_depthTextureMode());
        spectatorCamera->set_backgroundColor(headCamera->get_backgroundColor());
        const auto clear = headCamera->get_clearFlags();
        spectatorCamera->set_clearFlags(clear == CameraClearFlags::Depth || clear == CameraClearFlags::Nothing
            ? CameraClearFlags::SolidColor : clear);
        if (auto source = headCamera->GetComponent<GlobalNamespace::MainEffectController*>()) {
            if (auto target = spectatorCamera->GetComponent<GlobalNamespace::MainEffectController*>()) target->_fadeValue = source->_fadeValue;
        }
        SyncModEffects();
        if (surfaceOutput) {
            if (renderedAt) SpectatorOutput::Frame(surfaceOutput, renderedAt);
            renderedAt = std::chrono::duration_cast<std::chrono::nanoseconds>(now.time_since_epoch()).count();
            constexpr auto interval = std::chrono::nanoseconds(1'000'000'000 / SpectatorOutput::framesPerSecond);
            nextRender = nextRender + interval;
            if (nextRender <= now) nextRender = now + interval;
        }
    }

    void TickOnce() {
        const auto frame = Time::get_frameCount();
        if (frame == lastFrame) return;
        lastFrame = frame;
        try {
            Tick();
        } catch (const std::exception& error) {
            logger.warn("Quest Live spectator stopped after a camera error: {}", error.what());
            nextCameraAttempt = Clock::now() + std::chrono::seconds(3);
            StopCapture();
        }
    }

    MAKE_HOOK_MATCH(LiveControllerUpdate, &VRController::Update, void, VRController* self) {
        LiveControllerUpdate(self);
        const auto node = self->get_node();
        if (node == XR::XRNode::LeftHand) controllers[0] = self;
        if (node == XR::XRNode::RightHand) controllers[1] = self;
        TickOnce();
    }

    MAKE_HOOK_MATCH(LiveCenterUpdate, &GlobalNamespace::VRCenterAdjust::Update, void, GlobalNamespace::VRCenterAdjust* self) {
        LiveCenterUpdate(self);
        TickOnce();
    }


}

void QuestLive::InstallHooks() {
    INSTALL_HOOK(logger, LiveControllerUpdate);
    INSTALL_HOOK(logger, LiveCenterUpdate);
}

void QuestLive::UpdateActivity(std::string snapshot) {
    if (snapshot.size() > 32'000) return;
    std::lock_guard lock(activityMutex);
    activitySnapshot = std::move(snapshot);
}

std::string QuestLive::WatchUrl() {
    auto session = std::atomic_load(&broadcast);
    return session && session->PovActive() ? session->Url() : std::string{};
}

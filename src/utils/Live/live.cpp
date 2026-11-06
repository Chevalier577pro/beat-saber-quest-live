#include "live.hpp"

#include "config.hpp"
#include "main.hpp"
#include "beatsaber-hook/shared/utils/hooking.hpp"
#include "hollywood/shared/CustomTypes/CameraCapture.hpp"
#include "GlobalNamespace/AudioTimeSyncController.hpp"
#include "GlobalNamespace/Saber.hpp"
#include "GlobalNamespace/SaberManager.hpp"
#include "UnityEngine/Application.hpp"
#include "UnityEngine/Camera.hpp"
#include "UnityEngine/Collider.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Material.hpp"
#include "UnityEngine/PrimitiveType.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/Rendering/GraphicsDeviceType.hpp"
#include "UnityEngine/Renderer.hpp"
#include "UnityEngine/Shader.hpp"
#include "UnityEngine/StereoTargetEyeMask.hpp"
#include "UnityEngine/SystemInfo.hpp"
#include "UnityEngine/Transform.hpp"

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
    using GlobalNamespace::AudioTimeSyncController;
    using GlobalNamespace::SaberManager;
    using Clock = std::chrono::steady_clock;
    using Bytes = std::vector<uint8_t>;

    constexpr auto settingsPath = "/sdcard/ModData/com.beatgames.beatsaber/Mods/DiscordRichPresence/live.json";
    constexpr auto viewPaths = std::array{"/api/ingest/pov", "/api/ingest/avatar"};
    constexpr size_t maxSegmentSize = 1'500'000;
    constexpr int frameRate = 24;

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
        if (settings.url.ends_with('/')) settings.url.pop_back();
        static const std::regex origin(R"(^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}$)");
        static const std::regex key(R"(^[A-Za-z0-9_+/-]{32,128}={0,2}$)");
        if (!std::regex_match(settings.url, origin) || !std::regex_match(settings.key, key)) return {};
        return settings;
    }

    struct Session {
        const Settings settings;
        const std::string id;
        std::array<std::atomic<Clock::rep>, 2> acknowledged{};
        std::mutex mutex;
        std::condition_variable changed;
        std::array<Bytes, 2> pending;
        bool stopped = false;

        explicit Session(Settings config)
            : settings(std::move(config)),
              id(fmt::format("{:016x}{:08x}", Clock::now().time_since_epoch().count(),
                             static_cast<unsigned>(getpid()))) {}

        void Queue(size_t view, Bytes bytes) {
            std::lock_guard lock(mutex);
            if (stopped) return;
            pending[view] = std::move(bytes);
            changed.notify_one();
        }

        void Stop() {
            std::lock_guard lock(mutex);
            stopped = true;
            changed.notify_one();
        }

        void Publish() {
            std::array<int, 2> previousStatus{};
            while (true) {
                std::array<Bytes, 2> work;
                {
                    std::unique_lock lock(mutex);
                    changed.wait(lock, [this] { return stopped || !pending[0].empty() || !pending[1].empty(); });
                    if (stopped) return;
                    work.swap(pending);
                }
                for (size_t view = 0; view < work.size(); ++view) {
                    if (work[view].empty()) continue;
                    {
                        std::lock_guard lock(mutex);
                        if (stopped) return;
                    }
                    const auto status = QuestLive::Upload(settings.url + viewPaths[view], settings.key, id, work[view]);
                    if (status != previousStatus[view]) {
                        logger.info("Live camera {} upload status {}", view + 1, status);
                        previousStatus[view] = status;
                    }
                    if (status == 204) acknowledged[view] = Clock::now().time_since_epoch().count();
                    else acknowledged[view] = 0;
                }
            }
        }
    };

    // MediaCodec emits Annex B access units. A segment starts on an IDR and
    // includes the current parameter sets so playback can begin mid-session.
    class Gop {
    public:
        void Push(const std::shared_ptr<Session>& session, size_t view, const uint8_t* data, size_t size) {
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
                if (!segment.empty()) session->Queue(view, std::move(segment));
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
    AudioTimeSyncController* owner = nullptr;
    UnityW<Camera> headCamera;
    UnityW<Camera> povCamera;
    UnityW<Camera> spectatorCamera;
    UnityW<SaberManager> sabers;
    UnityW<GameObject> body;
    UnityW<GameObject> head;
    std::array<UnityW<GameObject>, 2> hands;
    std::array<UnityW<GameObject>, 2> arms;
    std::vector<UnityW<Material>> materials;
    constexpr int avatarLayer = 30;
    bool restoreHeadMask = false;
    bool attempted = false;

    Vector3 Add(Vector3 a, Vector3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
    Vector3 Subtract(Vector3 a, Vector3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }

    UnityW<GameObject> MakePart(PrimitiveType shape, Color color, Vector3 scale) {
        auto part = GameObject::CreatePrimitive(shape);
        part->set_layer(avatarLayer);
        part->get_transform()->set_localScale(scale);
        if (auto collider = part->GetComponent<Collider*>()) Object::Destroy(collider);
        if (auto shader = Shader::Find("Unlit/Color")) {
            auto material = Material::New_ctor(shader);
            materials.emplace_back(material);
            material->set_color(color);
            part->GetComponent<Renderer*>()->set_sharedMaterial(material);
        }
        return part;
    }

    void MoveAvatar(Transform* headPose) {
        const auto position = headPose->get_position();
        head->get_transform()->SetPositionAndRotation(position, headPose->get_rotation());
        const auto shoulders = Add(position, {0, -0.24f, 0.04f});
        body->get_transform()->set_position(Add(shoulders, {0, -0.24f, 0}));

        const auto left = sabers->get_leftSaber();
        const auto right = sabers->get_rightSaber();
        std::array positions{left, right};
        for (size_t i = 0; i < hands.size(); ++i) {
            const auto shoulder = Add(shoulders, {i == 0 ? -0.18f : 0.18f, 0, 0});
            if (!positions[i]) continue;
            const auto grip = positions[i]->get_saberBladeBottomPos();
            hands[i]->get_transform()->set_position(grip);
            auto arm = arms[i]->get_transform();
            auto direction = Subtract(grip, shoulder);
            arm->set_position(Add(shoulder, Vector3::op_Multiply(direction, 0.5f)));
            if (direction.get_sqrMagnitude() > 0.0001f) {
                arm->set_rotation(Quaternion::FromToRotation({0, 1, 0}, direction));
            }
            arm->set_localScale({0.09f, direction.get_magnitude() * 0.5f, 0.09f});
        }
    }

    void StopCapture() {
        if (auto session = std::atomic_exchange(&broadcast, std::shared_ptr<Session>{})) session->Stop();
        if (restoreHeadMask && headCamera) {
            headCamera->set_cullingMask(headCamera->get_cullingMask() | (1 << avatarLayer));
        }
        restoreHeadMask = false;
        for (auto camera : {povCamera, spectatorCamera}) {
            if (!camera) continue;
            if (auto capture = camera->GetComponent<Hollywood::CameraCapture*>()) capture->Stop();
            Object::Destroy(camera->get_gameObject().ptr());
        }
        for (auto part : {body, head, hands[0], hands[1], arms[0], arms[1]}) {
            if (part) Object::Destroy(part.ptr());
        }
        for (auto material : materials) {
            if (material) Object::Destroy(material.ptr());
        }
        materials.clear();
        povCamera = spectatorCamera = headCamera = nullptr;
        body = head = nullptr;
        hands = arms = {};
        sabers = nullptr;
    }

    void CreateCamera(UnityW<Camera>& destination, const std::shared_ptr<Session>& session, size_t view,
                      Vector3 position, Quaternion rotation, float fov, int mask) {
        auto object = GameObject::New_ctor(view == 0 ? "Quest Live POV" : "Quest Live Spectator");
        destination = object->AddComponent<Camera*>();
        auto* camera = destination.ptr();
        camera->set_enabled(false);
        camera->set_clearFlags(headCamera->get_clearFlags());
        camera->set_backgroundColor(headCamera->get_backgroundColor());
        camera->set_nearClipPlane(headCamera->get_nearClipPlane());
        camera->set_farClipPlane(headCamera->get_farClipPlane());
        camera->set_stereoTargetEye(StereoTargetEyeMask::None);
        camera->set_cullingMask(mask);
        camera->get_transform()->SetPositionAndRotation(position, rotation);

        auto capture = object->AddComponent<Hollywood::CameraCapture*>();
        capture->onOutputUnit = [session, view, gop = Gop{}](uint8_t* data, size_t size) mutable {
            try {
                gop.Push(session, view, data, size);
            } catch (const std::exception&) {
                logger.warn("Live encoder output was dropped");
            }
        };
        capture->Init(640, 360, frameRate, 900'000, fov, false);
    }

    bool Enabled() {
        return getConfig().BroadcastLive.GetValue() && getConfig().UseQuestDiscord.GetValue();
    }

    void StartCapture(Settings settings) {
        const auto session = std::make_shared<Session>(std::move(settings));
        auto headPose = headCamera->get_transform();
        const auto position = headPose->get_position();
        const auto spectatorPosition = Add(position, {2.1f, 0.75f, -3.3f});
        const auto focus = Add(position, {0, -0.35f, 1.2f});
        const auto mask = headCamera->get_cullingMask();
        const int avatarBit = 1 << avatarLayer;
        restoreHeadMask = (mask & avatarBit) != 0;
        headCamera->set_cullingMask(mask & ~avatarBit);
        body = MakePart(PrimitiveType::Capsule, {0.15f, 0.18f, 0.35f, 1}, {0.37f, 0.34f, 0.23f});
        head = MakePart(PrimitiveType::Cube, {0.65f, 0.67f, 0.9f, 1}, {0.23f, 0.19f, 0.24f});
        hands[0] = MakePart(PrimitiveType::Sphere, {1, 0.18f, 0.35f, 1}, {0.15f, 0.15f, 0.15f});
        hands[1] = MakePart(PrimitiveType::Sphere, {0.18f, 0.6f, 1, 1}, {0.15f, 0.15f, 0.15f});
        for (auto& arm : arms) arm = MakePart(PrimitiveType::Capsule, {0.4f, 0.43f, 0.64f, 1}, {0.1f, 0.1f, 0.1f});
        MoveAvatar(headPose.ptr());
        CreateCamera(povCamera, session, 0, position, headPose->get_rotation(),
                     headCamera->get_fieldOfView(), mask & ~avatarBit);
        CreateCamera(spectatorCamera, session, 1, spectatorPosition,
                     Quaternion::LookRotation(Subtract(focus, spectatorPosition)), 68, mask | avatarBit);
        std::atomic_store(&broadcast, session);
        std::thread([session] {
            try {
                session->Publish();
            } catch (const std::exception&) {
                logger.warn("Quest Live upload worker ended unexpectedly");
            }
        }).detach();
        logger.info("Quest Live capture started");
    }

    MAKE_HOOK_MATCH(LiveSongUpdate, &AudioTimeSyncController::Update, void, AudioTimeSyncController* self) {
        LiveSongUpdate(self);
        if (owner != self) return;
        if (!Enabled() || !Application::get_isFocused()) {
            if (povCamera) {
                StopCapture();
                attempted = false;
            }
            return;
        }
        try {
            if (!attempted) {
                headCamera = Camera::get_main();
                sabers = Object::FindObjectOfType<SaberManager*>();
                if (!headCamera || !sabers || !sabers->get_leftSaber() || !sabers->get_rightSaber()) return;
                attempted = true;
                auto settings = ReadSettings();
                if (settings.url.empty()) {
                    logger.warn("Quest Live needs a valid HTTPS origin and publish key in live.json");
                    return;
                }
                if (SystemInfo::get_graphicsDeviceType() != Rendering::GraphicsDeviceType::OpenGLES3) {
                    logger.warn("Quest Live requires OpenGL ES 3 for the Hollywood encoder");
                    return;
                }
                StartCapture(std::move(settings));
            }
            if (povCamera && headCamera && sabers) {
                auto headPose = headCamera->get_transform();
                povCamera->get_transform()->SetPositionAndRotation(headPose->get_position(), headPose->get_rotation());
                MoveAvatar(headPose.ptr());
            }
        } catch (const std::exception&) {
            logger.warn("Quest Live stopped after a capture error");
            attempted = true;
            StopCapture();
        }
    }

    MAKE_HOOK_MATCH(LiveSongDestroy, &AudioTimeSyncController::OnDestroy, void, AudioTimeSyncController* self) {
        if (owner == self) {
            owner = nullptr;
            StopCapture();
        }
        LiveSongDestroy(self);
    }
}

void QuestLive::InstallHooks() {
    INSTALL_HOOK(logger, LiveSongUpdate);
    INSTALL_HOOK(logger, LiveSongDestroy);
}

void QuestLive::Start(AudioTimeSyncController* song) {
    if (!Enabled() || owner == song) return;
    StopCapture();
    owner = song;
    attempted = false;
}

std::string QuestLive::WatchUrl() {
    auto session = std::atomic_load(&broadcast);
    if (!session) return {};
    const auto now = Clock::now();
    for (const auto& time : session->acknowledged) {
        const auto count = time.load();
        if (!count || now - Clock::time_point(Clock::duration(count)) > std::chrono::seconds(12)) return {};
    }
    return session->settings.url;
}

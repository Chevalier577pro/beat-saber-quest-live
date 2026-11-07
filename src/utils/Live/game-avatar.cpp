#include "game-avatar.hpp"
#include "main.hpp"
#include "BeatSaber/BeatAvatarSDK/AvatarData.hpp"
#include "BeatSaber/BeatAvatarSDK/AvatarDataModel.hpp"
#include "BeatSaber/BeatAvatarSDK/BeatAvatarPoseController.hpp"
#include "BeatSaber/BeatAvatarSDK/BeatAvatarVisualController.hpp"
#include "GlobalNamespace/BeatAvatarEditorFlowCoordinator.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/Transform.hpp"
#include "UnityEngine/Vector3.hpp"
#include <chrono>

namespace {
    using namespace UnityEngine;
    using namespace BeatSaber::BeatAvatarSDK;
    using Clock = std::chrono::steady_clock;
    UnityW<GameObject> root;
    UnityW<BeatAvatarPoseController> pose;
    UnityW<BeatAvatarVisualController> visual;
    UnityW<GlobalNamespace::BeatAvatarEditorFlowCoordinator> editor;
    Clock::time_point nextCheck;
    Quaternion bodyYaw{0, 0, 0, 1};
    int captureLayer = 30;
    int appearanceHash = 0;
    bool hasAppearance = false;
    bool waitingLogged = false;

    void SetLayer(Transform* node) {
        node->get_gameObject()->set_layer(captureLayer);
        for (int i = 0; i < node->get_childCount(); ++i) SetLayer(node->GetChild(i).ptr());
    }

    AvatarDataModel* FindProfile() {
        if (editor && editor->_avatarDataModel && editor->_avatarContainerGameObject)
            return editor->_avatarDataModel;
        editor = nullptr;
        for (auto candidate : Resources::FindObjectsOfTypeAll<GlobalNamespace::BeatAvatarEditorFlowCoordinator*>()) {
            if (candidate && candidate->_avatarDataModel && candidate->_avatarContainerGameObject) {
                editor = candidate;
                return candidate->_avatarDataModel;
            }
        }
        return nullptr;
    }

    void RefreshProfile() {
        if (Clock::now() < nextCheck) return;
        nextCheck = Clock::now() + std::chrono::seconds(1);
        auto* model = FindProfile();
        if (!model || !model->_avatarPartsModel || !model->get_avatarData()) {
            if (!pose && !waitingLogged) {
                logger.info("Quest Live is waiting for the Beat Saber avatar profile");
                waitingLogged = true;
            }
            return;
        }
        if (!pose) {
            auto original = editor->_avatarContainerGameObject->GetComponentInChildren<BeatAvatarPoseController*>(true);
            if (!original) return;
            root = GameObject::New_ctor("Quest Live Beat Saber Avatar");
            root->SetActive(false);
            Object::DontDestroyOnLoad(root.ptr());
            auto instance = Object::Instantiate(original->get_gameObject().ptr(), root->get_transform().ptr(), false);
            instance->SetActive(true);
            auto transform = instance->get_transform();
            transform->SetLocalPositionAndRotation({0, 0, 0}, Quaternion::get_identity());
            transform->set_localScale({1, 1, 1});
            pose = instance->GetComponent<BeatAvatarPoseController*>();
            visual = instance->GetComponentInChildren<BeatAvatarVisualController*>(true);
            if (!pose || !visual) {
                GameAvatar::Release();
                return;
            }
            SetLayer(root->get_transform().ptr());
            // Initialize the cloned game components before applying saved parts.
            root->SetActive(true);
            hasAppearance = false;
        }
        auto* data = model->get_avatarData();
        const int hash = data->GetHashCode();
        if (!hasAppearance || hash != appearanceHash) {
            // These are the same game SDK controllers used by Replay 0.5.2.
            // The meshes, materials, colours and hand shapes come from the game.
            visual->_avatarPartsModel = model->_avatarPartsModel;
            visual->UpdateAvatarVisual(data);
            visual->DisableEditedPartHighlight();
            SetLayer(root->get_transform().ptr());
            appearanceHash = hash;
            hasAppearance = true;
            waitingLogged = false;
            logger.info("Quest Live applied the player's Beat Saber avatar (Replay pose controller)");
        }
    }

    Vector3 Add(Vector3 a, Vector3 b) { return {a.x+b.x,a.y+b.y,a.z+b.z}; }
}

void GameAvatar::Start(Transform* headset, int layer) {
    captureLayer = layer;
    nextCheck = {};
    RefreshProfile();
    if (root) root->SetActive(true);
    if (headset) Update(headset, nullptr, nullptr, nullptr);
}

void GameAvatar::Update(Transform* headset, Transform* origin, Transform* left, Transform* right) {
    RefreshProfile();
    if (!pose || !headset) return;
    const auto headPosition = headset->get_position();
    const auto up = origin ? origin->get_up() : Vector3{0, 1, 0};
    auto forward = headset->get_forward();
    const float alongUp = forward.x*up.x + forward.y*up.y + forward.z*up.z;
    forward = {forward.x-up.x*alongUp,forward.y-up.y*alongUp,forward.z-up.z*alongUp};
    if (forward.get_sqrMagnitude() > .001f) bodyYaw = Quaternion::LookRotation(forward, up);
    const auto restingHand = [&](bool isLeft) {
        return Add(headPosition, Quaternion::op_Multiply(bodyYaw, Vector3{isLeft ? -.24f : .24f, -.62f, .06f}));
    };
    // Pass world-space tracking poses into the native avatar, as Replay does
    // for world-space recordings. The persistent wrapper remains at identity.
    pose->UpdateTransforms(headPosition,
        left ? left->get_position() : restingHand(true),
        right ? right->get_position() : restingHand(false),
        headset->get_rotation(), left ? left->get_rotation() : bodyYaw,
        right ? right->get_rotation() : bodyYaw);
}

void GameAvatar::Pause() {
    // Keep one inactive copy across menu/gameplay scene changes. Its source
    // editor object can disappear while a song is loading.
    if (root) root->SetActive(false);
}

void GameAvatar::Release() {
    if (root) Object::Destroy(root.ptr());
    root = nullptr;
    pose = nullptr;
    visual = nullptr;
    editor = nullptr;
    hasAppearance = false;
    waitingLogged = false;
}

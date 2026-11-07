#pragma once

namespace UnityEngine { class Transform; }

namespace GameAvatar {
    void Start(UnityEngine::Transform* headset, int layer);
    void Update(UnityEngine::Transform* headset, UnityEngine::Transform* origin,
                UnityEngine::Transform* left, UnityEngine::Transform* right);
    void Pause();
    void Release();
}

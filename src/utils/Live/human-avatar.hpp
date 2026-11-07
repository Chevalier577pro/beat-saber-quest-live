#pragma once

namespace UnityEngine { class Transform; class Material; }

namespace HumanAvatar {
    void Start(UnityEngine::Transform* headset, UnityEngine::Transform* origin, UnityEngine::Material* material, int layer);
    void Update(UnityEngine::Transform* headset, UnityEngine::Transform* origin,
                UnityEngine::Transform* left, UnityEngine::Transform* right);
    void Stop();
}

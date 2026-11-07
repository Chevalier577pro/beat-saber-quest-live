#include "human-avatar.hpp"
#include "main.hpp"
#include "UnityEngine/BoneWeight.hpp"
#include "UnityEngine/Bounds.hpp"
#include "UnityEngine/Color32.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Material.hpp"
#include "UnityEngine/Matrix4x4.hpp"
#include "UnityEngine/Mesh.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/SkinnedMeshRenderer.hpp"
#include "UnityEngine/SkinQuality.hpp"
#include "UnityEngine/Time.hpp"
#include "UnityEngine/Transform.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <fstream>
#include <stdexcept>
#include <vector>

using namespace UnityEngine;

namespace {
    constexpr auto modelPath = "/sdcard/ModData/com.beatgames.beatsaber/Mods/DiscordRichPresence/live-avatar.bin";
    struct Bone {
        std::string name;
        int parent;
        Vector3 position, scale, worldPosition;
        Quaternion rotation, worldRotation;
        Matrix4x4 bindpose;
        UnityW<Transform> transform;
    };
    UnityW<GameObject> root;
    UnityW<Mesh> mesh;
    std::vector<Bone> bones;
    float scale = 1;
    Quaternion bodyRotation;
    float previousPoseTime = -1;
    int headIndex = -1;
    std::array<std::array<int, 3>, 2> armIndices;

    Vector3 Add(Vector3 a, Vector3 b) { return {a.x+b.x,a.y+b.y,a.z+b.z}; }
    Vector3 Sub(Vector3 a, Vector3 b) { return {a.x-b.x,a.y-b.y,a.z-b.z}; }
    Vector3 Mul(Vector3 a, float f) { return {a.x*f,a.y*f,a.z*f}; }
    float Dot(Vector3 a, Vector3 b) { return a.x*b.x+a.y*b.y+a.z*b.z; }
    Vector3 Rotate(Quaternion q, Vector3 v) { return Quaternion::op_Multiply(q,v); }
    Quaternion Rotate(Quaternion a, Quaternion b) { return Quaternion::op_Multiply(a,b); }

    struct Reader {
        std::ifstream file{modelPath, std::ios::binary};
        template<class T> T Read() {
            static_assert(std::is_trivially_copyable_v<T>);
            T value{};
            file.read(reinterpret_cast<char*>(&value), sizeof(value));
            if (!file) throw std::runtime_error("Live avatar file is missing or truncated");
            return value;
        }
        std::string String(size_t length) {
            if (length > 128) throw std::runtime_error("Avatar bone name is too long");
            std::string name(length, '\0');
            file.read(name.data(), length);
            if (!file) throw std::runtime_error("Avatar bone name is truncated");
            return name;
        }
    };

    int Find(const char* name) {
        for (int i=0;i<bones.size();i++) if(bones[i].name==name) return i;
        throw std::runtime_error(std::string("Live avatar is missing bone ")+name);
    }

    void Arm(size_t side, Transform* controller) {
        auto& upper=bones[armIndices[side][0]];
        auto& lower=bones[armIndices[side][1]];
        auto& wrist=bones[armIndices[side][2]];
        auto rootTransform=root->get_transform();
        const auto shoulder=rootTransform->TransformPoint(upper.worldPosition);
        const auto target=controller ? controller->get_position()
            : rootTransform->TransformPoint(Add(upper.worldPosition,{side==0?-.08f:.08f,-.4f,.07f}));
        auto direction=Sub(target,shoulder);
        const float distance=direction.get_magnitude();
        if(distance<.02f) return;
        direction=Mul(direction,1/distance);
        float first=Sub(lower.worldPosition,upper.worldPosition).get_magnitude()*scale;
        float second=Sub(wrist.worldPosition,lower.worldPosition).get_magnitude()*scale;
        const float stretch=std::clamp(distance/(first+second)*1.001f,1.f,1.4f);
        first*=stretch; second*=stretch;
        const float reach=std::clamp(distance,.02f,first+second-.001f);
        const auto reachableTarget=Add(shoulder,Mul(direction,reach));
        const float along=(first*first-second*second+reach*reach)/(2*reach);
        const auto pole=Rotate(bodyRotation,Vector3{side==0?-.45f:.45f,-.8f,-.25f});
        auto perpendicular=Sub(pole,Mul(direction,Dot(pole,direction)));
        if(perpendicular.get_sqrMagnitude()<.001f) perpendicular=Rotate(bodyRotation,Vector3{0,0,-1});
        perpendicular=perpendicular.get_normalized();
        const auto elbow=Add(Add(shoulder,Mul(direction,along)),Mul(perpendicular,std::sqrt(std::max(0.f,first*first-along*along))));
        const auto upperRest=Rotate(bodyRotation,Sub(lower.worldPosition,upper.worldPosition));
        const auto lowerRest=Rotate(bodyRotation,Sub(wrist.worldPosition,lower.worldPosition));
        const auto upperRotation=Rotate(Quaternion::FromToRotation(upperRest,Sub(elbow,shoulder)),Rotate(bodyRotation,upper.worldRotation));
        const auto lowerRotation=Rotate(Quaternion::FromToRotation(lowerRest,Sub(reachableTarget,elbow)),Rotate(bodyRotation,lower.worldRotation));
        upper.transform->SetPositionAndRotation(shoulder,upperRotation);
        lower.transform->SetPositionAndRotation(elbow,lowerRotation);
        const auto handRotation=controller ? Rotate(controller->get_rotation(),wrist.worldRotation)
            : Rotate(Quaternion::FromToRotation(lowerRest,Sub(reachableTarget,elbow)),Rotate(bodyRotation,wrist.worldRotation));
        wrist.transform->SetPositionAndRotation(reachableTarget,handRotation);
    }
}

void HumanAvatar::Start(Transform* headset, Transform* origin, Material* material, int layer) {
    Stop();
    try {
        Reader data;
        if(data.String(8)!="QLAV0001") throw std::runtime_error("Unsupported live avatar format");
        const auto boneCount=data.Read<uint32_t>(),vertexCount=data.Read<uint32_t>(),indexCount=data.Read<uint32_t>();
        if(!boneCount||boneCount>128||!vertexCount||vertexCount>60000||!indexCount||indexCount>240000||indexCount%3)
            throw std::runtime_error("Invalid live avatar mesh size");
        bones.reserve(boneCount);
        root=GameObject::New_ctor("Quest Live Human · Quaternius");
        root->set_layer(layer);
        root->SetActive(false);
        auto rootTransform=root->get_transform();
        for(uint32_t i=0;i<boneCount;i++) {
            Bone bone;
            bone.name=data.String(data.Read<uint16_t>());
            bone.parent=data.Read<int16_t>();
            if(bone.parent>=static_cast<int>(i)||bone.parent< -1) throw std::runtime_error("Invalid avatar bone hierarchy");
            bone.position=data.Read<Vector3>();
            bone.rotation=data.Read<Quaternion>();
            bone.scale=data.Read<Vector3>();
            bone.bindpose=data.Read<Matrix4x4>();
            auto world=Matrix4x4::Inverse(bone.bindpose);
            bone.worldPosition={world.m03,world.m13,world.m23};
            bone.worldRotation=world.get_rotation();
            auto object=GameObject::New_ctor(bone.name);
            object->set_layer(layer);
            bone.transform=object->get_transform();
            bone.transform->SetParent(bone.parent<0?rootTransform.ptr():bones[bone.parent].transform.ptr(),false);
            bone.transform->set_localPosition(bone.position);
            bone.transform->set_localRotation(bone.rotation);
            bone.transform->set_localScale(bone.scale);
            bones.push_back(std::move(bone));
        }
        ArrayW<Vector3> vertices(vertexCount),normals(vertexCount);
        ArrayW<Color32> colors(vertexCount);
        ArrayW<BoneWeight> weights(vertexCount);
        ArrayW<Matrix4x4> bindposes(boneCount);
        ArrayW<Transform*> transforms(boneCount);
        ArrayW<int> triangles(indexCount);
        for(uint32_t i=0;i<vertexCount;i++) {
            vertices[i]=data.Read<Vector3>(); normals[i]=data.Read<Vector3>(); colors[i]=data.Read<Color32>();
            std::array<uint16_t,4> ids=data.Read<std::array<uint16_t,4>>();
            for(auto id:ids) if(id>=boneCount) throw std::runtime_error("Invalid avatar skin joint");
            auto w=data.Read<std::array<float,4>>();
            BoneWeight weight{};
            weight.m_Weight0=w[0];weight.m_Weight1=w[1];weight.m_Weight2=w[2];weight.m_Weight3=w[3];
            weight.m_BoneIndex0=ids[0];weight.m_BoneIndex1=ids[1];weight.m_BoneIndex2=ids[2];weight.m_BoneIndex3=ids[3];
            weights[i]=weight;
        }
        for(uint32_t i=0;i<indexCount;i++) {
            auto index=data.Read<uint32_t>();
            if(index>=vertexCount) throw std::runtime_error("Invalid avatar triangle");
            triangles[i]=index;
        }
        for(uint32_t i=0;i<boneCount;i++) { bindposes[i]=bones[i].bindpose;transforms[i]=bones[i].transform.ptr(); }
        headIndex=Find("Head");
        armIndices={{{Find("UpperArm.L"),Find("LowerArm.L"),Find("Wrist.L")},
                     {Find("UpperArm.R"),Find("LowerArm.R"),Find("Wrist.R")}}};
        mesh=Mesh::New_ctor();
        mesh->set_name("Quaternius Casual Hoodie");
        mesh->set_vertices(vertices);mesh->set_normals(normals);mesh->set_colors32(colors);
        mesh->set_triangles(triangles);mesh->set_bindposes(bindposes);mesh->set_boneWeights(weights);
        auto renderer=root->AddComponent<SkinnedMeshRenderer*>();
        renderer->set_sharedMesh(mesh.ptr());renderer->set_sharedMaterial(material);renderer->set_bones(transforms);
        renderer->set_rootBone(rootTransform.ptr());renderer->set_quality(SkinQuality::Bone4);
        renderer->set_updateWhenOffscreen(true);
        renderer->set_localBounds(Bounds({0,1,0},{4,4,4}));
        const auto up=origin?origin->get_up():Vector3{0,1,0};
        const auto originPosition=origin?origin->get_position():Vector3{};
        const float height=std::clamp(Dot(Sub(headset->get_position(),originPosition),up),1.4f,2.1f);
        scale=height/bones[headIndex].worldPosition.y;
        bodyRotation=origin?origin->get_rotation():Quaternion::get_identity();
        rootTransform->set_localScale({scale,scale,scale});
        Update(headset,origin,nullptr,nullptr);
        root->SetActive(true);
        logger.info("Quest Live loaded Quaternius human: {} vertices, {} bones",vertexCount,boneCount);
    } catch(const std::exception& error) {
        logger.warn("Quest Live human avatar unavailable: {}",error.what());
        Stop();
    }
}

void HumanAvatar::Update(Transform* headset, Transform* origin, Transform* left, Transform* right) {
    if(!root||headIndex<0) return;
    const auto up=origin?origin->get_up():Vector3{0,1,0};
    auto forward=headset->get_forward();
    const float now = Time::get_unscaledTime();
    const float elapsed = previousPoseTime < 0 ? 1.f / 30.f : std::clamp(now - previousPoseTime, 0.f, .1f);
    previousPoseTime = now;
    forward=Sub(forward,Mul(up,Dot(forward,up)));
    if(forward.get_sqrMagnitude()>.01f) {
        bodyRotation=Quaternion::Slerp(bodyRotation,Quaternion::LookRotation(forward,up),1.f-std::exp(-elapsed*6.f));
    }
    const auto position=headset->get_position();
    root->get_transform()->SetPositionAndRotation(Sub(position,Rotate(bodyRotation,Mul(bones[headIndex].worldPosition,scale))),bodyRotation);
    bones[headIndex].transform->SetPositionAndRotation(position,Rotate(headset->get_rotation(),bones[headIndex].worldRotation));
    Arm(0,left);Arm(1,right);
}

void HumanAvatar::Stop() {
    if(root) Object::Destroy(root.ptr());
    if(mesh) Object::Destroy(mesh.ptr());
    root=nullptr;mesh=nullptr;bones.clear();headIndex=-1;
    previousPoseTime=-1;
}

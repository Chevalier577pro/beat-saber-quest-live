#pragma once

#include <cstdint>
#include <span>
#include <string>

namespace GlobalNamespace { class AudioTimeSyncController; }

namespace QuestLive {
    void InstallHooks();
    void Start(GlobalNamespace::AudioTimeSyncController* song);
    std::string WatchUrl();

    // Use Android's trust store and keep blocking I/O off the game/RPC threads.
    int Upload(const std::string& url, const std::string& key, const std::string& session,
               std::span<const uint8_t> bytes);
}

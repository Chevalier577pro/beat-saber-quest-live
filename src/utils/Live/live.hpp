#pragma once

#include <cstdint>
#include <span>
#include <string>

struct ANativeWindow;

namespace QuestLive {
    void InstallHooks();
    std::string WatchUrl();
    // A small display-only snapshot, queued without network I/O on Unity's thread.
    void UpdateActivity(std::string snapshot);

    // Use Android's trust store and keep blocking I/O off the game/RPC threads.
    int Upload(const std::string& url, const std::string& key, const std::string& session,
               std::span<const uint8_t> bytes);
    int PovStatus(const std::string& url);
    // Reads the tunnel address published on GitHub Pages. Empty means the
    // configured URL is already direct (or the discovery file is unavailable).
    std::string ResolveUrl(const std::string& origin);
    std::string SpectatorSession();
    ANativeWindow* AcquireSpectatorSurface(const std::string& session);
}

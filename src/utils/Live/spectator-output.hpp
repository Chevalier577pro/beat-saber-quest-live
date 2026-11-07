#pragma once

#include <cstdint>

struct ANativeWindow;

namespace SpectatorOutput {
    constexpr int width = 1280;
    constexpr int height = 720;
    constexpr int framesPerSecond = 30;

    int Open(ANativeWindow* ownedWindow, unsigned int texture);
    void Frame(int id, int64_t timestamp);
    bool Failed(int id);
    void Close(int id);
}

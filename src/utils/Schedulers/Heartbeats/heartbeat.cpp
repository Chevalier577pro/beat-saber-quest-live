#include "bsml/shared/BSML/MainThreadScheduler.hpp"
#include "config.hpp"
#include "../src/utils/Requests/requests.hpp"
#include "main.hpp"
#include "utils/quest_discord.hpp"
#include "UnityEngine/Application.hpp"

namespace {
void HeartbeatTick() {
    // The former detached infinite thread had no shutdown path and could use
    // mod statics while the process was tearing down. A scheduler callback has
    // the same cadence without introducing an unmanaged native thread.
    if (getConfig().UseQuestDiscord.GetValue()) {
        // Resend menu activity after waking the headset or reconnecting Discord.
        if (UnityEngine::Application::get_isFocused()) QuestDiscord::Refresh();
    } else {
        nlohmann::json data;
        data["type"] = "HeartbeatReceiver";
        SendPresenceEvent(data);
    }

    BSML::MainThreadScheduler::ScheduleAfterTime(10.0f, HeartbeatTick);
}
}

void Heartbeat() {
    // Delay the first heartbeat to match the old loop's steady cadence without
    // sending network traffic during the most sensitive startup frame.
    BSML::MainThreadScheduler::ScheduleAfterTime(10.0f, HeartbeatTick);
}

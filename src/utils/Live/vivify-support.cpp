#include "vivify-support.hpp"
#include "main.hpp"
#include <filesystem>
#include <fstream>
#include <string>

namespace {
    namespace fs = std::filesystem;
    constexpr auto cache = "/sdcard/ModData/com.beatgames.beatsaber/Mods/Vivify/ConvertedBundles";

    // Vivify 0.15.3 records offscreen-camera use beside its converted bundle.
    // Match its documented source-file cache key so the single-view companion
    // is prepared BEFORE a map is selected, including newly downloaded maps.
    // Upstream: trail-b1az3r/vivify-quest, src/VivifyAssets.cpp,
    // ConvertedBundlePath and TextureCameraMarkerPath (MIT).
    std::string Marker(const fs::path& source, std::error_code& error) {
        const auto folder=source.parent_path().filename().string();
        const auto size=fs::file_size(source,error);
        if(error) return {};
        const auto time=fs::last_write_time(source,error);
        if(error) return {};
        uint64_t hash=1469598103934665603ull;
        const auto mix=[&](const std::string& value) { for(unsigned char byte:value) {hash^=byte;hash*=1099511628211ull;} };
        mix(folder);mix("\x1f");mix(source.filename().string());mix("\x1f");mix(std::to_string(size));
        mix("\x1f");mix(std::to_string(static_cast<uint64_t>(time.time_since_epoch().count())));
        std::string prefix;
        for(unsigned char c:folder) {
            if(prefix.size()==48) break;
            prefix+=(c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='_'?c:'_';
        }
        return fmt::format("{}/{}_{:016x}.vivify.cameras",cache,prefix,hash);
    }
}

void VivifySupport::PrepareSingleViewMaps() {
    std::error_code error;
    if(!fs::is_directory(cache,error)) return;
    int created=0;
    for(const char* root:{"/sdcard/ModData/com.beatgames.beatsaber/Mods/SongCore/CustomLevels",
                         "/sdcard/ModData/com.beatgames.beatsaber/Mods/SongCore/CustomWIPLevels"}) {
        for(const auto& level:fs::directory_iterator(root,error)) {
            if(!level.is_directory(error)) continue;
            for(const auto& entry:fs::directory_iterator(level.path(),error)) {
                const auto name=entry.path().filename().string();
                if(name.find("Windows")==std::string::npos&&name.find("windows")==std::string::npos) continue;
                if(entry.path().extension()!=".vivify") continue;
                const auto marker=Marker(entry.path(),error);
                if(marker.empty()||fs::exists(marker,error)) continue;
                std::ofstream output(marker);
                if(output) { output<<"1\n";created++; }
            }
        }
    }
    if(created) logger.info("Quest Live prepared single-view Vivify shaders for {} map bundles",created);
}

#pragma once

#include <obs.h>
#include <util/config-file.h>
#include <nlohmann/json.hpp>
#include <cstdint>
#include <utility>
#include <vector>

namespace bridge_video {
std::vector<std::pair<uint32_t, uint32_t>> DisplayResolutions();
nlohmann::json VideoInfo(const obs_video_info& info);
obs_video_info UpdatedVideo(obs_video_info info, const nlohmann::json& settings);
void DefaultVideoResolution(obs_video_info* canvas);
uint32_t ConfigFormat(config_t* config, const char* section);
uint32_t ConfigColorspace(config_t* config, const char* section);
uint32_t ConfigRange(config_t* config, const char* section);
nlohmann::json LegacyVideo(config_t* config);
void SetLegacyVideo(config_t* config, const nlohmann::json& value);
}

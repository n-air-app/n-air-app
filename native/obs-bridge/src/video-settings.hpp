#pragma once

#include "obs-adapter.hpp"

#include <obs.h>
#include <util/config-file.h>
#include <nlohmann/json.hpp>
#include <cstdint>
#include <utility>
#include <vector>

namespace bridge_video {
std::vector<std::pair<uint32_t, uint32_t>> DisplayResolutions();
nlohmann::json VideoInfo(const bridge_obs::VideoInfo& info);
bridge_obs::VideoInfo UpdatedVideo(bridge_obs::VideoInfo info, const nlohmann::json& settings);
void DefaultVideoResolution(bridge_obs::VideoInfo* canvas);
uint32_t ConfigFormat(config_t* config, const char* section);
uint32_t ConfigColorspace(config_t* config, const char* section);
uint32_t ConfigRange(config_t* config, const char* section);
nlohmann::json LegacyVideo(config_t* config);
void SetLegacyVideo(config_t* config, const nlohmann::json& value);
}

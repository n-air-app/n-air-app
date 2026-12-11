#pragma once

#include <obs.h>
#include <nlohmann/json.hpp>

namespace bridge_source_properties {
void Properties(obs_properties_t* properties, obs_data_t* settings, nlohmann::json& result);
}

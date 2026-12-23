#pragma once

#include <obs.h>
#include <obs-audio-controls.h>
#include <nlohmann/json.hpp>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>

namespace bridge_audio {
class Faders {
  uint64_t nextFaderId = 0;
  std::map<std::string, obs_fader_t *> faders;

public:
  using SourceRef = std::unique_ptr<obs_source_t, decltype(&obs_source_release)>;
  using ResolveSource = std::function<SourceRef(const nlohmann::json &)>;
  nlohmann::json Operation(const std::string &operation, const nlohmann::json &args, const ResolveSource &source);
  void Clear();
};
}

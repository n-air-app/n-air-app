#include "audio-faders.hpp"
#include "backend-error.hpp"

#include <cmath>
#include <limits>

namespace bridge_audio {
using Json = nlohmann::json;
using bridge_backend::Error;
using bridge_backend::Text;
static Json AudioNumber(float value) {
  if (std::isfinite(value))
    return value;
  if (std::isnan(value))
    return "NaN";
  return value < 0 ? "-Infinity" : "+Infinity";
}
static float AudioNumber(const Json &value) {
  if (value.is_number())
    return value.get<float>();
  const auto text = Text(value);
  if (text == "NaN")
    return std::numeric_limits<float>::quiet_NaN();
  if (text == "-Infinity")
    return -std::numeric_limits<float>::infinity();
  if (text == "+Infinity")
    return std::numeric_limits<float>::infinity();
  throw Error("invalid_argument", "Invalid audio numeric value");
}
Json Faders::Operation(const std::string &operation, const Json &args, const ResolveSource &source) {
  if (operation == "fader.create") {
    const auto type = args.at(0).get<int>();
    if (type < OBS_FADER_CUBIC || type > OBS_FADER_LOG)
      throw Error("invalid_argument", "Invalid fader type");
    auto *fader = obs_fader_create(static_cast<obs_fader_type>(type));
    if (!fader)
      throw Error("fader_create_failed", "Cannot create fader");
    const auto id = std::to_string(++nextFaderId);
    faders.emplace(id, fader);
    return {{"kind", "fader"}, {"id", id}};
  }
  const auto found = faders.find(Text(args.at(0)));
  if (found == faders.end())
    throw Error("invalid_reference", "Fader reference is not valid");
  auto *fader = found->second;
  if (operation == "fader.destroy") {
    obs_fader_destroy(fader);
    faders.erase(found);
    return nullptr;
  }
  if (operation == "fader.detach") {
    obs_fader_detach_source(fader);
    return nullptr;
  }
  if (operation == "fader.attach") {
    auto resolved = source(args.at(1));
    if (!obs_fader_attach_source(fader, resolved.get()))
      throw Error("attach_failed", "Cannot attach fader to source");
    return nullptr;
  }
  const auto property = Text(args.at(1));
  if (operation == "fader.get") {
    if (property == "db")
      return AudioNumber(obs_fader_get_db(fader));
    if (property == "deflection")
      return AudioNumber(obs_fader_get_deflection(fader));
    if (property == "mul")
      return AudioNumber(obs_fader_get_mul(fader));
  } else if (operation == "fader.set") {
    const auto value = AudioNumber(args.at(2));
    if (property == "db")
      obs_fader_set_db(fader, value);
    else if (property == "deflection")
      obs_fader_set_deflection(fader, value);
    else if (property == "mul")
      obs_fader_set_mul(fader, value);
    else
      throw Error("unsupported_property", "Fader property is not implemented");
    return nullptr;
  }
  throw Error("unsupported_property", "Fader property is not implemented");
}
void Faders::Clear() {
  for (const auto &entry : faders)
    obs_fader_destroy(entry.second);
  faders.clear();
}
}

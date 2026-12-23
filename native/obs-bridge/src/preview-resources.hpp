#pragma once

#include <filesystem>

namespace bridge_preview {
inline bool CompleteResources(const std::filesystem::path &directory) {
  if (directory.empty())
    return false;
  for (const auto *name : {"roboto.png", "overflow-night-mode.png", "overflow-day-mode.png"}) {
    std::error_code error;
    if (!std::filesystem::is_regular_file(directory / name, error))
      return false;
  }
  return true;
}
inline std::filesystem::path ResourceDirectory(const std::filesystem::path &runtimeResources,
                                               const std::filesystem::path &bridgeResources) {
  if (CompleteResources(runtimeResources))
    return runtimeResources;
  if (CompleteResources(bridgeResources))
    return bridgeResources;
  return runtimeResources.empty() ? bridgeResources : runtimeResources;
}
}

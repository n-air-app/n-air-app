#pragma once

#include <filesystem>

namespace bridge_obs {
struct RuntimeLayout {
  std::filesystem::path root;
  std::filesystem::path data;
  std::filesystem::path modules;
  std::filesystem::path moduleData;
};
#if NAIR_OBS_UPSTREAM
inline constexpr bool UpstreamRuntime = true;
#else
inline constexpr bool UpstreamRuntime = false;
#endif
inline RuntimeLayout LocateRuntime(const std::filesystem::path& binaries, bool upstream = UpstreamRuntime) {
  if (upstream) {
    // OBS 33 installs binaries in bin/64bit and each core module in core/<name>.
    const auto root = binaries.parent_path().parent_path();
    return {root, root / "data" / "libobs", root / "core", root / "core"};
  }
  return {binaries, binaries / "data" / "libobs", binaries / "obs-plugins" / "64bit",
    binaries / "data" / "obs-plugins"};
}
inline bool HeadlessModule(const std::filesystem::path& binary, bool upstream = UpstreamRuntime) {
  // This OBS UI extension requires a QApplication and frontend callbacks, not just libobs.
  return !upstream || binary.stem() != "frontend-tools";
}
inline std::filesystem::path ModuleBinary(const std::filesystem::path& entry, bool upstream = UpstreamRuntime) {
  return upstream ? entry / (entry.filename().wstring() + L".dll") : entry;
}
inline std::filesystem::path ModuleData(const RuntimeLayout& layout,
                                      const std::filesystem::path& binary, bool upstream = UpstreamRuntime) {
  return upstream ? binary.parent_path() / "data" : layout.moduleData / binary.stem();
}
}

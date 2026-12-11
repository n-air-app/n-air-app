#pragma once

#include <filesystem>

namespace bridge_obs
{
  struct RuntimeLayout
  {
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
  inline RuntimeLayout LocateRuntime(const std::filesystem::path &binaries, bool upstream = UpstreamRuntime)
  {
    if (upstream)
    {
      // OBS 30 installs binaries separately from the standard plugin/data trees.
      const auto root = binaries.parent_path().parent_path();
      return {root, root / "data" / "libobs", root / "obs-plugins" / "64bit", root / "data" / "obs-plugins"};
    }
    return {binaries, binaries / "data" / "libobs", binaries / "obs-plugins" / "64bit",
            binaries / "data" / "obs-plugins"};
  }
  inline bool HeadlessModule(const std::filesystem::path &binary, bool upstream = UpstreamRuntime)
  {
    // This OBS UI extension requires a QApplication and frontend callbacks, not just libobs.
    if (upstream && binary.stem() == "frontend-tools")
      return false;
#if !NAIR_OBS_QT_HOST
    // Stock VST needs QObject lifetime support even without opening an editor.
    if (upstream && binary.stem() == "obs-vst")
      return false;
#endif
    return true;
  }
  inline std::filesystem::path ModuleBinary(const std::filesystem::path &entry, bool upstream = UpstreamRuntime)
  {
    return entry;
  }
  inline std::filesystem::path ModuleData(const RuntimeLayout &layout,
                                          const std::filesystem::path &binary, bool upstream = UpstreamRuntime)
  {
    return layout.moduleData / binary.stem();
  }
}

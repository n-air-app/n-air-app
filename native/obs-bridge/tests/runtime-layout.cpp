#include "runtime-layout.hpp"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>

int main()
{
  using namespace bridge_obs;
  {
    const std::filesystem::path runtime = LR"(C:\selected\upstream-runtime\bin\64bit)";
    const auto layout = LocateRuntime(runtime, true);
    assert(layout.root == LR"(C:\selected\upstream-runtime)");
    assert(layout.data == layout.root / "data" / "libobs");
    assert(layout.modules == layout.root / "obs-plugins" / "64bit");
    const auto binary = ModuleBinary(layout.modules / "obs-ffmpeg.dll", true);
    assert(binary == layout.root / "obs-plugins" / "64bit" / "obs-ffmpeg.dll");
    assert(ModuleData(layout, binary, true) == layout.root / "data" / "obs-plugins" / "obs-ffmpeg");
    assert(!HeadlessModule(layout.modules / "frontend-tools.dll", true));
    assert(!HeadlessModule(layout.modules / "obs-vst.dll", true));
    assert(HeadlessModule(binary, true));
    assert(HeadlessModule(layout.modules / "obs-browser.dll", true));
    assert(HeadlessModule(layout.modules / "rtmp-services.dll", true));
  }
  {
    const std::filesystem::path runtime = LR"(C:\selected\fork-runtime)";
    const auto layout = LocateRuntime(runtime, false);
    assert(layout.root == runtime);
    assert(layout.data == runtime / "data" / "libobs");
    assert(layout.modules == runtime / "obs-plugins" / "64bit");
    const auto binary = ModuleBinary(layout.modules / "obs-ffmpeg.dll", false);
    assert(binary == layout.modules / "obs-ffmpeg.dll");
    assert(ModuleData(layout, binary, false) == runtime / "data" / "obs-plugins" / "obs-ffmpeg");
    assert(HeadlessModule(layout.modules / "frontend-tools.dll", false));
  }
}

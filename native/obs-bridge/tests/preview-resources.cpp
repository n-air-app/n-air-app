#include "preview-resources.hpp"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>
#include <fstream>

int main() {
  const auto root = std::filesystem::current_path() / "preview-resource-test-fixture";
  assert(!std::filesystem::exists(root));
  struct Cleanup {
    std::filesystem::path path;
    ~Cleanup() { std::filesystem::remove_all(path); }
  } cleanup{root};
  const auto runtime = root / "runtime", bridge = root / "bridge";
  std::filesystem::create_directories(runtime);
  std::filesystem::create_directories(bridge);
  using namespace bridge_preview;
  assert(!CompleteResources(runtime));
  assert(ResourceDirectory(runtime, bridge) == runtime);
  assert(ResourceDirectory({}, bridge) == bridge);
  for (const auto* name : {"roboto.png", "overflow-night-mode.png", "overflow-day-mode.png"})
    std::ofstream(bridge / name).put('x');
  assert(CompleteResources(bridge));
  assert(ResourceDirectory(runtime, bridge) == bridge);
  std::ofstream(runtime / "roboto.png").put('x');
  assert(ResourceDirectory(runtime, bridge) == bridge);
  for (const auto* name : {"overflow-night-mode.png", "overflow-day-mode.png"})
    std::ofstream(runtime / name).put('x');
  assert(ResourceDirectory(runtime, bridge) == runtime);
}

#include "crash-handler.hpp"
#include <windows.h>
#include <util/base.h>
#include <cstring>
#include <thread>

namespace {
void Crash() {
  // Only this test executable exposes deliberate SEH injection.
  RaiseException(EXCEPTION_ACCESS_VIOLATION, EXCEPTION_NONCONTINUABLE, 0, nullptr);
}
}

int main(int argc, char **argv) {
  bridge_crash::Install();
  base_set_crash_handler(bridge_crash::LibobsFatal, nullptr);
  if (argc != 2)
    return 2;
  if (std::strcmp(argv[1], "normal") == 0)
    return 0;
  if (std::strcmp(argv[1], "libobs-fatal") == 0)
    bcrash("Test-only fatal error");
  if (std::strcmp(argv[1], "thread-seh") == 0) {
    std::thread worker(Crash);
    worker.join();
    return 3;
  }
  if (std::strcmp(argv[1], "removed-directory") == 0) {
    wchar_t directory[32768]{};
    if (!GetEnvironmentVariableW(L"NAIR_OBS_BRIDGE_CRASH_DIR", directory, 32768) ||
        !RemoveDirectoryW(directory))
      return 4;
    Crash();
  }
  if (std::strcmp(argv[1], "seh") == 0)
    Crash();
  return 5;
}

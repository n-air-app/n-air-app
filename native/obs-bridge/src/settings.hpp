#pragma once

#include <util/config-file.h>
#include <obs.h>
#include <nlohmann/json.hpp>
#include <cstdint>
#include <functional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace bridge_settings
{
  using Json = nlohmann::json;
  struct Failure : std::runtime_error
  {
    std::string code;
    Failure(std::string code, const char *message) : std::runtime_error(message), code(std::move(code)) {}
  };

  // Borrowed only for the duration of Operation. Backend owns/opens/closes basic.ini
  // and global.ini, and must serialize these calls with its video/config operations.
  // Do not cache these pointers across backend shutdown/restart.
  struct Context
  {
    config_t *basic = nullptr;
    config_t *global = nullptr;
    // Must reflect both streams, recording and replay-buffer activity (fixed OSN).
    std::function<bool()> videoSettingsEnabled;
    std::function<std::vector<std::pair<uint32_t, uint32_t>>()> displayResolutions;
    // Appended fields preserve existing aggregate initialization. Existing UTF-8 directory
    // containing basic.ini, service.json/service1.json and the encoder JSON documents.
    // Backend loads these documents on startup; this module owns safe JSON writes.
    std::string configDirectory;
    // Index 0 = Stream, 1 = StreamSecond; borrowed reference, no addref/release here.
    std::function<obs_service_t *(int)> getService;
    // Root document {type, settings, hotkeys?}; setter retains service, does not save disk.
    std::function<void(int, const Json &)> setService;
    // false = streaming, true = recording; plugin settings object without a wrapper.
    std::function<Json(bool)> getEncoderSettings;
    std::function<void(const Json &, const Json &)> setEncoderSettings;
    // Invalidate prepared output/video objects after a successful Output save.
    // Next output start must reconnect its canvas/video after ForgetVideo.
    std::function<void()> outputsChanged;
    // Both streaming outputs inactive (including pending starts); Advanced Video metadata.
    std::function<bool()> streamsInactive;
    // Apply global/General fileCaching after saving Advanced.
    std::function<void()> updateSourceCache;
    // Synchronize all video instances and reset video after every Advanced save.
    std::function<void()> advancedVideoChanged;
  };

  // Call after opening basic.ini, before outputs start or applying audio monitoring.
  // Does not persist defaults or overwrite user values. Windows Videos directory is UTF-8.
  void InitializeDefaults(config_t *basic);
  Json DefaultServiceDocument();
  // After obs_startup/opening global.ini, before any obs_init_module call. Defaults
  // are in-memory only; saved priorities use the same validation/apply path as save.
  void ApplyStartupSettings(config_t *global);
  // Matches fixed OSN: disabling writes HKCU UserDuckingPreference=3 permanently.
  // Enabling ducking again does not restore that registry preference. Initializes COM
  // on the calling thread. Invoke true at startup only when configured, false before obs_shutdown
  // only when configured. Returns false for registry/COM/device/session failures.
  bool ApplyAudioDucking(bool disable);

  // Handles settings.get/category, settings.save/category/groups and
  // settings.videoDevices. settings.save returns JSON null (JS returns undefined).
  // General -> global/BasicWindow; Audio and Video -> basic/Audio and basic/Video.
  // Video saves config only: no obs_reset_video (same as fixed OSN).
  // Stream/StreamSecond require getService/setService + configDirectory, and persist
  // service.json/service1.json (type/settings/hotkeys). Output requires idle/invalidation
  // hooks; Advanced output also requires encoder document getter/setter + directory.
  // Advanced requires streamsInactive, advancedVideoChanged and updateSourceCache.
  // Missing hooks fail explicitly. Saves are not transactional: disk/apply failures
  // are propagated, but already applied config/service changes are not rolled back.
  // Catch Failure and propagate code/message in the backend error envelope.
  // Add settings.cpp to obs_backend; Windows enumeration links ole32/oleaut32/strmiids;
  // defaults/ducking also require shell32/advapi32 (CMake's Windows default libraries).
  Json Operation(const std::string &operation, const Json &args, const Context &context);
}

#pragma once

#include "obs-adapter.hpp"

#include <obs.h>
#include <util/config-file.h>
#include <nlohmann/json.hpp>
#include <array>
#include <chrono>
#include <cstdint>
#include <memory>
#include <functional>
#include <stdexcept>
#include <string>

// All control calls run on the backend request thread. Configs/canvases are borrowed.
// Stop must run before closing configs, removing canvases, or obs_shutdown.
class Outputs {
public:
  using Json = nlohmann::json;
  // Must enqueue a COPY without blocking pipe IO; false reports delivery failure.
  using Publisher = std::function<bool(const Json &)>;
  struct Failure : std::runtime_error {
    std::string code;
    Failure(std::string code, const char *message)
        : std::runtime_error(message), code(std::move(code)) {}
  };

  Outputs(std::string session, Publisher publisher);
  ~Outputs();
  Outputs(const Outputs &) = delete;
  Outputs &operator=(const Outputs &) = delete;
  void SetConfigs(config_t *basic, config_t *global);
  void SetService(int index, const Json &service);
  obs_service_t *GetService(int index) const;
  Json GetServiceDocument(int index) const;
  Json GetEncoderSettings(bool recording) const;
  void SetEncoderSettings(const Json &streaming, const Json &recording);
  Json Operation(const std::string &operation, const Json &args, bridge_obs::VideoInfo *resolvedVideo = nullptr);
  struct PerformanceCounter {
    bool active = false;
    uint64_t generation = 0;
    uint64_t startedAt = 0;
    uint64_t bytes = 0;
    int droppedFrames = 0;
    int totalFrames = 0;
  };
  // Request-thread snapshot: main stream, secondary stream, recording (no replay).
  std::array<PerformanceCounter, 3> GetPerformanceCounters() const;
  bool IsActive() const;
  bool StreamsInactive() const;
  // Requires all outputs idle; keeps canvas assignments, configs, and service documents.
  void InvalidatePreparedOutputs();
  bool UsesVideo(const bridge_obs::VideoInfo *canvas) const;
  // Call BEFORE resetting/removing the canvas, including an unchanged canvas identity.
  void ForgetVideo(const bridge_obs::VideoInfo *canvas);
  // Completes a replay mux already signaled as writing before releasing outputs.
  // Invoke before backend teardown; transport hard-close cannot guarantee saved files.
  // Waits at most 45s for mux completion (SDK drain/kill budget is 35s);
  // this does not bound a Publisher violating its nonblocking contract.
  // On output_shutdown_timeout, retains live callback/plugin ownership: caller
  // MUST terminate the isolated backend instead of continuing obs_shutdown.
  // Backend teardown supplies a shared deadline with Substream::Shutdown.
  void Stop(std::chrono::steady_clock::time_point deadline =
                std::chrono::steady_clock::now() + std::chrono::seconds(45));

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

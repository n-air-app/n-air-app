#pragma once

#include <obs.h>
#include <util/config-file.h>
#include <nlohmann/json.hpp>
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
  using Publisher = std::function<bool(const Json&)>;
  struct Failure : std::runtime_error {
    std::string code;
    Failure(std::string code, const char* message)
        : std::runtime_error(message), code(std::move(code)) {}
  };

  Outputs(std::string session, Publisher publisher);
  ~Outputs();
  Outputs(const Outputs&) = delete;
  Outputs& operator=(const Outputs&) = delete;
  void SetConfigs(config_t* basic, config_t* global);
  void SetService(int index, const Json& service);
  obs_service_t* GetService(int index) const;
  Json GetServiceDocument(int index) const;
  Json GetEncoderSettings(bool recording) const;
  void SetEncoderSettings(const Json& streaming, const Json& recording);
  Json Operation(const std::string& operation, const Json& args, obs_video_info* resolvedVideo = nullptr);
  bool IsActive() const;
  bool StreamsInactive() const;
  // Requires all outputs idle; keeps canvas assignments, configs, and service documents.
  void InvalidatePreparedOutputs();
  bool UsesVideo(const obs_video_info* canvas) const;
  // Call BEFORE resetting/removing the canvas, including an unchanged canvas identity.
  void ForgetVideo(const obs_video_info* canvas);
  void Stop();

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

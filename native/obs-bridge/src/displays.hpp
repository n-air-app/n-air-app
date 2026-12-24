#pragma once

#include "obs-adapter.hpp"

#include <obs.h>
#include <nlohmann/json.hpp>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>

// Operation/DetachCanvas/Stop are called on the serialized backend request thread.
class Displays {
public:
  using Json = nlohmann::json;
  struct Failure : std::runtime_error {
    std::string code;
    Failure(std::string code, const std::string &message) : std::runtime_error(message), code(std::move(code)) {}
  };
  // Empty directory selects resources alongside the backend executable.
  explicit Displays(std::string resourceDirectory = {});
  ~Displays();
  Displays(const Displays &) = delete;
  Displays &operator=(const Displays &) = delete;

  // For create/createSourcePreview, backend resolves args[4] to its live canvas.
  // A null argument selects libobs' default canvas; a non-null unresolved ID must fail.
  Json Operation(const std::string &operation, const Json &args, bridge_obs::VideoInfo *canvas = nullptr);
  // Must precede bridge_obs::RemoveVideo, including shutdown; waits for draw callbacks.
  void DetachCanvas(bridge_obs::VideoInfo *canvas);
  // Only after bridge_obs::RemoveVideo fails, while the original canvas is still live.
  void RestoreCanvas(bridge_obs::VideoInfo *canvas);
  void Stop();

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

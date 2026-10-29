#pragma once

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
    Failure(std::string code, const std::string& message) : std::runtime_error(message), code(std::move(code)) {}
  };
  // Empty directory selects resources alongside the backend executable.
  explicit Displays(std::string resourceDirectory = {});
  ~Displays();
  Displays(const Displays&) = delete;
  Displays& operator=(const Displays&) = delete;

  // For create/createSourcePreview, backend resolves args[4] to its live canvas.
  // A null argument selects libobs' default canvas; a non-null unresolved ID must fail.
  Json Operation(const std::string& operation, const Json& args, obs_video_info* canvas = nullptr);
  // Must precede obs_remove_video_info, including shutdown; waits for draw callbacks.
  void DetachCanvas(obs_video_info* canvas);
  // Only after obs_remove_video_info fails, while the original canvas is still live.
  void RestoreCanvas(obs_video_info* canvas);
  void Stop();

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

#pragma once

#include <nlohmann/json.hpp>
#include <memory>
#include <chrono>

// Request-thread control; output signals may arrive from libobs worker threads.
// Shutdown must complete before destroying main video/audio or unloading libobs.
class Substream {
public:
  using Json = nlohmann::json;
  Substream();
  ~Substream();
  Substream(const Substream &) = delete;
  Substream &operator=(const Substream &) = delete;
  Json Operation(const std::string &operation, const Json &args);
  bool IsActive() const;
  void Shutdown(std::chrono::steady_clock::time_point deadline =
                    std::chrono::steady_clock::now() + std::chrono::seconds(45));

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

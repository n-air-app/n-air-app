#pragma once

#include <obs.h>
#include <nlohmann/json.hpp>
#include <functional>
#include <memory>
#include <string>

class SourceEvents {
public:
  using Json = nlohmann::json;
  using Publisher = std::function<bool(const Json &)>;
  SourceEvents(std::string session, Publisher publish);
  ~SourceEvents();
  SourceEvents(const SourceEvents &) = delete;
  SourceEvents &operator=(const SourceEvents &) = delete;
  void Register(obs_source_t *source);
  void Subscribe(const std::string &generation);
  void Unsubscribe();
  void Stop();

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

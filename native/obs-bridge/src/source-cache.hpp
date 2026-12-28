#pragma once

#include <obs.h>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace bridge_source_cache {
struct Failure : std::runtime_error {
  std::string code;
  Failure(std::string code, const std::string &message);
};

// Construct after obs_startup; Shutdown (or destroy) BEFORE obs_shutdown.
// Calls enqueue work, not successful application. CheckFailure/WaitForIdle expose
// asynchronous errors; reporter runs on the worker OR a source signal thread,
// never under the manager lock. Register auto-connects show/hide/update/remove;
// backend must Register every public/private ffmpeg source. Manual NotifyChanged,
// NotifyVisibilityChanged and Unregister remain supported (duplicate-safe).
// Unregister queues disconnection on the worker; Shutdown joins all disconnections.
// Source arguments are borrowed on entry; queued work retains its own references.
class SourceCache {
public:
  using Reporter = std::function<void(const Failure &)>;
  explicit SourceCache(Reporter reporter = {});
  ~SourceCache();
  SourceCache(const SourceCache &) = delete;
  SourceCache &operator=(const SourceCache &) = delete;
  void Register(obs_source_t *source);
  void Unregister(obs_source_t *source);
  void NotifyChanged(obs_source_t *source);
  void NotifyVisibilityChanged(obs_source_t *source);
  void Reevaluate(bool enabled);
  // Throw one queued failure (consumed), or return when no failure is pending.
  void CheckFailure();
  std::vector<Failure> TakeFailures();
  // For validation/shutdown coordination only, not the synchronous settings hook.
  // Returns false on timeout; throws queued application errors once idle.
  bool WaitForIdle(std::chrono::milliseconds timeout);
  uint64_t Budget() const;
  uint64_t CachedBytes() const;
  // Idempotent; cancels polling, disables managed caches, releases refs and joins.
  // Do not call from Reporter; Reporter must not block or touch backend config.
  void Shutdown();

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};
}

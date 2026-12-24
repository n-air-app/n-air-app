#include "source-cache.hpp"
#include "obs-adapter.hpp"

#include <util/platform.h>
#include <algorithm>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <limits>
#include <map>
#include <mutex>
#include <thread>
#include <utility>

namespace bridge_source_cache {
Failure::Failure(std::string value, const std::string &message)
    : std::runtime_error(message), code(std::move(value)) {}
namespace {
using Clock = std::chrono::steady_clock;
thread_local obs_source_t *applyingSource = nullptr;
struct Applying {
  obs_source_t *previous;
  explicit Applying(obs_source_t *source) : previous(applyingSource) { applyingSource = source; }
  ~Applying() { applyingSource = previous; }
};
struct Data {
  obs_data_t *value;
  explicit Data(obs_source_t *source) : value(obs_source_get_settings(source)) {
    if (!value)
      throw Failure("source_cache_settings_failed", "Cannot read media source settings");
  }
  ~Data() { obs_data_release(value); }
};
struct Call {
  calldata_t value{};
  ~Call() { calldata_free(&value); }
};
bool IsMedia(obs_source_t *source) {
#if NAIR_OBS_UPSTREAM
  return false; // The stock plugin has no cache procedures; ordinary playback remains available.
#endif
  const char *id = source ? obs_source_get_unversioned_id(source) : nullptr;
  return id && std::strcmp(id, "ffmpeg_source") == 0;
}
void Apply(obs_source_t *source, bool enabled, const std::function<void(obs_data_t *)> &beforeUpdate = {}) {
  Data data(source);
  if (obs_data_get_bool(data.value, "caching") == enabled)
    return;
  obs_data_set_bool(data.value, "caching", enabled);
  if (beforeUpdate)
    beforeUpdate(data.value);
  Applying applying(source);
  obs_source_update(source, data.value);
  Data actual(source);
  if (obs_data_get_bool(actual.value, "caching") != enabled)
    throw Failure("source_cache_apply_failed", "Media source rejected caching settings");
}
uint64_t RawSize(obs_source_t *source, bool &haveVideo) {
  Call call;
  auto *handler = obs_source_get_proc_handler(source);
  if (!handler || !proc_handler_call(handler, "get_file_info", &call.value) ||
      !calldata_get_bool(&call.value, "have_video", &haveVideo))
    throw Failure("source_cache_proc_failed", "ffmpeg_source get_file_info is unavailable or malformed");
  if (!haveVideo)
    return 0;
  int64_t format = 0, width = 0, height = 0, frames = 0;
  if (!calldata_get_int(&call.value, "pix_format", &format) ||
      !calldata_get_int(&call.value, "width", &width) ||
      !calldata_get_int(&call.value, "height", &height) ||
      !calldata_get_int(&call.value, "num_frames", &frames) ||
      width < 0 || height < 0 || frames < 0)
    throw Failure("source_cache_metadata_failed", "Invalid media dimensions/frame count");
  // Fixed media-playback reports the decoded OBS format, not codec->format.
  // Dimensions/frame count can be ready before the first decoded frame sets it.
  if (!width || !height || !frames || format == VIDEO_FORMAT_NONE)
    return 0;
  // Fixed OSN's estimates, including Y800/I444/BGR3 at four bytes per pixel.
  unsigned twiceBpp = 0;
  switch (format) {
  case VIDEO_FORMAT_I420:
  case VIDEO_FORMAT_NV12:
  case VIDEO_FORMAT_I40A:
    twiceBpp = 3;
    break;
  case VIDEO_FORMAT_YVYU:
  case VIDEO_FORMAT_YUY2:
  case VIDEO_FORMAT_UYVY:
  case VIDEO_FORMAT_I422:
  case VIDEO_FORMAT_I42A:
    twiceBpp = 4;
    break;
  case VIDEO_FORMAT_RGBA:
  case VIDEO_FORMAT_BGRA:
  case VIDEO_FORMAT_BGRX:
  case VIDEO_FORMAT_Y800:
  case VIDEO_FORMAT_I444:
  case VIDEO_FORMAT_BGR3:
  case VIDEO_FORMAT_YUVA:
  case VIDEO_FORMAT_AYUV:
    twiceBpp = 8;
    break;
  default:
    throw Failure("source_cache_format_unsupported", "Fixed OSN has no cache size estimate for this pixel format");
  }
  uint64_t product = static_cast<uint64_t>(width);
  for (uint64_t factor : {static_cast<uint64_t>(height), static_cast<uint64_t>(frames), uint64_t(twiceBpp)}) {
    if (product > std::numeric_limits<uint64_t>::max() / factor)
      throw Failure("source_cache_metadata_failed", "Media cache size overflow");
    product *= factor;
  }
  return product / 2;
}
bool Playing(obs_source_t *source) {
  Call call;
  bool playing = false;
  auto *handler = obs_source_get_proc_handler(source);
  if (!handler || !proc_handler_call(handler, "get_playing", &call.value) ||
      !calldata_get_bool(&call.value, "playing", &playing))
    throw Failure("source_cache_proc_failed", "ffmpeg_source get_playing is unavailable or malformed");
  return playing;
}
}

struct SourceCache::Impl {
  struct Entry {
    Impl *owner;
    signal_handler_t *signals = nullptr;
    obs_source_t *source;
    uint64_t size = 0, charged = 0, revision = 0, processedRevision = UINT64_MAX;
    bool pending = true, reset = true, removed = false;
    std::string appliedSettings;
    unsigned sizePolls = 0, playPolls = 0;
    Clock::time_point due = Clock::now();
    Entry(Impl *parent, obs_source_t *value) : owner(parent), source(obs_source_get_ref(value)) {
      if (!source)
        throw Failure("source_cache_source_unavailable", "Cannot retain media source");
    }
    ~Entry() {
      Disconnect();
      obs_source_release(source);
    }
    void Connect() {
      signals = obs_source_get_signal_handler(source);
      if (!signals)
        throw Failure("source_cache_signals_unavailable", "Media source has no signal handler");
      signal_handler_connect(signals, "show", Visibility, this);
      signal_handler_connect(signals, "hide", Visibility, this);
      signal_handler_connect(signals, "update", Updated, this);
      signal_handler_connect(signals, "remove", Removed, this);
    }
    void Disconnect() {
      if (!signals)
        return;
      signal_handler_disconnect(signals, "show", Visibility, this);
      signal_handler_disconnect(signals, "hide", Visibility, this);
      signal_handler_disconnect(signals, "update", Updated, this);
      signal_handler_disconnect(signals, "remove", Removed, this);
      signals = nullptr;
    }
    static void Visibility(void *data, calldata_t *) noexcept { static_cast<Entry *>(data)->Signal(false, false); }
    static void Updated(void *data, calldata_t *) noexcept { static_cast<Entry *>(data)->Signal(true, false); }
    static void Removed(void *data, calldata_t *) noexcept { static_cast<Entry *>(data)->Signal(false, true); }
    void Signal(bool resetSize, bool remove) noexcept {
      try {
        std::lock_guard<std::mutex> lock(owner->mutex);
        if (applyingSource == source) {
          appliedSettings.clear();
          return;
        }
        if (owner->stopping || removed)
          return;
        if (resetSize && !appliedSettings.empty()) {
          Data settings(source);
          const char *json = obs_data_get_json_with_defaults(settings.value);
          const bool ownUpdate = json && appliedSettings == json;
          appliedSettings.clear();
          if (ownUpdate)
            return;
        }
        if (remove) {
          auto found = owner->sources.find(source);
          if (found == owner->sources.end())
            return;
          owner->retired.push_back(found->second);
          removed = true;
          ++revision;
          owner->sources.erase(found);
        } else {
          owner->Queue(*this, resetSize);
        }
        owner->wake.notify_all();
      } catch (const Failure &failure) {
        try {
          owner->Report(failure);
        } catch (...) {
        }
      } catch (const std::exception &failure) {
        try {
          owner->Report(Failure("source_cache_callback_failed", failure.what()));
        } catch (...) {
        }
      } catch (...) {
        try {
          owner->Report(Failure("source_cache_callback_failed", "Unknown source signal callback failure"));
        } catch (...) {
        }
      }
    }
  };
  mutable std::mutex mutex;
  std::mutex connections;
  std::condition_variable wake;
  std::map<obs_source_t *, std::shared_ptr<Entry>> sources;
  std::deque<std::shared_ptr<Entry>> retired;
  std::vector<Failure> failures;
  Reporter reporter;
  std::thread worker;
  uint64_t budget = 0, cached = 0;
  bool enabled = true, stopping = false, busy = false;

  explicit Impl(Reporter value) : reporter(std::move(value)) {
#if NAIR_OBS_UPSTREAM
    enabled = false;
    return;
#endif
    const uint64_t ram = os_get_sys_total_size();
    if (!ram)
      throw Failure("source_cache_memory_failed", "Cannot determine physical RAM cache budget");
    budget = std::min<uint64_t>(2004800000ULL, ram / 2);
    worker = std::thread([this] { Run(); });
  }
  void Report(const Failure &failure) {
    {
      std::lock_guard<std::mutex> lock(mutex);
      failures.push_back(failure);
    }
    if (reporter) {
      try {
        reporter(failure);
      } catch (...) {
        std::lock_guard<std::mutex> lock(mutex);
        failures.emplace_back("source_cache_reporter_failed", "Source cache failure reporter threw");
      }
    }
  }
  void Queue(Entry &entry, bool reset) {
    ++entry.revision;
    entry.pending = true;
    entry.reset = entry.reset || reset;
    entry.due = Clock::now();
  }
  void ApplyEntry(Entry &entry, bool enabled) {
    Apply(entry.source, enabled, [this, &entry](obs_data_t *settings) {
      const char *json = obs_data_get_json_with_defaults(settings);
      if (!json)
        throw Failure("source_cache_settings_failed", "Cannot snapshot media source settings");
      std::lock_guard<std::mutex> lock(mutex);
      // VIDEO updates signal later on the render thread, not the applying thread.
      entry.appliedSettings = json;
    });
  }
  void Released(Entry &entry) {
    std::lock_guard<std::mutex> lock(mutex);
    if (!entry.charged)
      return;
    cached -= entry.charged;
    entry.charged = 0;
    for (auto &pair : sources) {
      if (pair.second.get() != &entry && !pair.second->charged)
        Queue(*pair.second, false);
    }
    wake.notify_all();
  }
  bool Current(const Entry &entry, uint64_t revision) {
    std::lock_guard<std::mutex> lock(mutex);
    return !stopping && !entry.removed && entry.revision == revision;
  }
  void Retry(Entry &entry, uint64_t revision, std::chrono::milliseconds delay) {
    std::lock_guard<std::mutex> lock(mutex);
    if (stopping || entry.removed || entry.revision != revision)
      return;
    entry.pending = true;
    entry.due = Clock::now() + delay;
  }
  void Process(Entry &entry, uint64_t revision, bool reset, bool globalEnabled) {
    if (entry.processedRevision != revision) {
      entry.processedRevision = revision;
      entry.sizePolls = entry.playPolls = 0;
    }
    if (reset) {
      ApplyEntry(entry, false);
      Released(entry);
      entry.size = 0;
    }
    if (!Current(entry, revision))
      return;
    Data settings(entry.source);
    const bool eligible = globalEnabled && !obs_source_removed(entry.source) &&
                          obs_data_get_bool(settings.value, "looping") &&
                          obs_data_get_bool(settings.value, "is_local_file") &&
                          (obs_source_showing(entry.source) || !obs_data_get_bool(settings.value, "close_when_inactive"));
    if (!eligible) {
      ApplyEntry(entry, false);
      Released(entry);
      return;
    }
    if (!entry.size) {
      bool video = false;
      entry.size = RawSize(entry.source, video);
      if (!entry.size) {
        if (video) {
          if (++entry.sizePolls < 10)
            Retry(entry, revision, std::chrono::milliseconds(500));
          else
            throw Failure("source_cache_metadata_timeout", "Media size remained unavailable after ten polls");
        }
        return;
      }
    }
    if (!Current(entry, revision))
      return;
    bool fits;
    {
      std::lock_guard<std::mutex> lock(mutex);
      // Strict inequality matches fixed shouldCacheSource, including full-budget eviction.
      fits = entry.charged ? cached < budget : entry.size < budget && cached < budget - entry.size;
    }
    if (!fits) {
      ApplyEntry(entry, false);
      Released(entry);
      return;
    }
    if (entry.charged) {
      ApplyEntry(entry, true);
      return;
    }
    if (!Playing(entry.source)) {
      if (++entry.playPolls < 10)
        Retry(entry, revision, std::chrono::milliseconds(100));
      return; // Not playing is a normal condition, unlike a missing proc.
    }
    if (!Current(entry, revision))
      return;
    ApplyEntry(entry, true);
    {
      std::lock_guard<std::mutex> lock(mutex);
      entry.charged = entry.size;
      cached += entry.charged;
    }
  }
  void Run() {
    for (;;) {
      std::shared_ptr<Entry> entry;
      uint64_t revision = 0;
      bool reset = false, globalEnabled = false, cleanup = false;
      {
        std::unique_lock<std::mutex> lock(mutex);
        for (;;) {
          if (!retired.empty()) {
            entry = std::move(retired.front());
            retired.pop_front();
            cleanup = true;
            break;
          }
          if (stopping)
            return;
          auto next = Clock::time_point::max();
          for (auto &pair : sources) {
            if (!pair.second->pending)
              continue;
            if (pair.second->due <= Clock::now()) {
              entry = pair.second;
              break;
            }
            next = std::min(next, pair.second->due);
          }
          if (entry) {
            entry->pending = false;
            revision = entry->revision;
            reset = entry->reset;
            entry->reset = false;
            globalEnabled = enabled;
            break;
          }
          wake.notify_all();
          if (next == Clock::time_point::max())
            wake.wait(lock);
          else
            wake.wait_until(lock, next);
        }
        busy = true;
      }
      try {
        if (cleanup) {
          {
            std::lock_guard<std::mutex> connectionsLock(connections);
            entry->Disconnect();
          }
          ApplyEntry(*entry, false);
          Released(*entry);
        } else
          Process(*entry, revision, reset, globalEnabled);
      } catch (const Failure &failure) {
        Report(failure);
        // Fail closed. Retain accounting if disabling itself fails.
        try {
          ApplyEntry(*entry, false);
          Released(*entry);
        } catch (const Failure &disableFailure) {
          Report(disableFailure);
        }
      } catch (const std::exception &failure) {
        Report(Failure("source_cache_apply_failed", failure.what()));
        try {
          ApplyEntry(*entry, false);
          Released(*entry);
        } catch (const std::exception &error) {
          Report(Failure("source_cache_apply_failed", error.what()));
        }
      } catch (...) {
        Report(Failure("source_cache_apply_failed", "Unknown media cache worker failure"));
        try {
          ApplyEntry(*entry, false);
          Released(*entry);
        } catch (...) {
          Report(Failure("source_cache_apply_failed", "Cannot disable media caching after worker failure"));
        }
      }
      entry.reset(); // Release retired source on this thread before announcing idle.
      {
        std::lock_guard<std::mutex> lock(mutex);
        busy = false;
      }
      wake.notify_all();
    }
  }
};

SourceCache::SourceCache(Reporter reporter) : impl_(std::make_unique<Impl>(std::move(reporter))) {}
SourceCache::~SourceCache() { Shutdown(); }
void SourceCache::Register(obs_source_t *source) {
  if (!IsMedia(source))
    return;
  CheckFailure();
  std::lock_guard<std::mutex> connections(impl_->connections);
  auto entry = std::make_shared<Impl::Entry>(impl_.get(), source);
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    if (impl_->stopping)
      throw Failure("source_cache_shutdown", "Source cache is shut down");
    if (!impl_->sources.emplace(source, entry).second)
      return;
  }
  // Connect outside the manager lock: OBS serializes signal callbacks internally.
  try {
    entry->Connect();
  } catch (...) {
    Unregister(source);
    throw;
  }
  impl_->wake.notify_all();
}
void SourceCache::Unregister(obs_source_t *source) {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  auto found = impl_->sources.find(source);
  if (found == impl_->sources.end())
    return;
  found->second->removed = true;
  ++found->second->revision;
  impl_->retired.push_back(std::move(found->second));
  impl_->sources.erase(found);
  impl_->wake.notify_all();
}
void SourceCache::NotifyChanged(obs_source_t *source) {
  if (applyingSource == source || !IsMedia(source))
    return;
  CheckFailure();
  std::lock_guard<std::mutex> lock(impl_->mutex);
  if (impl_->stopping)
    throw Failure("source_cache_shutdown", "Source cache is shut down");
  auto found = impl_->sources.find(source);
  if (found == impl_->sources.end())
    throw Failure("source_cache_source_unregistered", "Register media source before notifying settings changes");
  impl_->Queue(*found->second, true);
  impl_->wake.notify_all();
}
void SourceCache::NotifyVisibilityChanged(obs_source_t *source) {
  if (!IsMedia(source))
    return;
  CheckFailure();
  std::lock_guard<std::mutex> lock(impl_->mutex);
  if (impl_->stopping)
    throw Failure("source_cache_shutdown", "Source cache is shut down");
  auto found = impl_->sources.find(source);
  if (found == impl_->sources.end())
    throw Failure("source_cache_source_unregistered", "Register media source before notifying visibility changes");
  impl_->Queue(*found->second, false);
  impl_->wake.notify_all();
}
void SourceCache::Reevaluate(bool enabled) {
#if NAIR_OBS_UPSTREAM
  if (enabled)
    throw Failure("unsupported_feature", "OBS 33 ffmpeg_source does not implement media file caching");
#endif
  CheckFailure();
  std::lock_guard<std::mutex> lock(impl_->mutex);
  if (impl_->stopping)
    throw Failure("source_cache_shutdown", "Source cache is shut down");
  impl_->enabled = enabled;
  for (auto &pair : impl_->sources)
    impl_->Queue(*pair.second, false);
  impl_->wake.notify_all();
}
void SourceCache::CheckFailure() {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  if (impl_->failures.empty())
    return;
  Failure failure = impl_->failures.front();
  impl_->failures.erase(impl_->failures.begin());
  throw failure;
}
std::vector<Failure> SourceCache::TakeFailures() {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  std::vector<Failure> result;
  result.swap(impl_->failures);
  return result;
}
bool SourceCache::WaitForIdle(std::chrono::milliseconds timeout) {
  std::unique_lock<std::mutex> lock(impl_->mutex);
  const bool idle = impl_->wake.wait_for(lock, timeout, [this] {
    if (impl_->busy || !impl_->retired.empty())
      return false;
    for (const auto &pair : impl_->sources)
      if (pair.second->pending)
        return false;
    return true;
  });
  lock.unlock();
  if (idle)
    CheckFailure();
  return idle;
}
uint64_t SourceCache::Budget() const { return impl_->budget; }
uint64_t SourceCache::CachedBytes() const {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  return impl_->cached;
}
void SourceCache::Shutdown() {
  {
    std::lock_guard<std::mutex> connections(impl_->connections);
    std::lock_guard<std::mutex> lock(impl_->mutex);
    if (!impl_->stopping) {
      impl_->stopping = true;
      for (auto &pair : impl_->sources) {
        pair.second->removed = true;
        impl_->retired.push_back(std::move(pair.second));
      }
      impl_->sources.clear();
    }
  }
  impl_->wake.notify_all();
  if (impl_->worker.joinable())
    impl_->worker.join();
}
}

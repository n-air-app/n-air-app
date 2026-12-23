#pragma once

#include <obs.h>
#include <obs-audio-controls.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>

class AudioMeters {
public:
  using Json = nlohmann::json;
  using Publisher = std::function<bool(const Json &)>;
  struct Failure : std::runtime_error {
    std::string code;
    Failure(std::string code, const char *message) : std::runtime_error(message), code(std::move(code)) {}
  };

  AudioMeters(std::string session, Publisher publisher)
      : session_(std::move(session)), publish_(std::move(publisher)), worker_([this] { PublishLoop(); }) {}
  ~AudioMeters() { Stop(); }
  AudioMeters(const AudioMeters &) = delete;
  AudioMeters &operator=(const AudioMeters &) = delete;

  Json Operation(const std::string &operation, const Json &args, obs_source_t *source = nullptr) {
    std::unique_lock<std::mutex> lock(mutex_);
    if (stopped_)
      throw Failure("session_closed", "Audio meters are stopped");
    if (operation == "volmeter.subscribe") {
      subscribed_ = true;
      return nullptr;
    }
    if (operation == "volmeter.unsubscribe") {
      subscribed_ = false;
      return nullptr;
    }
    if (operation == "volmeter.create") {
      const auto type = args.at(0).get<int>();
      if (type < OBS_FADER_CUBIC || type > OBS_FADER_LOG)
        throw Failure("invalid_argument", "Invalid meter fader type");
      auto entry = std::make_unique<Entry>();
      entry->meter = obs_volmeter_create(static_cast<obs_fader_type>(type));
      if (!entry->meter)
        throw Failure("meter_create_failed", "Cannot create volmeter");
      const auto id = std::to_string(++nextId_);
      auto *context = entry.get();
      meters_.emplace(id, std::move(entry));
      obs_volmeter_add_callback(context->meter, AudioCallback, context);
      return {{"kind", "volmeter"}, {"id", id}};
    }
    const auto id = args.at(0).get<std::string>();
    const auto found = meters_.find(id);
    if (found == meters_.end())
      throw Failure("invalid_reference", "Invalid volmeter reference");
    auto &entry = *found->second;
    if (operation == "volmeter.destroy") {
      auto removed = std::move(found->second);
      meters_.erase(found);
      lock.unlock();
      // Never hold the registry or snapshot mutex while libobs drains its callback.
      removed.reset();
      return nullptr;
    }
    if (operation == "volmeter.attach") {
      if (!source)
        throw Failure("invalid_reference", "Invalid source reference");
      obs_volmeter_remove_callback(entry.meter, AudioCallback, &entry);
      obs_volmeter_detach_source(entry.meter);
      {
        std::lock_guard<std::mutex> snapshot(entry.snapshotMutex);
        entry.magnitude.fill(-65535.0f);
        entry.peak.fill(-65535.0f);
        entry.inputPeak.fill(-65535.0f);
        entry.updated = Clock::time_point{};
      }
      if (entry.source)
        obs_weak_source_release(entry.source);
      entry.source = nullptr;
      if (!obs_volmeter_attach_source(entry.meter, source)) {
        obs_volmeter_add_callback(entry.meter, AudioCallback, &entry);
        throw Failure("meter_attach_failed", "Cannot attach volmeter source");
      }
      auto *weak = obs_source_get_weak_source(source);
      const auto *sourceType = obs_source_get_unversioned_id(source);
      entry.audioInput = sourceType && std::strcmp(sourceType, "wasapi_input_capture") == 0;
      entry.muted.store(obs_source_muted(source), std::memory_order_relaxed);
      if (entry.source)
        obs_weak_source_release(entry.source);
      entry.source = weak;
      obs_volmeter_add_callback(entry.meter, AudioCallback, &entry);
      return nullptr;
    }
    if (operation == "volmeter.detach") {
      obs_volmeter_detach_source(entry.meter);
      if (entry.source)
        obs_weak_source_release(entry.source);
      entry.source = nullptr;
      return nullptr;
    }
    throw Failure("not_implemented", "Volmeter operation is not implemented");
  }

  void Stop() {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopped_ = true;
      subscribed_ = false;
    }
    wake_.notify_all();
    if (worker_.joinable()) {
#ifdef _WIN32
      // Retry cancellation: Stop may race the transition into synchronous WriteFile.
      while (!workerExited_.load(std::memory_order_acquire)) {
        CancelSynchronousIo(worker_.native_handle());
        std::unique_lock<std::mutex> lock(mutex_);
        wake_.wait_for(lock, std::chrono::milliseconds(10), [this] {
          return workerExited_.load(std::memory_order_acquire);
        });
      }
#endif
      worker_.join();
    }
    std::map<std::string, std::unique_ptr<Entry>> removed;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      removed.swap(meters_);
    }
    // Contexts stay alive through obs_volmeter_remove_callback, including in-flight callbacks.
    removed.clear();
  }

private:
  using Clock = std::chrono::steady_clock;
  struct Entry {
    obs_volmeter_t *meter = nullptr;
    obs_weak_source_t *source = nullptr;
    std::mutex snapshotMutex;
    std::array<float, MAX_AUDIO_CHANNELS> magnitude{};
    std::array<float, MAX_AUDIO_CHANNELS> peak{};
    std::array<float, MAX_AUDIO_CHANNELS> inputPeak{};
    std::atomic<bool> audioInput{false};
    std::atomic<bool> muted{false};
    Clock::time_point updated{};
    ~Entry() {
      if (meter) {
        obs_volmeter_remove_callback(meter, AudioCallback, this);
        obs_volmeter_destroy(meter);
      }
      if (source)
        obs_weak_source_release(source);
    }
  };

  static float Sane(float value) {
    return std::isfinite(value) ? value : (value > 0 ? 0.0f : -65535.0f);
  }

  static void AudioCallback(void *context, const float magnitude[MAX_AUDIO_CHANNELS],
                            const float peak[MAX_AUDIO_CHANNELS], const float inputPeak[MAX_AUDIO_CHANNELS]) {
    auto &entry = *static_cast<Entry *>(context);
    std::lock_guard<std::mutex> lock(entry.snapshotMutex);
    if (entry.muted.load(std::memory_order_relaxed) && !entry.audioInput.load(std::memory_order_relaxed))
      return;
    entry.updated = Clock::now();
    for (size_t channel = 0; channel < MAX_AUDIO_CHANNELS; ++channel) {
      entry.magnitude[channel] = Sane(magnitude[channel]);
      entry.peak[channel] = Sane(peak[channel]);
      entry.inputPeak[channel] = Sane(inputPeak[channel]);
    }
  }

  Json Batch() {
    Json batch = Json::array();
    const auto now = Clock::now();
    for (const auto &pair : meters_) {
      auto &entry = *pair.second;
      using SourceRef = std::unique_ptr<obs_source_t, decltype(&obs_source_release)>;
      SourceRef source(entry.source ? obs_weak_source_get_source(entry.source) : nullptr, obs_source_release);
      if (!source)
        continue;
      const auto *sourceType = obs_source_get_unversioned_id(source.get());
      const bool audioInput = sourceType && std::strcmp(sourceType, "wasapi_input_capture") == 0;
      const bool muted = obs_source_muted(source.get());
      entry.audioInput.store(audioInput, std::memory_order_relaxed);
      entry.muted.store(muted, std::memory_order_relaxed);
      const auto channels = std::min<size_t>(obs_volmeter_get_nr_channels(entry.meter), MAX_AUDIO_CHANNELS);
      std::lock_guard<std::mutex> snapshot(entry.snapshotMutex);
      const bool stale = now - entry.updated > std::chrono::milliseconds(300);
      if (stale) {
        entry.magnitude.fill(-65535.0f);
        entry.peak.fill(-65535.0f);
        entry.inputPeak.fill(-65535.0f);
        entry.updated = now;
      }
      if (muted && !audioInput && !stale)
        continue;
      Json magnitude = Json::array(), peak = Json::array(), inputPeak = Json::array();
      for (size_t channel = 0; channel < channels; ++channel) {
        magnitude.push_back(entry.magnitude[channel]);
        peak.push_back(entry.peak[channel]);
        inputPeak.push_back(entry.inputPeak[channel]);
      }
      batch.push_back({{"id", pair.first}, {"sourceName", obs_source_get_name(source.get())}, {"magnitude", std::move(magnitude)}, {"peak", std::move(peak)}, {"inputPeak", std::move(inputPeak)}});
    }
    return batch;
  }

  void PublishLoop() noexcept {
    try {
      std::unique_lock<std::mutex> lock(mutex_);
      auto next = Clock::now() + std::chrono::milliseconds(50);
      while (!stopped_) {
        if (wake_.wait_until(lock, next, [this] { return stopped_; }))
          break;
        next = Clock::now() + std::chrono::milliseconds(50);
        if (!subscribed_)
          continue;
        Json event{{"version", 1}, {"session", session_}, {"event", "volmeter"}, {"value", Batch()}};
        lock.unlock();
        const bool delivered = !subscribed_.load(std::memory_order_acquire) || publish_(event);
        lock.lock();
        if (!delivered) {
          stopped_ = true;
          subscribed_ = false;
        }
      }
    } catch (...) {
      std::lock_guard<std::mutex> lock(mutex_);
      stopped_ = true;
      subscribed_ = false;
    }
    workerExited_.store(true, std::memory_order_release);
    wake_.notify_all();
  }

  const std::string session_;
  const Publisher publish_;
  std::mutex mutex_;
  std::condition_variable wake_;
  bool stopped_ = false;
  std::atomic<bool> subscribed_{false};
  std::atomic<bool> workerExited_{false};
  uint64_t nextId_ = 0;
  std::map<std::string, std::unique_ptr<Entry>> meters_;
  std::thread worker_;
};

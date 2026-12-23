#include "source-events.hpp"

#include <chrono>
#include <condition_variable>
#include <map>
#include <mutex>
#include <thread>
#include <utility>
#include <vector>

struct SourceEvents::Impl {
  struct Entry {
    uint32_t width, height, flags;
  };
  using Weak = std::unique_ptr<obs_weak_source_t, decltype(&obs_weak_source_release)>;
  using Source = std::unique_ptr<obs_source_t, decltype(&obs_source_release)>;
  std::string session;
  Publisher publish;
  signal_handler_t *signals;
  std::mutex mutex;
  std::condition_variable wake;
  std::map<obs_weak_source_t *, Entry> sources;
  std::string generation;
  bool stopped = false;
  std::thread worker;

  Impl(std::string identity, Publisher publisher)
      : session(std::move(identity)), publish(std::move(publisher)), signals(obs_get_signal_handler()) {
    signal_handler_connect(signals, "source_create", Created, this);
    signal_handler_connect(signals, "source_remove", Removed, this);
    try {
      obs_enum_sources([](void *data, obs_source_t *source) {
        static_cast<Impl *>(data)->Register(source);
        return true;
      },
                       this);
      worker = std::thread([this] { Run(); });
    } catch (...) {
      Stop();
      throw;
    }
  }
  ~Impl() { Stop(); }
  static void Created(void *data, calldata_t *call) noexcept {
    try {
      static_cast<Impl *>(data)->Register(static_cast<obs_source_t *>(calldata_ptr(call, "source")));
    } catch (...) {
    }
  }
  static void Removed(void *data, calldata_t *call) noexcept {
    auto *owner = static_cast<Impl *>(data);
    auto *source = static_cast<obs_source_t *>(calldata_ptr(call, "source"));
    Weak weak(obs_source_get_weak_source(source), obs_weak_source_release);
    std::lock_guard<std::mutex> lock(owner->mutex);
    const auto found = owner->sources.find(weak.get());
    if (found != owner->sources.end()) {
      obs_weak_source_release(found->first);
      owner->sources.erase(found);
    }
  }
  void Register(obs_source_t *source) {
    if (!source || obs_source_get_type(source) != OBS_SOURCE_TYPE_INPUT ||
        !(obs_source_get_output_flags(source) & OBS_SOURCE_VIDEO))
      return;
    Weak weak(obs_source_get_weak_source(source), obs_weak_source_release);
    // Getter callbacks belong to plugins and must not run under the tracking mutex.
    const Entry initial{obs_source_get_width(source), obs_source_get_height(source), 0};
    std::lock_guard<std::mutex> lock(mutex);
    if (stopped || sources.count(weak.get()) || obs_source_removed(source))
      return;
    // OSN initializes dimensions on add, but flags to zero: the first query reports the input.
    sources.emplace(weak.get(), initial);
    weak.release();
  }
  void Subscribe(const std::string &value) {
    std::lock_guard<std::mutex> lock(mutex);
    generation = value;
    wake.notify_all();
  }
  void Unsubscribe() {
    std::lock_guard<std::mutex> lock(mutex);
    generation.clear();
  }
  void Run() {
    std::unique_lock<std::mutex> lock(mutex);
    while (!stopped) {
      wake.wait_for(lock, std::chrono::milliseconds(50), [this] { return stopped; });
      if (stopped)
        break;
      if (generation.empty())
        continue;
      const auto currentGeneration = generation;
      std::vector<Weak> snapshot;
      for (const auto &item : sources) {
        obs_weak_source_addref(item.first);
        snapshot.emplace_back(item.first, obs_weak_source_release);
      }
      lock.unlock();
      Json batch = Json::array();
      for (const auto &weak : snapshot) {
        Source source(obs_weak_source_get_source(weak.get()), obs_source_release);
        if (!source || obs_source_removed(source.get())) {
          std::lock_guard<std::mutex> guard(mutex);
          const auto found = sources.find(weak.get());
          if (found != sources.end()) {
            obs_weak_source_release(found->first);
            sources.erase(found);
          }
          continue;
        }
        const Entry next{obs_source_get_width(source.get()), obs_source_get_height(source.get()),
                         obs_source_get_output_flags(source.get())};
        const std::string name = obs_source_get_name(source.get());
        std::lock_guard<std::mutex> guard(mutex);
        const auto found = sources.find(weak.get());
        if (found == sources.end() || generation != currentGeneration)
          continue;
        auto &previous = found->second;
        if (previous.width != next.width || previous.height != next.height || previous.flags != next.flags) {
          previous = next;
          batch.push_back({{"name", name}, {"width", next.width}, {"height", next.height}, {"flags", next.flags}});
        }
      }
      lock.lock();
      if (!stopped && generation == currentGeneration && !batch.empty()) {
        try {
          if (!publish({{"version", 1}, {"session", session}, {"event", "source"}, {"value", {{"generation", currentGeneration}, {"sources", batch}}}})) {
            generation.clear();
          }
        } catch (...) {
          generation.clear();
        }
      }
    }
  }
  void Stop() {
    if (signals) {
      signal_handler_disconnect(signals, "source_create", Created, this);
      signal_handler_disconnect(signals, "source_remove", Removed, this);
      signals = nullptr;
    }
    {
      std::lock_guard<std::mutex> lock(mutex);
      stopped = true;
      generation.clear();
    }
    wake.notify_all();
    if (worker.joinable())
      worker.join();
    for (const auto &item : sources)
      obs_weak_source_release(item.first);
    sources.clear();
  }
};

SourceEvents::SourceEvents(std::string session, Publisher publish)
    : impl_(std::make_unique<Impl>(std::move(session), std::move(publish))) {}
SourceEvents::~SourceEvents() = default;
void SourceEvents::Register(obs_source_t *source) { impl_->Register(source); }
void SourceEvents::Subscribe(const std::string &generation) { impl_->Subscribe(generation); }
void SourceEvents::Unsubscribe() { impl_->Unsubscribe(); }
void SourceEvents::Stop() { impl_->Stop(); }

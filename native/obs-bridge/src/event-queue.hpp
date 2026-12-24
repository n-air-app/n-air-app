#pragma once

#include <windows.h>
#include <nlohmann/json.hpp>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <thread>

class EventQueue {
public:
  using Json = nlohmann::json;
  using Publisher = std::function<bool(const Json &, const std::atomic<bool> &)>;
  enum class Failure { None,
                       Overflow,
                       Publisher };
  using FailureHandler = std::function<void(Failure)>;
  Failure GetFailure() const { return failure_.load(std::memory_order_acquire); }
  explicit EventQueue(Publisher publish, FailureHandler onFailure = {})
      : publish_(std::move(publish)), onFailure_(std::move(onFailure)), worker_([this] { Run(); }) {}
  explicit EventQueue(std::function<bool(const Json &)> publish, FailureHandler onFailure = {})
      : EventQueue(Publisher([publish = std::move(publish)](const Json &event, const std::atomic<bool> &) {
                     return publish(event);
                   }),
                   std::move(onFailure)) {}
  ~EventQueue() { Stop(); }
  EventQueue(const EventQueue &) = delete;
  EventQueue &operator=(const EventQueue &) = delete;

  bool Enqueue(const Json &event) {
    bool failed = false;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (stopped_)
        return false;
      if (events_.size() >= 4096) {
        failed = Fail(Failure::Overflow);
      } else {
        events_.push_back(event);
        wake_.notify_one();
        return true;
      }
    }
    if (failed)
      NotifyFailure(Failure::Overflow);
    return false;
  }

  void Stop() {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopped_ = true;
      cancelled_.store(true, std::memory_order_release);
      events_.clear();
    }
    wake_.notify_all();
    if (!worker_.joinable())
      return;
    // A disconnected or undrained client must not block OBS shutdown.
    while (!exited_.load(std::memory_order_acquire)) {
      CancelSynchronousIo(worker_.native_handle());
      std::unique_lock<std::mutex> lock(mutex_);
      wake_.wait_for(lock, std::chrono::milliseconds(10), [this] {
        return exited_.load(std::memory_order_acquire);
      });
    }
    worker_.join();
  }

private:
  bool Fail(Failure failure) {
    auto expected = Failure::None;
    const bool first = failure_.compare_exchange_strong(expected, failure, std::memory_order_acq_rel);
    stopped_ = true;
    cancelled_.store(true, std::memory_order_release);
    events_.clear();
    wake_.notify_all();
    return first;
  }
  void NotifyFailure(Failure failure) noexcept {
    // Runs outside mutex_ on the detecting thread; handlers must not destroy/join this queue.
    try {
      if (onFailure_)
        onFailure_(failure);
    } catch (...) {
    }
  }
  void Run() {
    for (;;) {
      Json event;
      {
        std::unique_lock<std::mutex> lock(mutex_);
        wake_.wait(lock, [this] { return stopped_ || !events_.empty(); });
        if (stopped_)
          break;
        event = std::move(events_.front());
        events_.pop_front();
      }
      bool published = false;
      try {
        published = publish_(event, cancelled_);
      } catch (...) {
      }
      if (!published) {
        bool failed = false;
        {
          std::lock_guard<std::mutex> lock(mutex_);
          if (!stopped_)
            failed = Fail(Failure::Publisher);
        }
        if (failed)
          NotifyFailure(Failure::Publisher);
        break;
      }
    }
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopped_ = true;
      events_.clear();
    }
    exited_.store(true, std::memory_order_release);
    wake_.notify_all();
  }
  Publisher publish_;
  FailureHandler onFailure_;
  std::atomic<Failure> failure_{Failure::None};
  std::atomic<bool> cancelled_{false};
  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<Json> events_;
  bool stopped_ = false;
  std::atomic<bool> exited_{false};
  std::thread worker_;
};

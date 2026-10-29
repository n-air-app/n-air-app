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
  using Publisher = std::function<bool(const Json&, const std::atomic<bool>&)>;
  enum class Failure { None, Overflow, Publisher };
  Failure GetFailure() const { return failure_.load(std::memory_order_acquire); }
  explicit EventQueue(Publisher publish)
      : publish_(std::move(publish)), worker_([this] { Run(); }) {}
  explicit EventQueue(std::function<bool(const Json&)> publish)
      : EventQueue(Publisher([publish = std::move(publish)](const Json& event, const std::atomic<bool>&) {
          return publish(event);
        })) {}
  ~EventQueue() { Stop(); }
  EventQueue(const EventQueue&) = delete;
  EventQueue& operator=(const EventQueue&) = delete;

  bool Enqueue(const Json& event) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (stopped_) return false;
    if (events_.size() >= 4096) {
      Fail(Failure::Overflow);
      return false;
    }
    events_.push_back(event);
    wake_.notify_one();
    return true;
  }

  void Stop() {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopped_ = true;
      cancelled_.store(true, std::memory_order_release);
      events_.clear();
    }
    wake_.notify_all();
    if (!worker_.joinable()) return;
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
  void Fail(Failure failure) {
    auto expected = Failure::None;
    failure_.compare_exchange_strong(expected, failure, std::memory_order_acq_rel);
    stopped_ = true;
    cancelled_.store(true, std::memory_order_release);
    events_.clear();
    wake_.notify_all();
  }
  void Run() {
    for (;;) {
      Json event;
      {
        std::unique_lock<std::mutex> lock(mutex_);
        wake_.wait(lock, [this] { return stopped_ || !events_.empty(); });
        if (stopped_) break;
        event = std::move(events_.front());
        events_.pop_front();
      }
      bool published = false;
      try {
        published = publish_(event, cancelled_);
      } catch (...) {}
      if (!published) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!stopped_) Fail(Failure::Publisher);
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
  std::atomic<Failure> failure_{Failure::None};
  std::atomic<bool> cancelled_{false};
  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<Json> events_;
  bool stopped_ = false;
  std::atomic<bool> exited_{false};
  std::thread worker_;
};

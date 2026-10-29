#include "event-queue.hpp"
#include <stdexcept>
#include <vector>

static void Require(bool condition) {
  if (!condition) throw std::runtime_error("Event queue assertion failed");
}

int main() {
  std::mutex mutex;
  std::condition_variable wake;
  std::vector<int> received;
  EventQueue ordered([&](const EventQueue::Json& event) {
    std::lock_guard<std::mutex> lock(mutex);
    received.push_back(event.get<int>());
    wake.notify_all();
    return true;
  });
  for (int i = 0; i < 1000; ++i) Require(ordered.Enqueue(i));
  {
    std::unique_lock<std::mutex> lock(mutex);
    Require(wake.wait_for(lock, std::chrono::seconds(5), [&] { return received.size() == 1000; }));
    for (int i = 0; i < 1000; ++i) Require(received[i] == i);
  }
  ordered.Stop();
  ordered.Stop();
  Require(!ordered.Enqueue(1001));
  Require(ordered.GetFailure() == EventQueue::Failure::None);

  HANDLE reader = nullptr, writer = nullptr;
  Require(CreatePipe(&reader, &writer, nullptr, 4096));
  std::atomic<bool> entered{false};
  EventQueue blocked([&](const EventQueue::Json&) {
    entered.store(true, std::memory_order_release);
    std::vector<char> payload(1024 * 1024, 'x');
    DWORD count = 0;
    return WriteFile(writer, payload.data(), static_cast<DWORD>(payload.size()), &count, nullptr) != FALSE;
  });
  Require(blocked.Enqueue(0));
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
  while (!entered.load(std::memory_order_acquire)) {
    Require(std::chrono::steady_clock::now() < deadline);
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  size_t accepted = 0;
  while (blocked.Enqueue(1)) {
    ++accepted;
    Require(accepted <= 4096);
  }
  Require(accepted == 4096);
  Require(blocked.GetFailure() == EventQueue::Failure::Overflow);
  Require(!blocked.Enqueue(2));
  const auto before = std::chrono::steady_clock::now();
  blocked.Stop();
  Require(std::chrono::steady_clock::now() - before < std::chrono::seconds(2));
  Require(!blocked.Enqueue(2));
  CloseHandle(writer);
  CloseHandle(reader);

  std::timed_mutex outputMutex;
  std::unique_lock<std::timed_mutex> held(outputMutex);
  std::atomic<bool> waiting{false};
  EventQueue lockBlocked([&](const EventQueue::Json&, const std::atomic<bool>& cancelled) {
    waiting.store(true, std::memory_order_release);
    std::unique_lock<std::timed_mutex> lock(outputMutex, std::defer_lock);
    while (!lock.try_lock_for(std::chrono::milliseconds(10))) {
      if (cancelled.load(std::memory_order_acquire)) return false;
    }
    return true;
  });
  Require(lockBlocked.Enqueue(1));
  const auto lockDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
  while (!waiting.load(std::memory_order_acquire)) {
    Require(std::chrono::steady_clock::now() < lockDeadline);
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  const auto lockStop = std::chrono::steady_clock::now();
  lockBlocked.Stop();
  Require(std::chrono::steady_clock::now() - lockStop < std::chrono::seconds(2));
  held.unlock();

  for (bool throws : {false, true}) {
    EventQueue failed([throws](const EventQueue::Json&) -> bool {
      if (throws) throw std::runtime_error("publisher failed");
      return false;
    });
    Require(failed.Enqueue(1));
    const auto failureDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (failed.Enqueue(2)) {
      Require(std::chrono::steady_clock::now() < failureDeadline);
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    Require(failed.GetFailure() == EventQueue::Failure::Publisher);
    failed.Stop();
    Require(failed.GetFailure() == EventQueue::Failure::Publisher);
    Require(!failed.Enqueue(3));
  }
  return 0;
}

#include "event-queue.hpp"
#include "backend-event-failure.hpp"
#include <array>
#include <cstring>
#include <stdexcept>
#include <vector>

static void Require(bool condition) {
  if (!condition)
    throw std::runtime_error("Event queue assertion failed");
}

static bool ReadBytes(HANDLE pipe, void *buffer, DWORD size) {
  auto *bytes = static_cast<char *>(buffer);
  while (size) {
    DWORD count = 0;
    if (!ReadFile(pipe, bytes, size, &count, nullptr) || !count)
      return false;
    bytes += count;
    size -= count;
  }
  return true;
}

static int FailureFixture(const char *mode) {
  const auto input = GetStdHandle(STD_INPUT_HANDLE);
  const auto output = GetStdHandle(STD_OUTPUT_HANDLE);
  std::thread fault;
  for (;;) {
    std::array<uint32_t, 2> header{};
    if (!ReadBytes(input, header.data(), sizeof(header)))
      break;
    Require(header[0] != 0 && header[1] < 1024);
    std::string body(header[1], '\0');
    Require(ReadBytes(input, body.data(), header[1]));
    const std::string reply = body == "operation-error" ? "operation_error" : "ready";
    header[1] = static_cast<uint32_t>(reply.size());
    DWORD count = 0;
    Require(WriteFile(output, header.data(), sizeof(header), &count, nullptr) && count == sizeof(header));
    Require(WriteFile(output, reply.data(), header[1], &count, nullptr) && count == header[1]);
    if (body == "operation-error")
      continue;
    Require(!fault.joinable());
    fault = std::thread([mode] {
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
      if (std::strcmp(mode, "idle-overflow") == 0) {
        std::timed_mutex outputMutex;
        std::unique_lock<std::timed_mutex> held(outputMutex);
        std::atomic<bool> entered{false};
        EventQueue queue([&](const EventQueue::Json &, const std::atomic<bool> &cancelled) {
          entered.store(true, std::memory_order_release);
          std::unique_lock<std::timed_mutex> lock(outputMutex, std::defer_lock);
          while (!lock.try_lock_for(std::chrono::milliseconds(10))) {
            if (cancelled.load(std::memory_order_acquire))
              return false;
          }
          return true;
        },
                         bridge_backend::TerminateEventFailure);
        Require(queue.Enqueue(0));
        while (!entered.load(std::memory_order_acquire))
          std::this_thread::sleep_for(std::chrono::milliseconds(1));
        for (int i = 0; i <= 4096; ++i)
          queue.Enqueue(i);
      } else {
        EventQueue queue([mode](const EventQueue::Json &) -> bool {
          if (std::strcmp(mode, "idle-publisher-throw") == 0)
            throw std::runtime_error("publisher fixture fault");
          return false;
        },
                         bridge_backend::TerminateEventFailure);
        Require(queue.Enqueue(0));
        // Do not request, stop, or tear down libobs to trigger the failure handler.
        for (;;)
          std::this_thread::sleep_for(std::chrono::seconds(1));
      }
    });
  }
  if (fault.joinable())
    fault.join();
  return 99;
}

int main(int argc, char **argv) {
  if (argc == 2)
    return FailureFixture(argv[1]);
  std::mutex mutex;
  std::condition_variable wake;
  std::vector<int> received;
  EventQueue ordered([&](const EventQueue::Json &event) {
    std::lock_guard<std::mutex> lock(mutex);
    received.push_back(event.get<int>());
    wake.notify_all();
    return true;
  });
  for (int i = 0; i < 1000; ++i)
    Require(ordered.Enqueue(i));
  {
    std::unique_lock<std::mutex> lock(mutex);
    Require(wake.wait_for(lock, std::chrono::seconds(5), [&] { return received.size() == 1000; }));
    for (int i = 0; i < 1000; ++i)
      Require(received[i] == i);
  }
  ordered.Stop();
  ordered.Stop();
  Require(!ordered.Enqueue(1001));
  Require(ordered.GetFailure() == EventQueue::Failure::None);

  HANDLE reader = nullptr, writer = nullptr;
  Require(CreatePipe(&reader, &writer, nullptr, 4096));
  std::atomic<bool> entered{false};
  std::atomic<unsigned> overflowNotifications{0};
  EventQueue *blockedQueue = nullptr;
  EventQueue blocked([&](const EventQueue::Json &) {
    entered.store(true, std::memory_order_release);
    std::vector<char> payload(1024 * 1024, 'x');
    DWORD count = 0;
    return WriteFile(writer, payload.data(), static_cast<DWORD>(payload.size()), &count, nullptr) != FALSE; }, [&](EventQueue::Failure failure) {
    Require(failure == EventQueue::Failure::Overflow);
    Require(blockedQueue->GetFailure() == failure);
    Require(!blockedQueue->Enqueue(99));
    overflowNotifications.fetch_add(1, std::memory_order_release); });
  blockedQueue = &blocked;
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
  Require(overflowNotifications.load(std::memory_order_acquire) == 1);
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
  std::atomic<unsigned> stopNotifications{0};
  EventQueue lockBlocked([&](const EventQueue::Json &, const std::atomic<bool> &cancelled) {
    waiting.store(true, std::memory_order_release);
    std::unique_lock<std::timed_mutex> lock(outputMutex, std::defer_lock);
    while (!lock.try_lock_for(std::chrono::milliseconds(10))) {
      if (cancelled.load(std::memory_order_acquire)) return false;
    }
    return true; }, [&](EventQueue::Failure) { stopNotifications.fetch_add(1, std::memory_order_relaxed); });
  Require(lockBlocked.Enqueue(1));
  const auto lockDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
  while (!waiting.load(std::memory_order_acquire)) {
    Require(std::chrono::steady_clock::now() < lockDeadline);
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  const auto lockStop = std::chrono::steady_clock::now();
  lockBlocked.Stop();
  Require(std::chrono::steady_clock::now() - lockStop < std::chrono::seconds(2));
  Require(lockBlocked.GetFailure() == EventQueue::Failure::None);
  Require(stopNotifications.load(std::memory_order_relaxed) == 0);
  held.unlock();

  for (bool throws : {false, true}) {
    std::atomic<unsigned> notifications{0};
    EventQueue *failedQueue = nullptr;
    EventQueue failed([throws](const EventQueue::Json &) -> bool {
      if (throws) throw std::runtime_error("publisher failed");
      return false; }, [&](EventQueue::Failure failure) {
      Require(failure == EventQueue::Failure::Publisher);
      Require(failedQueue->GetFailure() == failure);
      Require(!failedQueue->Enqueue(99));
      notifications.fetch_add(1, std::memory_order_release); });
    failedQueue = &failed;
    Require(failed.Enqueue(1));
    const auto failureDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (!notifications.load(std::memory_order_acquire)) {
      Require(std::chrono::steady_clock::now() < failureDeadline);
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    Require(failed.GetFailure() == EventQueue::Failure::Publisher);
    failed.Stop();
    Require(notifications.load(std::memory_order_acquire) == 1);
    Require(failed.GetFailure() == EventQueue::Failure::Publisher);
    Require(!failed.Enqueue(3));
  }
  return 0;
}

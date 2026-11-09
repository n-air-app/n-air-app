#include "backend-protocol.hpp"

#include <windows.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <mutex>
#include <string>

namespace bridge_protocol
{
  using Json = nlohmann::json;
  constexpr uint32_t MaxPayload = 16 * 1024 * 1024;
  bool Read(HANDLE pipe, void *buffer, uint32_t size, const std::function<void()> &pump)
  {
    auto bytes = static_cast<char *>(buffer);
    while (size)
    {
      DWORD available = size;
      if (pump)
      {
        pump();
        if (!PeekNamedPipe(pipe, nullptr, 0, nullptr, &available, nullptr))
          return false;
        if (!available)
        {
          // Anonymous pipes cannot signal read readiness. Bound idle polling
          // without spinning, and wake immediately for window messages.
          MsgWaitForMultipleObjectsEx(0, nullptr, 10, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
          continue;
        }
      }
      DWORD count = 0;
      if (!ReadFile(pipe, bytes, (std::min)(static_cast<DWORD>(size), available), &count, nullptr) || !count)
        return false;
      bytes += count;
      size -= count;
    }
    return true;
  }
  bool Write(HANDLE pipe, const void *buffer, uint32_t size)
  {
    auto bytes = static_cast<const char *>(buffer);
    while (size)
    {
      DWORD count = 0;
      if (!WriteFile(pipe, bytes, size, &count, nullptr) || !count)
        return false;
      bytes += count;
      size -= count;
    }
    return true;
  }
  namespace
  {
    std::timed_mutex outputMutex;
  }
  bool WriteFrame(uint32_t sequence, const Json &value, const std::atomic<bool> *cancelled)
  {
    const auto body = value.dump();
    if (body.size() > MaxPayload)
      return false;
    const std::array<uint32_t, 2> header{sequence, static_cast<uint32_t>(body.size())};
    std::unique_lock<std::timed_mutex> lock(outputMutex, std::defer_lock);
    if (cancelled)
    {
      while (!lock.try_lock_for(std::chrono::milliseconds(10)))
      {
        if (cancelled->load(std::memory_order_acquire))
          return false;
      }
      if (cancelled->load(std::memory_order_acquire))
        return false;
    }
    else
    {
      lock.lock();
    }
    const auto output = GetStdHandle(STD_OUTPUT_HANDLE);
    return Write(output, header.data(), sizeof(header)) && Write(output, body.data(), header[1]);
  }
  int Run(const std::function<Json(const Json &)> &request, const std::function<void()> &pump)
  {
    const auto input = GetStdHandle(STD_INPUT_HANDLE);
    if (pump && GetFileType(input) != FILE_TYPE_PIPE)
      return 1;
    for (;;)
    {
      std::array<uint32_t, 2> header;
      if (!Read(input, header.data(), sizeof(header), pump))
        return 0;
      if (!header[0] || header[1] > MaxPayload)
        return 1;
      std::string body(header[1], '\0');
      if (!Read(input, body.data(), header[1], pump))
        return 1;
      if (!WriteFrame(header[0], request(Json::parse(body))))
        return 1;
    }
  }
}

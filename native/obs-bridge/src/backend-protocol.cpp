#include "backend-protocol.hpp"

#include <windows.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <cstring>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>

namespace bridge_protocol
{
  using Json = nlohmann::json;
  constexpr uint32_t MaxPayload = 16 * 1024 * 1024;
  namespace
  {
    // One bounded slot: the reader never dispatches RPC or plugin operations.
    // Win32 events transfer ownership of the slot between the two threads.
    class InputReader
    {
      HANDLE pipe;
      HANDLE ready = nullptr, consumed = nullptr, stop = nullptr;
      std::array<char, 64 * 1024> data{};
      DWORD count = 0, offset = 0;
      std::thread worker;

    public:
      explicit InputReader(HANDLE input) : pipe(input)
      {
        ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        consumed = CreateEventW(nullptr, FALSE, TRUE, nullptr);
        stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        try
        {
          if (!ready || !consumed || !stop)
            throw std::runtime_error("Cannot create protocol input events");
          worker = std::thread([this]
                               {
            const HANDLE waits[]{stop, consumed};
            while (WaitForMultipleObjects(2, waits, FALSE, INFINITE) == WAIT_OBJECT_0 + 1)
            {
              DWORD received = 0;
              const bool ok = ReadFile(pipe, data.data(), static_cast<DWORD>(data.size()), &received, nullptr) != FALSE;
              count = ok ? received : 0;
              SetEvent(ready);
              if (!count)
                return;
            } });
        }
        catch (...)
        {
          for (auto event : {ready, consumed, stop})
            if (event)
              CloseHandle(event);
          throw;
        }
      }
      ~InputReader()
      {
        SetEvent(stop);
        // Repeat cancellation to cover the race between the stop check and
        // entering ReadFile. Never close the caller-owned input handle.
        while (WaitForSingleObject(worker.native_handle(), 0) == WAIT_TIMEOUT)
        {
          CancelSynchronousIo(worker.native_handle());
          WaitForSingleObject(worker.native_handle(), 10);
        }
        worker.join();
        for (auto event : {ready, consumed, stop})
          CloseHandle(event);
      }
      bool Read(void *buffer, uint32_t size, const std::function<void()> &pump)
      {
        auto bytes = static_cast<char *>(buffer);
        while (size)
        {
          if (pump)
            pump();
          // The timeout services Qt timers while idle; pipe data signals ready
          // immediately, including while only part of a frame has arrived.
          const auto status = pump
                                  ? MsgWaitForMultipleObjectsEx(1, &ready, 10, QS_ALLINPUT, MWMO_INPUTAVAILABLE)
                                  : WaitForSingleObject(ready, INFINITE);
          if (status == WAIT_FAILED)
            return false;
          if (status != WAIT_OBJECT_0)
            continue;
          if (!count)
            return false;
          const auto copied = (std::min)(static_cast<DWORD>(size), count - offset);
          std::memcpy(bytes, data.data() + offset, copied);
          bytes += copied;
          size -= copied;
          offset += copied;
          if (offset == count)
          {
            offset = 0;
            ResetEvent(ready);
            SetEvent(consumed);
          }
        }
        return true;
      }
    };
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
    InputReader reader(input);
    for (;;)
    {
      std::array<uint32_t, 2> header;
      if (!reader.Read(header.data(), sizeof(header), pump))
        return 0;
      if (!header[0] || header[1] > MaxPayload)
        return 1;
      std::string body(header[1], '\0');
      if (!reader.Read(body.data(), header[1], pump))
        return 1;
      if (!WriteFrame(header[0], request(Json::parse(body))))
        return 1;
    }
  }
}

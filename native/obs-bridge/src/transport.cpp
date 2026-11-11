#include <node_api.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <windows.h>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <stdexcept>
#include <thread>
#include <vector>

namespace
{
  constexpr uint32_t MaxPayload = 16 * 1024 * 1024;
  constexpr size_t MaxEvents = 128;
  struct Event
  {
    bool disconnected;
    std::string body;
    std::string meterSession;
  };
  struct Events
  {
    std::mutex mutex;
    std::deque<Event> queue;
    size_t bytes = 0;
    bool scheduled = false;
    bool suppressed = false;
  };
  void Deliver(napi_env env, napi_value callback, void *context, void *)
  {
    auto events = *static_cast<std::shared_ptr<Events> *>(context);
    std::deque<Event> queue;
    {
      std::lock_guard<std::mutex> lock(events->mutex);
      queue.swap(events->queue);
      events->bytes = 0;
      events->scheduled = false;
    }
    if (!env || !callback)
      return;
    for (const auto &event : queue)
    {
      {
        std::lock_guard<std::mutex> lock(events->mutex);
        if (events->suppressed)
          break;
      }
      napi_value argument, receiver, result;
      napi_status status = event.disconnected ? napi_get_null(env, &argument)
                                              : napi_create_string_utf8(env, event.body.data(), event.body.size(), &argument);
      if (status != napi_ok || napi_get_undefined(env, &receiver) != napi_ok)
        return;
      if (napi_call_function(env, receiver, callback, 1, &argument, &result) != napi_ok)
        return;
    }
  }
  void FinalizeEvents(napi_env, void *data, void *) { delete static_cast<std::shared_ptr<Events> *>(data); }
  void CloseHandleSafe(HANDLE &handle)
  {
    if (handle && handle != INVALID_HANDLE_VALUE)
      CloseHandle(handle);
    handle = nullptr;
  }
  std::wstring Wide(const std::string &value)
  {
    int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), nullptr, 0);
    if (!size)
      throw std::runtime_error("Invalid UTF-8 argument");
    std::wstring result(size, L'\0');
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), result.data(), size);
    return result;
  }
  std::wstring Quote(const std::wstring &value)
  {
    std::wstring result = L"\"";
    size_t slashes = 0;
    for (wchar_t c : value)
    {
      if (c == L'\\')
      {
        ++slashes;
        continue;
      }
      result.append(c == L'"' ? slashes * 2 + 1 : slashes, L'\\');
      slashes = 0;
      result += c;
    }
    result.append(slashes * 2, L'\\');
    return result + L'"';
  }
  struct Connection
  {
    HANDLE input = nullptr, output = nullptr, process = nullptr, job = nullptr;
    std::thread reader, writer;
    std::mutex mutex;
    std::condition_variable changed;
    bool stopped = false, active = false, outgoing = false, replied = false;
    uint32_t sequence = 0;
    std::string request, reply;
    std::string failure;
    napi_threadsafe_function callback = nullptr;
    std::shared_ptr<Events> events;

    bool Enqueue(Event event)
    {
      if (!event.disconnected)
      {
        const auto json = nlohmann::json::parse(event.body, nullptr, false);
        if (json.is_object() && json.contains("version") && json["version"] == 1 &&
            json.contains("event") && json["event"] == "volmeter" &&
            json.contains("session") && json["session"].is_string() &&
            json.contains("value") && json["value"].is_array())
          event.meterSession = json["session"].get<std::string>();
      }
      std::lock_guard<std::mutex> lock(events->mutex);
      if (events->suppressed)
        return true;
      // Meters are snapshots; retain the newest at its arrival position, not stale history.
      if (!event.meterSession.empty())
      {
        const auto previous = std::find_if(events->queue.begin(), events->queue.end(), [&](const Event &queued)
                                           { return queued.meterSession == event.meterSession; });
        if (previous != events->queue.end())
        {
          events->bytes -= previous->body.size();
          events->queue.erase(previous);
        }
      }
      if (event.disconnected)
      {
        events->queue.clear();
        events->bytes = 0;
      }
      else if (events->queue.size() >= MaxEvents || events->bytes + event.body.size() > MaxPayload)
      {
        std::fprintf(stderr, "[OBS bridge] Event delivery overflow: %zu events, %zu bytes\n",
                     events->queue.size(), events->bytes);
        return false;
      }
      events->bytes += event.body.size();
      events->queue.push_back(std::move(event));
      if (!events->scheduled)
      {
        events->scheduled = true;
        if (napi_call_threadsafe_function(callback, nullptr, napi_tsfn_nonblocking) != napi_ok)
          return false;
      }
      return true;
    }
    void Fail(const char *reason = "transport_failure", DWORD ioError = ERROR_SUCCESS)
    {
      {
        std::lock_guard<std::mutex> lock(mutex);
        if (stopped)
          return;
        // Capture the original process state before job termination can replace
        // its exit code. Never log request payloads or source settings here.
        const DWORD wait = process ? WaitForSingleObject(process, 0) : WAIT_FAILED;
        const DWORD waitError = wait == WAIT_FAILED ? GetLastError() : ERROR_SUCCESS;
        DWORD exitCode = 0;
        const bool exitKnown = wait == WAIT_OBJECT_0 && GetExitCodeProcess(process, &exitCode);
        failure = std::string("reason=") + reason + " io_error=" + std::to_string(ioError) +
          " sequence=" + std::to_string(sequence) + " wait=" + std::to_string(wait) +
          " exit_known=" + std::to_string(exitKnown) + " exit_code=" + std::to_string(exitCode);
        std::fprintf(stderr,
                     "[OBS bridge] Disconnect reason=%s io_error=%lu sequence=%u pid=%lu wait=%lu wait_error=%lu exit_known=%d exit_code=%lu\n",
                     reason, static_cast<unsigned long>(ioError), sequence,
                     static_cast<unsigned long>(process ? GetProcessId(process) : 0),
                     static_cast<unsigned long>(wait), static_cast<unsigned long>(waitError), exitKnown,
                     static_cast<unsigned long>(exitCode));
        stopped = true;
        if (job)
          TerminateJobObject(job, 1);
        Enqueue({true, {}});
      }
      changed.notify_all();
    }
    bool Read(void *buffer, uint32_t size)
    {
      auto *bytes = static_cast<char *>(buffer);
      while (size)
      {
        DWORD received = 0;
        if (!ReadFile(output, bytes, size, &received, nullptr))
        {
          const DWORD error = GetLastError();
          Fail("pipe_read", error);
          return false;
        }
        if (!received)
        {
          Fail("pipe_eof");
          return false;
        }
        bytes += received;
        size -= received;
      }
      return true;
    }
    bool Write(const void *buffer, uint32_t size)
    {
      auto *bytes = static_cast<const char *>(buffer);
      while (size)
      {
        DWORD sent = 0;
        if (!WriteFile(input, bytes, size, &sent, nullptr))
        {
          const DWORD error = GetLastError();
          Fail("pipe_write", error);
          return false;
        }
        if (!sent)
        {
          Fail("pipe_write_zero");
          return false;
        }
        bytes += sent;
        size -= sent;
      }
      return true;
    }
    void ReadLoop()
    {
      const char *reason = "reader_exception";
      try
      {
        for (;;)
        {
          std::array<uint32_t, 2> header;
          if (!Read(header.data(), sizeof(header)))
            return;
          if (header[1] > MaxPayload)
          {
            reason = "oversized_frame";
            break;
          }
          std::string body(header[1], '\0');
          if (!Read(body.data(), header[1]))
            break;
          if (!header[0])
          {
            if (!Enqueue({false, std::move(body)}))
            {
              reason = "event_delivery";
              break;
            }
            continue;
          }
          {
            std::lock_guard<std::mutex> lock(mutex);
            if (stopped)
              return;
            if (!active || replied || header[0] != sequence)
            {
              reason = "reply_sequence";
              break;
            }
            reply = std::move(body);
            replied = true;
          }
          changed.notify_all();
        }
      }
      catch (...)
      {
      }
      Fail(reason);
    }
    void WriteLoop()
    {
      try
      {
        for (;;)
        {
          std::string body;
          uint32_t id;
          {
            std::unique_lock<std::mutex> lock(mutex);
            changed.wait(lock, [&]
                         { return stopped || outgoing; });
            if (stopped)
              return;
            body = std::move(request);
            id = sequence;
            outgoing = false;
          }
          std::array<uint32_t, 2> header{id, static_cast<uint32_t>(body.size())};
          if (!Write(header.data(), sizeof(header)) || !Write(body.data(), header[1]))
            break;
        }
      }
      catch (...)
      {
      }
      Fail("writer_exception");
    }
    void Close(bool explicitClose = true, bool abort = false)
    {
      if (events && explicitClose)
      {
        std::lock_guard<std::mutex> lock(events->mutex);
        events->suppressed = true;
        events->queue.clear();
        events->bytes = 0;
      }
      {
        std::lock_guard<std::mutex> lock(mutex);
        stopped = true;
        if (job)
          TerminateJobObject(job, 1);
      }
      changed.notify_all();
      if (reader.joinable())
      {
        CancelSynchronousIo(reader.native_handle());
        reader.join();
      }
      if (writer.joinable())
      {
        CancelSynchronousIo(writer.native_handle());
        writer.join();
      }
      CloseHandleSafe(input);
      CloseHandleSafe(output);
      CloseHandleSafe(process);
      CloseHandleSafe(job);
      if (callback)
      {
        napi_release_threadsafe_function(callback, abort ? napi_tsfn_abort : napi_tsfn_release);
        callback = nullptr;
      }
    }
    ~Connection() { Close(); }
    std::string Request(std::string body, uint32_t deadline)
    {
      std::unique_lock<std::mutex> lock(mutex);
      if (stopped)
        throw std::runtime_error("Connection is closed");
      if (active)
        throw std::runtime_error("Concurrent request is not allowed");
      const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(deadline);
      if (++sequence == 0)
        ++sequence;
      active = true;
      replied = false;
      outgoing = true;
      request = std::move(body);
      changed.notify_all();
      bool ready = changed.wait_until(lock, end, [&]
                                      { return stopped || replied; });
      if (!ready || stopped)
      {
        active = false;
        lock.unlock();
        Fail(ready ? "request_disconnected" : "request_timeout");
        Close(false);
        throw std::runtime_error(std::string(ready ? "Backend disconnected" : "Backend request timed out") +
          " (" + failure + ")");
      }
      active = false;
      return std::move(reply);
    }
    void Spawn(const std::string &executable, const std::vector<std::string> &args)
    {
      HANDLE childInput = nullptr, childOutput = nullptr, childError = nullptr;
      LPPROC_THREAD_ATTRIBUTE_LIST attributes = nullptr;
      PROCESS_INFORMATION info{};
      try
      {
        SECURITY_ATTRIBUTES security{sizeof(security), nullptr, TRUE};
        if (!CreatePipe(&childInput, &input, &security, 0) ||
            !CreatePipe(&output, &childOutput, &security, 0) ||
            !SetHandleInformation(input, HANDLE_FLAG_INHERIT, 0) ||
            !SetHandleInformation(output, HANDLE_FLAG_INHERIT, 0))
          throw std::runtime_error("Cannot create backend pipes");
        const DWORD logSize = GetEnvironmentVariableW(L"NAIR_OBS_BRIDGE_STDERR_PATH", nullptr, 0);
        std::wstring logPath;
        if (logSize)
        {
          logPath.resize(logSize);
          const DWORD length = GetEnvironmentVariableW(L"NAIR_OBS_BRIDGE_STDERR_PATH", logPath.data(), logSize);
          if (!length || length >= logSize)
            throw std::runtime_error("Cannot read backend stderr path");
          logPath.resize(length);
          if (logPath.size() < 3 || logPath[1] != L':' || logPath[2] != L'\\')
            throw std::runtime_error("Backend stderr path must be an absolute drive path");
        }
        childError = CreateFileW(logPath.empty() ? L"NUL" : logPath.c_str(), GENERIC_WRITE,
                                 FILE_SHARE_READ | FILE_SHARE_WRITE, &security, logPath.empty() ? OPEN_EXISTING : CREATE_NEW, 0, nullptr);
        if (childError == INVALID_HANDLE_VALUE)
          throw std::runtime_error("Cannot open backend stderr");
        job = CreateJobObjectW(nullptr, nullptr);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)))
          throw std::runtime_error("Cannot create backend job");
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
        attributes = static_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(HeapAlloc(GetProcessHeap(), 0, size));
        if (!attributes)
          throw std::runtime_error("Cannot allocate process attributes");
        if (!InitializeProcThreadAttributeList(attributes, 1, 0, &size))
        {
          HeapFree(GetProcessHeap(), 0, attributes);
          attributes = nullptr;
          throw std::runtime_error("Cannot initialize process attributes");
        }
        HANDLE inherited[]{childInput, childOutput, childError};
        if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited, sizeof(inherited), nullptr, nullptr))
          throw std::runtime_error("Cannot restrict inherited handles");
        STARTUPINFOEXW startup{};
        startup.StartupInfo.cb = sizeof(startup);
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = childInput;
        startup.StartupInfo.hStdOutput = childOutput;
        startup.StartupInfo.hStdError = childError;
        startup.lpAttributeList = attributes;
        std::wstring path = Wide(executable), command = Quote(path);
        for (const auto &arg : args)
          command += L" " + Quote(arg.empty() ? std::wstring{} : Wide(arg));
        if (!CreateProcessW(path.c_str(), command.data(), nullptr, nullptr, TRUE,
                            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, nullptr, &startup.StartupInfo, &info))
          throw std::runtime_error("Cannot launch backend");
        process = info.hProcess;
        if (!AssignProcessToJobObject(job, process) || ResumeThread(info.hThread) == static_cast<DWORD>(-1))
          throw std::runtime_error("Cannot start isolated backend");
        CloseHandleSafe(info.hThread);
        DeleteProcThreadAttributeList(attributes);
        HeapFree(GetProcessHeap(), 0, attributes);
        attributes = nullptr;
        CloseHandleSafe(childInput);
        CloseHandleSafe(childOutput);
        CloseHandleSafe(childError);
        reader = std::thread([this]
                             { ReadLoop(); });
        writer = std::thread([this]
                             { WriteLoop(); });
      }
      catch (...)
      {
        if (info.hProcess)
          TerminateProcess(info.hProcess, 1);
        CloseHandleSafe(info.hThread);
        if (attributes)
        {
          DeleteProcThreadAttributeList(attributes);
          HeapFree(GetProcessHeap(), 0, attributes);
        }
        CloseHandleSafe(childInput);
        CloseHandleSafe(childOutput);
        CloseHandleSafe(childError);
        Close();
        throw;
      }
    }
  };
  void Check(napi_status status)
  {
    if (status != napi_ok)
      throw std::runtime_error("Node-API operation failed");
  }
  std::string String(napi_env env, napi_value value, bool argument = false)
  {
    napi_valuetype type;
    Check(napi_typeof(env, value, &type));
    if (type != napi_string)
      throw std::runtime_error("Expected a string");
    size_t size;
    Check(napi_get_value_string_utf8(env, value, nullptr, 0, &size));
    if (size > MaxPayload)
      throw std::runtime_error("String exceeds 16 MiB");
    std::string result(size + 1, '\0');
    Check(napi_get_value_string_utf8(env, value, result.data(), result.size(), &size));
    result.resize(size);
    if (argument && result.find('\0') != std::string::npos)
      throw std::runtime_error("NUL is not allowed in process arguments");
    return result;
  }
  void Cleanup(void *data) { static_cast<Connection *>(data)->Close(true, true); }
  void Finalize(napi_env env, void *data, void *)
  {
    napi_remove_env_cleanup_hook(env, Cleanup, data);
    delete static_cast<Connection *>(data);
  }
  napi_value Request(napi_env env, napi_callback_info info)
  {
    try
    {
      napi_value args[2], self;
      size_t count = 2;
      Check(napi_get_cb_info(env, info, &count, args, &self, nullptr));
      if (count != 2)
        throw std::runtime_error("request requires body and deadline");
      Connection *connection;
      Check(napi_unwrap(env, self, reinterpret_cast<void **>(&connection)));
      std::string body = String(env, args[0]);
      napi_valuetype type;
      Check(napi_typeof(env, args[1], &type));
      if (type != napi_number)
        throw std::runtime_error("Deadline must be a number");
      double deadline;
      Check(napi_get_value_double(env, args[1], &deadline));
      if (!(deadline >= 1 && deadline <= 60000) || deadline != static_cast<uint32_t>(deadline))
        throw std::runtime_error("Deadline must be an integer between 1 and 60000");
      std::string reply = connection->Request(std::move(body), static_cast<uint32_t>(deadline));
      napi_value result;
      Check(napi_create_string_utf8(env, reply.data(), reply.size(), &result));
      return result;
    }
    catch (const std::exception &error)
    {
      napi_throw_error(env, nullptr, error.what());
      return nullptr;
    }
  }
  napi_value Close(napi_env env, napi_callback_info info)
  {
    try
    {
      napi_value self, result;
      size_t count = 0;
      Check(napi_get_cb_info(env, info, &count, nullptr, &self, nullptr));
      Connection *connection;
      Check(napi_unwrap(env, self, reinterpret_cast<void **>(&connection)));
      connection->Close();
      Check(napi_get_undefined(env, &result));
      return result;
    }
    catch (const std::exception &error)
    {
      napi_throw_error(env, nullptr, error.what());
      return nullptr;
    }
  }
  napi_value Create(napi_env env, napi_callback_info info)
  {
    try
    {
      napi_value args[3], result, name;
      size_t count = 3;
      Check(napi_get_cb_info(env, info, &count, args, nullptr, nullptr));
      if (count != 3)
        throw std::runtime_error("create requires executable, args and callback");
      std::string executable = String(env, args[0], true);
      if (executable.empty())
        throw std::runtime_error("Executable is empty");
      bool array;
      Check(napi_is_array(env, args[1], &array));
      if (!array)
        throw std::runtime_error("Process args must be an array");
      uint32_t length;
      Check(napi_get_array_length(env, args[1], &length));
      if (length > 32767)
        throw std::runtime_error("Too many process arguments");
      std::vector<std::string> arguments;
      for (uint32_t i = 0; i < length; ++i)
      {
        napi_value value;
        Check(napi_get_element(env, args[1], i, &value));
        arguments.push_back(String(env, value, true));
      }
      napi_valuetype type;
      Check(napi_typeof(env, args[2], &type));
      if (type != napi_function)
        throw std::runtime_error("Event callback must be a function");
      auto connection = std::make_unique<Connection>();
      connection->events = std::make_shared<Events>();
      auto events = std::make_unique<std::shared_ptr<Events>>(connection->events);
      Check(napi_create_string_utf8(env, "obs-bridge-events", NAPI_AUTO_LENGTH, &name));
      Check(napi_create_threadsafe_function(env, args[2], nullptr, name, 1, 1, events.get(), FinalizeEvents,
                                            events.get(), Deliver, &connection->callback));
      events.release();
      connection->Spawn(executable, arguments);
      Check(napi_create_object(env, &result));
      napi_property_descriptor properties[]{
          {"request", nullptr, Request, nullptr, nullptr, nullptr, napi_default, nullptr},
          {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr}};
      Check(napi_define_properties(env, result, 2, properties));
      Check(napi_add_env_cleanup_hook(env, Cleanup, connection.get()));
      napi_status status = napi_wrap(env, result, connection.get(), Finalize, nullptr, nullptr);
      if (status != napi_ok)
      {
        napi_remove_env_cleanup_hook(env, Cleanup, connection.get());
        Check(status);
      }
      connection.release();
      return result;
    }
    catch (const std::exception &error)
    {
      napi_throw_error(env, nullptr, error.what());
      return nullptr;
    }
  }
  napi_value Init(napi_env env, napi_value exports)
  {
    napi_property_descriptor property{"create", nullptr, Create, nullptr, nullptr, nullptr, napi_default, nullptr};
    if (napi_define_properties(env, exports, 1, &property) != napi_ok)
      return nullptr;
    return exports;
  }
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)

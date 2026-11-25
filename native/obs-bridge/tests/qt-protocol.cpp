#include "backend-protocol.hpp"
#include "qt-host.hpp"
#include "obs-ui-tasks.hpp"
#include <windows.h>
#include <QTimer>
#include <array>
#include <chrono>
#include <iostream>
#include <stdexcept>
#include <thread>

namespace
{
  struct TaskResult
  {
    std::thread::id owner = std::this_thread::get_id();
    bool onObsUiThread = false;
    unsigned calls = 0;

    static void Run(void *param)
    {
      auto &result = *static_cast<TaskResult *>(param);
      result.onObsUiThread = obs_in_task_thread(OBS_TASK_UI) && std::this_thread::get_id() == result.owner;
      ++result.calls;
    }
  };

  void CheckObsUiTasks()
  {
    if (!obs_startup("en-US", nullptr, nullptr))
      throw std::runtime_error("Cannot start libobs for Qt protocol test");
    struct Shutdown { ~Shutdown() { obs_shutdown(); } } shutdown;
    TaskResult direct, asynchronous, synchronous, pending;
    {
      bridge_qt::ObsUiTasks tasks;
      obs_queue_task(OBS_TASK_UI, TaskResult::Run, &direct, true);
      if (direct.calls != 1 || !direct.onObsUiThread)
        throw std::runtime_error("Synchronous owner-thread task did not run inline");

      std::thread asyncWorker([&] { obs_queue_task(OBS_TASK_UI, TaskResult::Run, &asynchronous, false); });
      asyncWorker.join();
      if (asynchronous.calls != 0)
        throw std::runtime_error("Asynchronous UI task ran before pumping");

      auto syncWorker = std::async(std::launch::async, [&]
                                   {
        obs_queue_task(OBS_TASK_UI, TaskResult::Run, &synchronous, true);
        return synchronous.calls == 1 && synchronous.onObsUiThread; });
      using namespace std::chrono_literals;
      while (syncWorker.wait_for(1ms) != std::future_status::ready)
        bridge_qt::Pump();
      if (asynchronous.calls != 1 || !asynchronous.onObsUiThread || !syncWorker.get())
        throw std::runtime_error("Worker tasks did not run on the registered OBS UI thread");

      std::thread pendingWorker([&] { obs_queue_task(OBS_TASK_UI, TaskResult::Run, &pending, false); });
      pendingWorker.join();
    }
    std::thread lateWorker([&] { obs_queue_task(OBS_TASK_UI, TaskResult::Run, &pending, true); });
    lateWorker.join();
    bridge_qt::Pump();
    if (pending.calls != 0)
      throw std::runtime_error("UI task ran after closing the libobs dispatcher");
  }
}

int main(int argc, char **argv)
{
  if (argc != 2)
    return 1;
  HANDLE inputRead = nullptr, inputWrite = nullptr, outputRead = nullptr, outputWrite = nullptr;
  const auto oldInput = GetStdHandle(STD_INPUT_HANDLE);
  const auto oldOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  int result = 1;
  try
  {
    bridge_qt::Host qt;
    qt.Initialize(std::filesystem::u8path(argv[1]));
    CheckObsUiTasks();
    if (!CreatePipe(&inputRead, &inputWrite, nullptr, 0) || !CreatePipe(&outputRead, &outputWrite, nullptr, 0))
      throw std::runtime_error("Cannot create test pipes");
    SetStdHandle(STD_INPUT_HANDLE, inputRead);
    SetStdHandle(STD_OUTPUT_HANDLE, outputWrite);
    const std::string body = "{\"owned\":true}";
    const std::array<uint32_t, 2> header{1, static_cast<uint32_t>(body.size())};
    bool timer = false, deleted = false, dispatched = false;
    auto *object = new QObject;
    QObject::connect(object, &QObject::destroyed, [&]
                     { deleted = true; });
    QTimer::singleShot(0, [&]
                       { timer = true; object->deleteLater(); });
    auto write = [&](const void *data, DWORD size)
    {
      DWORD count = 0;
      if (!WriteFile(inputWrite, data, size, &count, nullptr) || count != size)
        throw std::runtime_error("Partial-frame fixture write failed");
    };
    unsigned phase = 0;
    QTimer fragments;
    QObject::connect(&fragments, &QTimer::timeout, [&]
                     {
      switch (++phase) {
        case 1: break; // timers/deferred delete must run without pipe data
        case 2: write(header.data(), 4); break;
        case 3: write(reinterpret_cast<const char*>(header.data()) + 4, 4); break;
        case 4: write(body.data(), 3); break;
        case 5:
          write(body.data() + 3, static_cast<DWORD>(body.size() - 3));
          fragments.stop();
          break;
        default: throw std::runtime_error("Unexpected fragment timer");
      } });
    fragments.start(10);
    const auto status = bridge_protocol::Run([&](const nlohmann::json &request)
                                             {
      dispatched = request.at("owned").get<bool>();
      if (!timer || !deleted || phase != 5) throw std::runtime_error("Dispatch escaped partial frame/event ordering");
      ++phase;
      CloseHandle(inputWrite); inputWrite = nullptr;
      return nlohmann::json(true); }, bridge_qt::Pump);
    if (status != 0 || !dispatched || phase != 6)
      throw std::runtime_error("Qt protocol test failed");
    result = 0;
  }
  catch (const std::exception &error)
  {
    std::cerr << error.what() << '\n';
  }
  SetStdHandle(STD_INPUT_HANDLE, oldInput);
  SetStdHandle(STD_OUTPUT_HANDLE, oldOutput);
  for (auto handle : {inputRead, inputWrite, outputRead, outputWrite})
    if (handle)
      CloseHandle(handle);
  return result;
}
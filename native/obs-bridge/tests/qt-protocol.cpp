#include "backend-protocol.hpp"
#include "qt-host.hpp"
#include <windows.h>
#include <QTimer>
#include <array>
#include <stdexcept>
#include <iostream>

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
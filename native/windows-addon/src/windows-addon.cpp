#include "windows-input.hpp"
#include "windows-color-picker.hpp"
#include <windows.h>
#include <node_api.h>
#include <atomic>
#include <chrono>
#include <climits>
#include <condition_variable>
#include <cstdio>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {
using namespace nair_windows;
void Check(napi_status status) {
  if (status != napi_ok)
    throw std::runtime_error("Windows addon Node-API operation failed");
}
napi_value Boolean(napi_env env, bool value) {
  napi_value result;
  Check(napi_get_boolean(env, value, &result));
  return result;
}
napi_value Undefined(napi_env env) {
  napi_value result;
  Check(napi_get_undefined(env, &result));
  return result;
}
napi_valuetype Type(napi_env env, napi_value value) {
  napi_valuetype type;
  Check(napi_typeof(env, value, &type));
  return type;
}
napi_value Property(napi_env env, napi_value value, const char *name) {
  napi_value result;
  Check(napi_get_named_property(env, value, name, &result));
  return result;
}
std::string String(napi_env env, napi_value value) {
  if (Type(env, value) != napi_string)
    throw std::invalid_argument("Expected a string");
  size_t length;
  Check(napi_get_value_string_utf8(env, value, nullptr, 0, &length));
  if (length > 128)
    throw std::invalid_argument("Key string is too long");
  std::vector<char> text(length + 1);
  Check(napi_get_value_string_utf8(env, value, text.data(), text.size(), &length));
  return std::string(text.data(), length);
}
struct Gate {
  std::atomic<bool> running{false};
  std::atomic<uint64_t> generation{0};
};
struct Binding {
  BindingState state;
  std::atomic<bool> active{true};
  napi_threadsafe_function function = nullptr;
};
struct Delivery {
  std::shared_ptr<Binding> binding;
  std::shared_ptr<Gate> gate;
  uint64_t generation;
};
void Deliver(napi_env env, napi_value callback, void *, void *data) {
  std::unique_ptr<Delivery> delivery(static_cast<Delivery *>(data));
  if (!env || !callback || !delivery->binding->active.load() || !delivery->gate->running.load() || delivery->gate->generation.load() != delivery->generation)
    return;
  napi_value receiver;
  if (napi_get_undefined(env, &receiver) != napi_ok)
    return;
  napi_value result;
  // A pending JavaScript exception is handled by the host, not by the polling thread.
  napi_call_function(env, receiver, callback, 0, nullptr, &result);
}
struct PickerGate {
  std::atomic<bool> valid{true};
  std::atomic<bool> delivered{false};
  std::atomic<bool> cancelled{false};
};
void PickerFinalize(napi_env, void *data, void *) {
  delete static_cast<std::shared_ptr<PickerGate> *>(data);
}
void PickerDeliver(napi_env env, napi_value callback, void *context, void *data) {
  std::unique_ptr<PickerResult> result(static_cast<PickerResult *>(data));
  auto gate = *static_cast<std::shared_ptr<PickerGate> *>(context);
  gate->delivered = true;
  if (!env || !callback || !gate->valid.load())
    return;
  if (gate->cancelled.load())
    *result = {"cancel", {}, {}};
  napi_value object, receiver, ignored;
  if (napi_create_object(env, &object) != napi_ok || napi_get_undefined(env, &receiver) != napi_ok)
    return;
  const auto property = [&](const char *name, const std::string &value) {
    napi_value text;
    return napi_create_string_utf8(env, value.c_str(), value.size(), &text) == napi_ok &&
           napi_set_named_property(env, object, name, text) == napi_ok;
  };
  if (!property("event", result->event))
    return;
  if (!result->hex.empty() && !property("hex", result->hex))
    return;
  if (!result->error.empty() && !property("error", result->error))
    return;
  napi_call_function(env, receiver, callback, 1, &object, &ignored);
}
struct PickerSession {
  std::shared_ptr<PickerGate> gate = std::make_shared<PickerGate>();
  napi_threadsafe_function function = nullptr;
  std::unique_ptr<ColorPicker> picker;
  bool stopped = false;
  ~PickerSession() {
    if (picker)
      picker->Stop();
    if (function)
      napi_release_threadsafe_function(function,
                                       gate->valid.load() ? napi_tsfn_release : napi_tsfn_abort);
  }
};
struct Runtime {
  std::unique_ptr<PickerSession> picker;
  std::shared_ptr<Gate> gate = std::make_shared<Gate>();
  std::mutex mutex;
  std::condition_variable wake;
  std::thread worker;
  std::vector<std::shared_ptr<Binding>> bindings;
#ifdef NAIR_WINDOWS_TEST_INPUT
  Snapshot synthetic{};
#endif

  Snapshot ReadInput() {
    Snapshot input{};
#ifdef NAIR_WINDOWS_TEST_INPUT
    input = synthetic;
#else
    std::array<bool, 256> wanted{};
    for (const auto &binding : bindings) {
      wanted[static_cast<size_t>(binding->state.key)] = true;
      // Modifier state is needed only while a registered key exists.
      for (int key : {VK_LMENU, VK_RMENU, VK_LCONTROL, VK_RCONTROL,
                      VK_LSHIFT, VK_RSHIFT, VK_LWIN, VK_RWIN})
        wanted[key] = true;
    }
    for (size_t key = 1; key < wanted.size(); ++key)
      if (wanted[key])
        input[key] = (GetAsyncKeyState(static_cast<int>(key)) & 0x8000) != 0;
#endif
    return input;
  }
  void Poll() {
    const auto input = ReadInput();
    for (const auto &binding : bindings) {
      if (!binding->state.Update(input))
        continue;
      auto delivery = std::make_unique<Delivery>(Delivery{binding, gate, gate->generation.load()});
      if (napi_call_threadsafe_function(binding->function, delivery.get(), napi_tsfn_nonblocking) == napi_ok)
        delivery.release();
    }
  }
  bool Start() {
    if (gate->running.load())
      return false;
    {
      std::lock_guard<std::mutex> lock(mutex);
      const auto input = ReadInput();
      for (const auto &binding : bindings) {
        binding->state.Reset();
        binding->state.Update(input);
      }
    }
    ++gate->generation;
    gate->running = true;
    try {
      worker = std::thread([this] {
        std::unique_lock<std::mutex> lock(mutex);
        while (gate->running.load()) {
#ifndef NAIR_WINDOWS_TEST_INPUT
          Poll();
#endif
          wake.wait_for(lock, std::chrono::milliseconds(5), [this] { return !gate->running.load(); });
        }
      });
    } catch (...) {
      gate->running = false;
      throw;
    }
    return true;
  }
  bool Stop() {
    const bool was_running = gate->running.exchange(false);
    ++gate->generation;
    wake.notify_all();
    if (worker.joinable())
      worker.join();
    std::lock_guard<std::mutex> lock(mutex);
    for (const auto &binding : bindings)
      binding->state.Reset();
    return was_running;
  }
  void Clear() {
    std::lock_guard<std::mutex> lock(mutex);
    for (const auto &binding : bindings) {
      binding->active = false;
      napi_release_threadsafe_function(binding->function, napi_tsfn_abort);
    }
    bindings.clear();
  }
};
void Cleanup(void *data) {
  auto runtime = static_cast<Runtime *>(data);
  if (runtime->picker) {
    runtime->picker->gate->valid = false;
    runtime->picker.reset();
  }
  runtime->Stop();
  runtime->Clear();
  delete runtime;
}
struct Call {
  napi_env env;
  Runtime *runtime;
  size_t argc = 2;
  napi_value args[2]{};
  Call(napi_env environment, napi_callback_info info) : env(environment) {
    void *data;
    Check(napi_get_cb_info(env, info, &argc, args, nullptr, &data));
    runtime = static_cast<Runtime *>(data);
  }
  napi_value Arg(size_t index) {
    if (index >= argc)
      throw std::invalid_argument("Missing argument");
    return args[index];
  }
};
BindingState ParseBinding(napi_env env, napi_value value) {
  if (Type(env, value) != napi_object)
    throw std::invalid_argument("Expected a binding object");
  const int key = VirtualKey(String(env, Property(env, value, "key")));
  if (!key)
    throw std::invalid_argument("Unknown DOM key code");
  const auto event = String(env, Property(env, value, "eventType"));
  if (event != "registerKeydown" && event != "registerKeyup")
    throw std::invalid_argument("Invalid binding eventType");
  const auto modifiers = Property(env, value, "modifiers");
  if (Type(env, modifiers) != napi_object)
    throw std::invalid_argument("Expected modifiers object");
  unsigned mask = 0;
  const char *names[] = {"alt", "ctrl", "shift", "meta"};
  for (unsigned i = 0; i < 4; ++i) {
    const auto flag = Property(env, modifiers, names[i]);
    const auto type = Type(env, flag);
    if (type == napi_undefined)
      continue;
    if (type != napi_boolean)
      throw std::invalid_argument("Modifier must be boolean");
    bool enabled;
    Check(napi_get_value_bool(env, flag, &enabled));
    if (enabled)
      mask |= 1u << i;
  }
  return {key, mask, event == "registerKeydown" ? Event::Down : Event::Up};
}
bool Same(const BindingState &a, const BindingState &b) {
  return a.key == b.key && a.modifiers == b.modifiers && a.event == b.event;
}
napi_value StartPicker(Call &call) {
  const auto callback = call.Arg(0);
  if (Type(call.env, callback) != napi_function)
    throw std::invalid_argument("Expected color picker callback function");
  auto &current = call.runtime->picker;
  if (current && !current->stopped && !current->gate->delivered.load())
    throw std::runtime_error("Color picker is already active");
  if (current) {
    current->gate->valid = false;
    current.reset();
  }
  auto session = std::make_unique<PickerSession>();
  auto context = std::make_unique<std::shared_ptr<PickerGate>>(session->gate);
  napi_value name;
  Check(napi_create_string_utf8(call.env, "nair-windows-color-picker", NAPI_AUTO_LENGTH, &name));
  // One owner on the JS thread and one on the worker; at most one terminal result.
  Check(napi_create_threadsafe_function(call.env, callback, nullptr, name, 1, 2,
                                        context.get(), PickerFinalize, context.get(), PickerDeliver, &session->function));
  context.release();
  const auto function = session->function;
  bool worker_started = false;
  try {
    Check(napi_unref_threadsafe_function(call.env, function));
    session->picker = std::make_unique<ColorPicker>([function](PickerResult result) {
      auto data = std::make_unique<PickerResult>(std::move(result));
      if (napi_call_threadsafe_function(function, data.get(), napi_tsfn_nonblocking) == napi_ok)
        data.release();
      napi_release_threadsafe_function(function, napi_tsfn_release);
    });
#ifdef NAIR_WINDOWS_TEST_INPUT
    if (call.argc > 1) {
      if (Type(call.env, call.args[1]) != napi_boolean)
        throw std::invalid_argument("Expected synthetic held flag");
      bool held;
      Check(napi_get_value_bool(call.env, call.args[1], &held));
      session->picker->TestInitiallyHeld(held);
    }
#endif
    session->picker->Start();
    worker_started = true;
  } catch (...) {
    session->gate->valid = false;
    if (!worker_started)
      napi_release_threadsafe_function(function, napi_tsfn_abort);
    throw;
  }
  current = std::move(session);
  return Boolean(call.env, true);
}
napi_value StopPicker(Call &call) {
  auto &session = call.runtime->picker;
  if (!session || session->stopped || session->gate->delivered.load())
    return Boolean(call.env, false);
  session->stopped = true;
  session->gate->cancelled = true;
  session->picker->Stop();
  return Boolean(call.env, true);
}
napi_value Start(Call &call) { return Boolean(call.env, call.runtime->Start()); }
napi_value Stop(Call &call) { return Boolean(call.env, call.runtime->Stop()); }
napi_value Register(Call &call) {
  const auto value = call.Arg(0);
  const auto state = ParseBinding(call.env, value);
  const auto callback = Property(call.env, value, "callback");
  if (Type(call.env, callback) != napi_function)
    throw std::invalid_argument("Expected callback function");
  std::lock_guard<std::mutex> lock(call.runtime->mutex);
  for (const auto &binding : call.runtime->bindings)
    if (Same(binding->state, state))
      return Boolean(call.env, false);
  auto binding = std::make_shared<Binding>();
  binding->state = state;
  napi_value name;
  Check(napi_create_string_utf8(call.env, "nair-windows-hotkey", NAPI_AUTO_LENGTH, &name));
  Check(napi_create_threadsafe_function(call.env, callback, nullptr, name, 256, 1,
                                        nullptr, nullptr, nullptr, Deliver, &binding->function));
  const auto status = napi_unref_threadsafe_function(call.env, binding->function);
  if (status != napi_ok) {
    napi_release_threadsafe_function(binding->function, napi_tsfn_abort);
    Check(status);
  }
  try {
    call.runtime->bindings.push_back(binding);
  } catch (...) {
    napi_release_threadsafe_function(binding->function, napi_tsfn_abort);
    throw;
  }
  // Capture the idle/held baseline before returning: a press immediately after
  // registration must not be mistaken for a key already held on registration.
  binding->state.Update(call.runtime->ReadInput());
  return Boolean(call.env, true);
}
napi_value Unregister(Call &call) {
  const auto state = ParseBinding(call.env, call.Arg(0));
  std::lock_guard<std::mutex> lock(call.runtime->mutex);
  auto &bindings = call.runtime->bindings;
  for (auto it = bindings.begin(); it != bindings.end(); ++it) {
    if (!Same((*it)->state, state))
      continue;
    (*it)->active = false;
    Check(napi_release_threadsafe_function((*it)->function, napi_tsfn_abort));
    bindings.erase(it);
    return Boolean(call.env, true);
  }
  return Boolean(call.env, false);
}
napi_value Clear(Call &call) {
  call.runtime->Clear();
  return Undefined(call.env);
}
int Coordinate(napi_env env, napi_value value) {
  if (Type(env, value) != napi_number)
    throw std::invalid_argument("Coordinate must be an int32");
  double number;
  Check(napi_get_value_double(env, value, &number));
  if (!(number >= INT_MIN && number <= INT_MAX) || number != static_cast<int>(number))
    throw std::invalid_argument("Coordinate must be an int32");
  return static_cast<int>(number);
}
napi_value Pixel(Call &call) {
  const int x = Coordinate(call.env, call.Arg(0));
  const int y = Coordinate(call.env, call.Arg(1));
  HDC dc = GetDC(nullptr);
  if (!dc)
    throw std::runtime_error("Cannot acquire screen DC");
  const COLORREF color = GetPixel(dc, x, y);
  ReleaseDC(nullptr, dc);
  if (color == CLR_INVALID)
    throw std::runtime_error("Screen pixel is unavailable at this coordinate");
  char hex[8];
  std::snprintf(hex, sizeof(hex), "#%02x%02x%02x", GetRValue(color), GetGValue(color), GetBValue(color));
  napi_value object, text;
  Check(napi_create_object(call.env, &object));
  Check(napi_create_string_utf8(call.env, hex, NAPI_AUTO_LENGTH, &text));
  Check(napi_set_named_property(call.env, object, "hex", text));
  return object;
}
napi_value Cursor(Call &call) {
  POINT point{};
  if (!GetCursorPos(&point))
    throw std::runtime_error("Cannot read cursor screen position");
  napi_value object, x, y;
  Check(napi_create_object(call.env, &object));
  Check(napi_create_int32(call.env, point.x, &x));
  Check(napi_create_int32(call.env, point.y, &y));
  Check(napi_set_named_property(call.env, object, "x", x));
  Check(napi_set_named_property(call.env, object, "y", y));
  return object;
}
#ifdef NAIR_WINDOWS_TEST_INPUT
napi_value PickerStep(Call &call) {
  auto &session = call.runtime->picker;
  if (!session || session->stopped || session->gate->delivered.load())
    throw std::runtime_error("No active synthetic color picker");
  const auto event = String(call.env, call.Arg(0));
  UINT message;
  if (event == "down")
    message = WM_LBUTTONDOWN;
  else if (event == "up")
    message = WM_LBUTTONUP;
  else if (event == "escapeDown")
    message = WM_KEYDOWN;
  else if (event == "escapeUp")
    message = WM_KEYUP;
  else if (event == "error")
    message = WM_APP;
  else
    throw std::invalid_argument("Unknown synthetic picker event");
  session->picker->TestInput(message, RGB(0x12, 0x34, 0x56));
  return Undefined(call.env);
}
napi_value Step(Call &call) {
  const auto values = call.Arg(0);
  bool array;
  Check(napi_is_array(call.env, values, &array));
  if (!array)
    throw std::invalid_argument("Expected synthetic key array");
  Snapshot snapshot{};
  uint32_t count;
  Check(napi_get_array_length(call.env, values, &count));
  for (uint32_t i = 0; i < count; ++i) {
    napi_value value;
    Check(napi_get_element(call.env, values, i, &value));
    const int key = VirtualKey(String(call.env, value));
    if (!key)
      throw std::invalid_argument("Unknown synthetic key");
    snapshot[key] = true;
  }
  std::lock_guard<std::mutex> lock(call.runtime->mutex);
  call.runtime->synthetic = snapshot;
  if (call.runtime->gate->running.load())
    call.runtime->Poll();
  return Undefined(call.env);
}
#endif

template <napi_value (*Function)(Call &)>
napi_value Invoke(napi_env env, napi_callback_info info) {
  try {
    Call call(env, info);
    return Function(call);
  } catch (const std::invalid_argument &error) {
    napi_throw_type_error(env, nullptr, error.what());
  } catch (const std::exception &error) {
    napi_throw_error(env, nullptr, error.what());
  } catch (...) {
    napi_throw_error(env, nullptr, "Windows addon failed");
  }
  return nullptr;
}
napi_value Init(napi_env env, napi_value exports) {
  try {
    auto runtime = std::make_unique<Runtime>();
    const napi_property_descriptor properties[] = {
        {"startColorPicker", nullptr, Invoke<StartPicker>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"stopColorPicker", nullptr, Invoke<StopPicker>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"startHook", nullptr, Invoke<Start>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"stopHook", nullptr, Invoke<Stop>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"registerCallback", nullptr, Invoke<Register>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"unregisterCallback", nullptr, Invoke<Unregister>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"unregisterAllCallbacks", nullptr, Invoke<Clear>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"getScreenPixel", nullptr, Invoke<Pixel>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"getCursorScreenPoint", nullptr, Invoke<Cursor>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
#ifdef NAIR_WINDOWS_TEST_INPUT
        {"testColorPickerStep", nullptr, Invoke<PickerStep>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
        {"testStep", nullptr, Invoke<Step>, nullptr, nullptr, nullptr, napi_default, runtime.get()},
#endif
    };
    Check(napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties));
    Check(napi_add_env_cleanup_hook(env, Cleanup, runtime.get()));
    runtime.release();
    return exports;
  } catch (const std::exception &error) {
    napi_throw_error(env, nullptr, error.what());
    return nullptr;
  }
}
} // namespace
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)

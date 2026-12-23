#include "windows-color-picker.hpp"
#include <dwmapi.h>
#include <algorithm>
#include <cstdio>
#include <stdexcept>

namespace nair_windows {
namespace {
thread_local ColorPicker *current_picker = nullptr;
std::atomic<bool> desktop_owned{false};
constexpr wchar_t preview_class[] = L"NairWindowsColorPreview";
void Require(bool value, const char *message) {
  if (!value)
    throw std::runtime_error(message);
}
}

std::string PickerHex(COLORREF color) {
  char text[8];
  std::snprintf(text, sizeof(text), "#%02x%02x%02x", GetRValue(color), GetGValue(color), GetBValue(color));
  return text;
}
RECT PickerPreviewBounds(POINT cursor, RECT work, int width, int height) {
  const LONG w = std::min<LONG>(width, work.right - work.left);
  const LONG h = std::min<LONG>(height, work.bottom - work.top);
  LONG x = cursor.x + 20;
  LONG y = cursor.y + 20;
  if (x + w > work.right)
    x = cursor.x - w - 20;
  if (y + h > work.bottom)
    y = cursor.y - h - 20;
  x = std::clamp(x, work.left, work.right - w);
  y = std::clamp(y, work.top, work.bottom - h);
  return {x, y, x + w, y + h};
}
bool PickerInput::Mouse(UINT message, bool &finish) {
  finish = false;
  if (held) {
    if (message == WM_LBUTTONUP)
      held = false;
    return false;
  }
  if (message == WM_LBUTTONDOWN && !complete) {
    swallowing_click = true;
    return true;
  }
  if (message == WM_LBUTTONUP && swallowing_click) {
    swallowing_click = false;
    complete = finish = true;
    return true;
  }
  return false;
}
bool PickerInput::Keyboard(UINT message, DWORD key, bool &finish) {
  finish = false;
  if (key != VK_ESCAPE)
    return false;
  if ((message == WM_KEYDOWN || message == WM_SYSKEYDOWN) && !complete) {
    swallowing_escape = true;
    return true;
  }
  if ((message == WM_KEYUP || message == WM_SYSKEYUP) && swallowing_escape) {
    swallowing_escape = false;
    complete = finish = true;
    return true;
  }
  return false;
}
ColorPicker::ColorPicker(Completion completion) : completion_(std::move(completion)) {
  stop_event_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  Require(stop_event_ != nullptr, "Cannot create color picker cancellation event");
#ifdef NAIR_WINDOWS_TEST_INPUT
  test_event_ = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!test_event_) {
    CloseHandle(stop_event_);
    throw std::runtime_error("Cannot create color picker test event");
  }
#endif
}
ColorPicker::~ColorPicker() {
  Stop();
  DestroyPreview();
  CloseHandle(stop_event_);
#ifdef NAIR_WINDOWS_TEST_INPUT
  CloseHandle(test_event_);
#endif
}
void ColorPicker::Start() {
#if !defined(NAIR_WINDOWS_TEST_INPUT) && !defined(NAIR_WINDOWS_DESKTOP_TEST)
  input_.held = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
#endif
  worker_ = std::thread([this] { Run(); });
}
void ColorPicker::Stop() {
  cancelled_ = true;
  SetEvent(stop_event_);
  if (worker_.joinable())
    worker_.join();
}
void ColorPicker::Finish(PickerResult result) {
  sample_pending_ = false;
  result_ = std::move(result);
  SetEvent(stop_event_);
}
void ColorPicker::Run() noexcept {
#ifdef NAIR_WINDOWS_TEST_INPUT
  try {
    HANDLE events[] = {stop_event_, test_event_};
    while (WaitForMultipleObjects(2, events, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
      std::lock_guard<std::mutex> lock(test_mutex_);
      bool finish;
      if (test_message_ == WM_LBUTTONDOWN || test_message_ == WM_LBUTTONUP) {
        input_.Mouse(test_message_, finish);
        if (test_message_ == WM_LBUTTONDOWN && input_.swallowing_click)
          result_ = {"mouseClick", PickerHex(test_color_), {}};
        if (finish)
          SetEvent(stop_event_);
      } else if (test_message_ == WM_KEYDOWN || test_message_ == WM_KEYUP) {
        input_.Keyboard(test_message_, VK_ESCAPE, finish);
        if (finish)
          Finish({"cancel", {}, {}});
      } else if (test_message_ == WM_APP) {
        Finish({"error", {}, "Synthetic color picker failure"});
      }
      test_message_ = 0;
    }
  } catch (const std::exception &error) {
    result_ = {"error", {}, error.what()};
  }
#else
  try {
    RunDesktop();
  } catch (const std::exception &error) {
    result_ = {"error", {}, error.what()};
  } catch (...) {
    result_ = {"error", {}, "Windows color picker failed"};
  }
#endif
  if (cancelled_.load())
    result_ = {"cancel", {}, {}};
  try {
    completion_(std::move(result_));
  } catch (...) {
  }
}
#ifdef NAIR_WINDOWS_TEST_INPUT
void ColorPicker::TestInput(UINT message, COLORREF color) {
  std::lock_guard<std::mutex> lock(test_mutex_);
  if (test_message_)
    throw std::runtime_error("Synthetic picker input queue is full");
  test_message_ = message;
  test_color_ = color;
  SetEvent(test_event_);
}
#endif
#ifdef NAIR_WINDOWS_DESKTOP_TEST
void ColorPicker::TestDesktop(POINT point, RECT owned_bounds, HWND owned_window) {
  desktop_test_point_ = point;
  desktop_test_bounds_ = owned_bounds;
  desktop_test_window_ = owned_window;
}
HWND ColorPicker::TestPreview() { return desktop_test_preview_.load(); }
namespace {
void TestMessage(HWND preview, UINT message, WPARAM x, LPARAM y) {
  DWORD_PTR result = 0;
  Require(preview && SendMessageTimeoutW(preview, message, x, y, SMTO_ABORTIFHUNG, 3000, &result) && result == 1,
          "Local desktop picker command timed out");
}
}
void ColorPicker::TestMove(POINT point) {
  TestMessage(TestPreview(), WM_APP + 1, static_cast<WPARAM>(point.x), point.y);
}
void ColorPicker::TestClick(POINT point) {
  TestMessage(TestPreview(), WM_APP + 2, static_cast<WPARAM>(point.x), point.y);
}
void ColorPicker::TestEscape() {
  TestMessage(TestPreview(), WM_APP + 3, 0, 0);
}
COLORREF ColorPicker::TestPreviewColor() {
  DWORD_PTR result = 0;
  Require(SendMessageTimeoutW(TestPreview(), WM_APP + 4, 0, 0, SMTO_ABORTIFHUNG, 3000, &result) != 0,
          "Cannot query owned preview color");
  return static_cast<COLORREF>(result);
}
#endif
COLORREF ColorPicker::ReadPixel(POINT point) {
#ifdef NAIR_WINDOWS_DESKTOP_TEST
  Require(PtInRect(&desktop_test_bounds_, point) != FALSE, "Test sampling outside owned fixture refused");
#endif
  RECT bounds{};
  if (preview_ && IsWindowVisible(preview_) && GetWindowRect(preview_, &bounds) && PtInRect(&bounds, point)) {
    ShowWindow(preview_, SW_HIDE);
    // Never return the preview's color if composition could not be synchronized.
    Require(SUCCEEDED(DwmFlush()), "Cannot synchronize color picker preview removal");
  }
#ifdef NAIR_WINDOWS_DESKTOP_TEST
  Require(WindowFromPoint(point) == desktop_test_window_, "Owned desktop fixture is occluded; sampling refused");
#endif
  HDC dc = GetDC(nullptr);
  Require(dc != nullptr, "Cannot acquire color picker screen DC");
  const COLORREF color = GetPixel(dc, point.x, point.y);
  ReleaseDC(nullptr, dc);
  Require(color != CLR_INVALID, "Color picker screen pixel is unavailable");
  return color;
}
void ColorPicker::UpdatePreview(POINT point) {
  color_ = ReadPixel(point);
  MONITORINFO monitor{sizeof(MONITORINFO)};
  Require(GetMonitorInfoW(MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST), &monitor) != FALSE,
          "Cannot read color picker monitor bounds");
  const RECT bounds = PickerPreviewBounds(point, monitor.rcWork);
  // On pathological tiny work areas there may be no room beside the cursor.
  if (PtInRect(&bounds, point)) {
    ShowWindow(preview_, SW_HIDE);
    return;
  }
  Require(SetWindowPos(preview_, HWND_TOPMOST, bounds.left, bounds.top,
                       bounds.right - bounds.left, bounds.bottom - bounds.top, SWP_NOACTIVATE | SWP_SHOWWINDOW) != FALSE,
          "Cannot position color picker preview");
  InvalidateRect(preview_, nullptr, FALSE);
}
LRESULT CALLBACK ColorPicker::MouseHook(int code, WPARAM message, LPARAM data) {
  auto picker = current_picker;
  if (code == HC_ACTION && picker) {
    if (WaitForSingleObject(picker->stop_event_, 0) == WAIT_OBJECT_0)
      return CallNextHookEx(nullptr, code, message, data);
    const auto point = reinterpret_cast<MSLLHOOKSTRUCT *>(data)->pt;
    bool finish;
    const bool suppress = picker->input_.Mouse(static_cast<UINT>(message), finish);
    try {
      if (message == WM_LBUTTONDOWN && suppress) {
        picker->selection_point_ = point;
        picker->sample_pending_ = true;
      }
      if (finish)
        SetEvent(picker->stop_event_);
      if (message == WM_MOUSEMOVE && !picker->input_.complete && !picker->input_.swallowing_click) {
        // Do not capture pixels from inside a low-level hook: keep it fast enough
        // to avoid Windows silently removing it after LowLevelHooksTimeout.
        if (picker->crosshair_) {
          if (!picker->changed_cursor_)
            picker->previous_cursor_ = GetCursor();
          SetCursor(picker->crosshair_);
          picker->changed_cursor_ = true;
        }
      }
    } catch (const std::exception &error) {
      picker->Finish({"error", {}, error.what()});
    }
    if (suppress)
      return 1;
  }
  return CallNextHookEx(nullptr, code, message, data);
}
LRESULT CALLBACK ColorPicker::KeyboardHook(int code, WPARAM message, LPARAM data) {
  if (code == HC_ACTION && current_picker) {
    if (WaitForSingleObject(current_picker->stop_event_, 0) == WAIT_OBJECT_0)
      return CallNextHookEx(nullptr, code, message, data);
    bool finish;
    const bool suppress = current_picker->input_.Keyboard(static_cast<UINT>(message),
                                                          reinterpret_cast<KBDLLHOOKSTRUCT *>(data)->vkCode, finish);
    if (finish)
      current_picker->Finish({"cancel", {}, {}});
    if (suppress)
      return 1;
  }
  return CallNextHookEx(nullptr, code, message, data);
}
void ColorPicker::PaintPreview(HDC dc, RECT rect) {
  FillRect(dc, &rect, reinterpret_cast<HBRUSH>(GetStockObject(BLACK_BRUSH)));
  RECT swatch{6, 6, 40, 42};
  const HBRUSH brush = CreateSolidBrush(color_);
  if (brush) {
    FillRect(dc, &swatch, brush);
    DeleteObject(brush);
  }
  SetTextColor(dc, RGB(255, 255, 255));
  SetBkMode(dc, TRANSPARENT);
  char text[8];
  std::snprintf(text, sizeof(text), "#%02x%02x%02x", GetRValue(color_), GetGValue(color_), GetBValue(color_));
  TextOutA(dc, 48, 16, text, 7);
}
void ColorPicker::CreatePreview() {
  HMODULE module = nullptr;
  Require(GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                             reinterpret_cast<LPCWSTR>(&WindowProc), &module) != FALSE,
          "Cannot find color picker module");
  WNDCLASSEXW klass{sizeof(WNDCLASSEXW)};
  klass.lpfnWndProc = WindowProc;
  klass.hInstance = module;
  klass.lpszClassName = preview_class;
  const ATOM atom = RegisterClassExW(&klass);
  Require(atom != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS, "Cannot register color picker preview");
  preview_module_ = module;
  preview_class_owned_ = atom != 0;
  preview_ = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT,
                             preview_class, L"", WS_POPUP, 0, 0, 140, 48, nullptr, nullptr, module, this);
  Require(preview_ != nullptr, "Cannot create color picker preview");
}
void ColorPicker::DestroyPreview() {
#ifdef NAIR_WINDOWS_DESKTOP_TEST
  desktop_test_preview_ = nullptr;
#endif
  if (preview_) {
    DestroyWindow(preview_);
    preview_ = nullptr;
  }
  if (preview_class_owned_) {
    UnregisterClassW(preview_class, preview_module_);
    preview_class_owned_ = false;
  }
}
LRESULT CALLBACK ColorPicker::WindowProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_NCCREATE) {
    const auto create = reinterpret_cast<CREATESTRUCTW *>(lparam);
    SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
  }
  auto picker = reinterpret_cast<ColorPicker *>(GetWindowLongPtrW(window, GWLP_USERDATA));
#ifdef NAIR_WINDOWS_DESKTOP_TEST
  if (picker && message == WM_APP + 4)
    return picker->color_;
  if (picker && message >= WM_APP + 1 && message <= WM_APP + 3) {
    try {
      const POINT point{static_cast<LONG>(wparam), static_cast<LONG>(lparam)};
      if (message == WM_APP + 1) {
        picker->desktop_test_point_ = point;
        picker->UpdatePreview(point);
        UpdateWindow(window);
        Require(SUCCEEDED(DwmFlush()), "Cannot compose moved owned picker preview");
      } else if (message == WM_APP + 2) {
        picker->Finish({"mouseClick", PickerHex(picker->ReadPixel(point)), {}});
      } else {
        picker->Finish({"cancel", {}, {}});
      }
    } catch (const std::exception &error) {
      picker->Finish({"error", {}, error.what()});
    }
    return 1;
  }
#endif
  if (message == WM_NCHITTEST)
    return HTTRANSPARENT;
  if (message == WM_MOUSEACTIVATE)
    return MA_NOACTIVATE;
  if ((message == WM_PAINT || message == WM_PRINTCLIENT) && picker) {
    PAINTSTRUCT paint{};
    const HDC dc = message == WM_PAINT ? BeginPaint(window, &paint) : reinterpret_cast<HDC>(wparam);
    RECT rect{};
    GetClientRect(window, &rect);
    picker->PaintPreview(dc, rect);
    if (message == WM_PAINT)
      EndPaint(window, &paint);
    return 0;
  }
  return DefWindowProcW(window, message, wparam, lparam);
}
void ColorPicker::RunDesktop() {
  bool expected = false;
  Require(desktop_owned.compare_exchange_strong(expected, true), "Another environment owns the color picker");
  const auto old_dpi = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  current_picker = this;
  try {
    Require(old_dpi != nullptr, "Cannot set color picker physical pixel DPI context");
    CreatePreview();
#ifndef NAIR_WINDOWS_DESKTOP_TEST
    // Low-level hooks are dispatched on this worker's message loop.
    HMODULE module = nullptr;
    Require(GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                               reinterpret_cast<LPCWSTR>(&MouseHook), &module) != FALSE,
            "Cannot find color picker hook module");
    crosshair_ = LoadCursorW(nullptr, IDC_CROSS);
    mouse_hook_ = SetWindowsHookExW(WH_MOUSE_LL, MouseHook, module, 0);
    Require(mouse_hook_ != nullptr, "Cannot install color picker mouse hook");
    keyboard_hook_ = SetWindowsHookExW(WH_KEYBOARD_LL, KeyboardHook, module, 0);
    Require(keyboard_hook_ != nullptr, "Cannot install color picker keyboard hook");
    // A release can occur while the worker is starting, before hooks exist.
    input_.held = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
#endif
    while (WaitForSingleObject(stop_event_, 0) != WAIT_OBJECT_0) {
      POINT point{};
#ifdef NAIR_WINDOWS_DESKTOP_TEST
      point = desktop_test_point_;
#else
      Require(GetCursorPos(&point) != FALSE, "Cannot read color picker cursor");
#endif
      if (!input_.swallowing_click && !input_.complete)
        UpdatePreview(point);
#ifdef NAIR_WINDOWS_DESKTOP_TEST
      UpdateWindow(preview_);
      Require(SUCCEEDED(DwmFlush()), "Cannot compose owned picker preview");
      desktop_test_preview_ = preview_;
#endif
      const DWORD wait = MsgWaitForMultipleObjectsEx(1, &stop_event_, 32, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
      Require(wait != WAIT_FAILED, "Color picker message wait failed");
      MSG message{};
      while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
        if (message.message == WM_QUIT) {
          SetEvent(stop_event_);
          break;
        }
        TranslateMessage(&message);
        DispatchMessageW(&message);
      }
      if (sample_pending_ && !cancelled_.load()) {
        sample_pending_ = false;
        result_ = {"mouseClick", PickerHex(ReadPixel(selection_point_)), {}};
      }
    }
  } catch (...) {
    if (mouse_hook_) {
      UnhookWindowsHookEx(mouse_hook_);
      mouse_hook_ = nullptr;
    }
    if (keyboard_hook_) {
      UnhookWindowsHookEx(keyboard_hook_);
      keyboard_hook_ = nullptr;
    }
    DestroyPreview();
    if (changed_cursor_)
      SetCursor(previous_cursor_);
    current_picker = nullptr;
    if (old_dpi)
      SetThreadDpiAwarenessContext(old_dpi);
    desktop_owned = false;
    throw;
  }
  if (mouse_hook_) {
    UnhookWindowsHookEx(mouse_hook_);
    mouse_hook_ = nullptr;
  }
  if (keyboard_hook_) {
    UnhookWindowsHookEx(keyboard_hook_);
    keyboard_hook_ = nullptr;
  }
  DestroyPreview();
  if (changed_cursor_)
    SetCursor(previous_cursor_);
  current_picker = nullptr;
  SetThreadDpiAwarenessContext(old_dpi);
  desktop_owned = false;
}
} // namespace nair_windows

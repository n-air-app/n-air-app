#pragma once

#include <windows.h>
#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

namespace nair_windows {
struct PickerResult {
  std::string event;
  std::string hex;
  std::string error;
};

// All coordinates and preview dimensions are physical desktop pixels.
RECT PickerPreviewBounds(POINT cursor, RECT work, int width = 140, int height = 48);
std::string PickerHex(COLORREF color);
struct PickerInput {
  bool held = false;
  bool swallowing_click = false;
  bool swallowing_escape = false;
  bool complete = false;
  explicit PickerInput(bool initially_held) : held(initially_held) {}
  // Returns whether the input must be suppressed; finish is set on release.
  bool Mouse(UINT message, bool &finish);
  bool Keyboard(UINT message, DWORD key, bool &finish);
};

class ColorPicker {
 public:
  using Completion = std::function<void(PickerResult)>;
  explicit ColorPicker(Completion completion);
  ~ColorPicker();
  void Start();
  void Stop();
#ifdef NAIR_WINDOWS_DESKTOP_TEST
  void TestDesktop(POINT point, RECT owned_bounds, HWND owned_window);
  HWND TestPreview();
  void TestMove(POINT point);
  void TestClick(POINT point);
  void TestEscape();
  COLORREF TestPreviewColor();
#endif
#ifdef NAIR_WINDOWS_TEST_INPUT
  void TestInput(UINT message, COLORREF color = RGB(0, 0, 0));
  void TestInitiallyHeld(bool held) { input_.held = held; }
#endif
 private:
  friend struct ColorPickerPreviewTest;
  void PaintPreview(HDC dc, RECT rect);
  void CreatePreview();
  void DestroyPreview();
  void Run() noexcept;
  void RunDesktop();
  void Finish(PickerResult result);
  void UpdatePreview(POINT point);
  COLORREF ReadPixel(POINT point);
  static LRESULT CALLBACK MouseHook(int code, WPARAM message, LPARAM data);
  static LRESULT CALLBACK KeyboardHook(int code, WPARAM message, LPARAM data);
  static LRESULT CALLBACK WindowProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam);
  Completion completion_;
  HANDLE stop_event_ = nullptr;
  std::atomic<bool> cancelled_{false};
  std::thread worker_;
  POINT selection_point_{};
  bool sample_pending_ = false;
  PickerInput input_{false};
  PickerResult result_{"cancel", {}, {}};
  HHOOK mouse_hook_ = nullptr;
  HHOOK keyboard_hook_ = nullptr;
  HWND preview_ = nullptr;
  HMODULE preview_module_ = nullptr;
  bool preview_class_owned_ = false;
  COLORREF color_ = RGB(0, 0, 0);
  HCURSOR crosshair_ = nullptr;
  HCURSOR previous_cursor_ = nullptr;
  bool changed_cursor_ = false;
#ifdef NAIR_WINDOWS_DESKTOP_TEST
  POINT desktop_test_point_{};
  RECT desktop_test_bounds_{};
  HWND desktop_test_window_ = nullptr;
  std::atomic<HWND> desktop_test_preview_{nullptr};
#endif
#ifdef NAIR_WINDOWS_TEST_INPUT
  HANDLE test_event_ = nullptr;
  std::mutex test_mutex_;
  UINT test_message_ = 0;
  COLORREF test_color_ = RGB(0, 0, 0);
#endif
};
} // namespace nair_windows

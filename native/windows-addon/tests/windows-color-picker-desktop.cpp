#include "windows-color-picker.hpp"
#include <dwmapi.h>
#include <chrono>
#include <cstdio>
#include <future>
#include <stdexcept>

using namespace nair_windows;
namespace {
void Verify(bool value, const char *message) {
  if (!value)
    throw std::runtime_error(message);
}
constexpr wchar_t fixture_class[] = L"NairColorPickerOwnedDesktopFixture";
LRESULT CALLBACK FixtureProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_NCHITTEST)
    return HTCLIENT;
  if (message == WM_MOUSEACTIVATE)
    return MA_NOACTIVATE;
  if (message == WM_PAINT) {
    PAINTSTRUCT paint{};
    HDC dc = BeginPaint(window, &paint);
    RECT rect{};
    GetClientRect(window, &rect);
    FillRect(dc, &rect, reinterpret_cast<HBRUSH>(GetStockObject(WHITE_BRUSH)));
    EndPaint(window, &paint);
    return 0;
  }
  return DefWindowProcW(window, message, wparam, lparam);
}
struct Fixture {
  HWND window = nullptr;
  RECT bounds{};
  Fixture() {
    MONITORINFO monitor{sizeof(MONITORINFO)};
    Verify(GetMonitorInfoW(MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY), &monitor) != FALSE,
           "Cannot find desktop fixture monitor");
    const auto work = monitor.rcWork;
    Verify(work.right - work.left >= 680 && work.bottom - work.top >= 520,
           "Desktop fixture needs a 680x520 monitor work area");
    POINT cursor{};
    Verify(GetCursorPos(&cursor) != FALSE, "Cannot locate cursor for safe fixture placement");
    // Select an owned patch away from the user's current cursor; never move it.
    const int width = 320;
    const int height = 220;
    RECT candidates[] = {
        {work.left + 12, work.top + 12, work.left + 12 + width, work.top + 12 + height},
        {work.right - 12 - width, work.bottom - 12 - height, work.right - 12, work.bottom - 12},
    };
    bool found = false;
    for (const auto candidate : candidates) {
      RECT exclusion = candidate;
      InflateRect(&exclusion, 30, 30);
      if (!PtInRect(&exclusion, cursor)) {
        bounds = candidate;
        found = true;
        break;
      }
    }
    Verify(found, "Cannot place fixture away from the current cursor");
    const HMODULE module = GetModuleHandleW(nullptr);
    WNDCLASSEXW klass{sizeof(WNDCLASSEXW)};
    klass.lpfnWndProc = FixtureProc;
    klass.hInstance = module;
    klass.lpszClassName = fixture_class;
    Verify(RegisterClassExW(&klass) != 0, "Cannot register desktop fixture");
    window = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                             fixture_class, L"N Air owned picker test surface", WS_POPUP,
                             bounds.left, bounds.top, width, height, nullptr, nullptr, module, nullptr);
    Verify(window != nullptr, "Cannot create desktop fixture");
    ShowWindow(window, SW_SHOWNOACTIVATE);
    UpdateWindow(window);
    Verify(SUCCEEDED(DwmFlush()), "Cannot compose owned desktop fixture");
  }
  ~Fixture() {
    if (window)
      DestroyWindow(window);
    UnregisterClassW(fixture_class, GetModuleHandleW(nullptr));
  }
};
void Pump() {
  MSG message{};
  while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }
}
struct Session {
  std::promise<PickerResult> completion;
  std::future<PickerResult> result = completion.get_future();
  ColorPicker picker{[this](PickerResult event) { completion.set_value(std::move(event)); }};
  HWND preview = nullptr;
  Session(Fixture &fixture, POINT point) {
    picker.TestDesktop(point, fixture.bounds, fixture.window);
    picker.Start();
  }
  HWND Ready() {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
    while (!(preview = picker.TestPreview())) {
      if (result.wait_for(std::chrono::milliseconds(0)) == std::future_status::ready)
        throw std::runtime_error("Desktop picker failed before preview became ready");
      Verify(std::chrono::steady_clock::now() < deadline, "Desktop picker preview startup timed out");
      Pump();
      Sleep(5);
    }
    return preview;
  }
  PickerResult Finish() {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
    while (result.wait_for(std::chrono::milliseconds(0)) != std::future_status::ready) {
      Verify(std::chrono::steady_clock::now() < deadline, "Desktop picker completion timed out");
      Pump();
      Sleep(5);
    }
    auto event = result.get();
    Verify(!IsWindow(preview), "Desktop picker completion precedes preview cleanup");
    Verify(picker.TestPreview() == nullptr, "Desktop picker retains stale preview handle");
    return event;
  }
};
void VerifyPreview(HWND preview, POINT point) {
  Verify(IsWindowVisible(preview) != FALSE, "Production preview not visible");
  const auto style = GetWindowLongPtrW(preview, GWL_EXSTYLE);
  Verify((style & (WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT)) ==
             (WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT),
         "Production preview styles");
  Verify(SendMessageW(preview, WM_MOUSEACTIVATE, 0, 0) == MA_NOACTIVATE, "Production preview focus guard");
  RECT bounds{};
  Verify(GetWindowRect(preview, &bounds) != FALSE && !PtInRect(&bounds, point), "Production preview covers selected point");
  MONITORINFO monitor{sizeof(MONITORINFO)};
  Verify(GetMonitorInfoW(MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST), &monitor) != FALSE, "Preview monitor");
  Verify(bounds.left >= monitor.rcWork.left && bounds.top >= monitor.rcWork.top &&
             bounds.right <= monitor.rcWork.right && bounds.bottom <= monitor.rcWork.bottom,
         "Production preview outside work bounds");
}
}
int main() {
  const auto old_dpi = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  try {
    Verify(old_dpi != nullptr, "Cannot set fixture physical pixel DPI awareness");
    Fixture fixture;
    const POINT point{fixture.bounds.left + 28, fixture.bounds.top + 28};
    const HWND foreground = GetForegroundWindow();
    const DWORD handles_before = GetGuiResources(GetCurrentProcess(), GR_USEROBJECTS);
    for (int iteration = 0; iteration < 3; ++iteration) {
      Session session(fixture, point);
      const HWND preview = session.Ready();
      VerifyPreview(preview, point);
      Verify(GetForegroundWindow() == foreground, "Desktop preview changed foreground focus");
      if (iteration == 0) {
        RECT bounds{};
        Verify(GetWindowRect(preview, &bounds) != FALSE, "Cannot locate preview for exclusion test");
        // This point was under the old preview. Both the preview and the pixel
        // beneath it are wholly inside our white fixture, never another app.
        const POINT formerly_covered{bounds.left + 2, bounds.top + 2};
        Verify(PtInRect(&fixture.bounds, formerly_covered) != FALSE, "Exclusion sample outside owned fixture");
        session.picker.TestMove(formerly_covered);
        Verify(session.picker.TestPreviewColor() == RGB(255, 255, 255),
               "Production moving preview sampled its own black background");
        VerifyPreview(preview, formerly_covered);
        Verify(GetWindowRect(preview, &bounds) != FALSE, "Cannot locate moved preview");
        const POINT click_under_preview{bounds.left + 2, bounds.top + 2};
        Verify(PtInRect(&fixture.bounds, click_under_preview) != FALSE, "Click sample outside owned fixture");
        session.picker.TestClick(click_under_preview);
        const auto event = session.Finish();
        Verify(event.event == "mouseClick" && event.hex == "#ffffff" && event.error.empty(),
               "Production desktop GetPixel did not return the owned fixture color");
      } else if (iteration == 1) {
        session.picker.TestEscape();
        Verify(session.Finish().event == "cancel", "Local desktop cancellation did not complete");
      } else {
        session.picker.Stop();
        Verify(session.Finish().event == "cancel", "Stop did not cancel desktop worker");
      }
    }
    // Retry after all terminal outcomes and destruction of an active session.
    {
      Session active(fixture, point);
      active.Ready();
    }
    {
      Session retry(fixture, point);
      retry.Ready();
      retry.picker.TestClick(point);
      Verify(retry.Finish().hex == "#ffffff", "Desktop picker retry failed");
    }
    Verify(GetGuiResources(GetCurrentProcess(), GR_USEROBJECTS) <= handles_before,
           "Desktop picker leaked USER resources across sessions");
    Verify(GetForegroundWindow() == foreground, "Desktop fixture test changed foreground focus");
    SetThreadDpiAwarenessContext(old_dpi);
    std::puts("production desktop picker owned-fixture contracts passed");
    return 0;
  } catch (const std::exception &error) {
    if (old_dpi)
      SetThreadDpiAwarenessContext(old_dpi);
    std::fprintf(stderr, "%s\n", error.what());
    return 1;
  }
}

#include "windows-color-picker.hpp"
#include <cstdio>
#include <stdexcept>

using namespace nair_windows;
static void Verify(bool value, const char *message) {
  if (!value)
    throw std::runtime_error(message);
}
namespace nair_windows {
struct ColorPickerPreviewTest {
  static void Run() {
    // A hidden real production preview renders only our known synthetic swatch
    // to a memory DC. No desktop pixels or global mouse/keyboard input are used.
    ColorPicker picker([](PickerResult) {});
    picker.CreatePreview();
    const HWND window = picker.preview_;
    Verify(!IsWindowVisible(window), "preview starts hidden");
    const auto style = GetWindowLongPtrW(window, GWL_EXSTYLE);
    Verify((style & WS_EX_NOACTIVATE) && (style & WS_EX_TOPMOST) && (style & WS_EX_TOOLWINDOW),
           "preview activation styles");
    Verify(SendMessageW(window, WM_NCHITTEST, 0, 0) == HTTRANSPARENT, "preview hit test");
    Verify(SendMessageW(window, WM_MOUSEACTIVATE, 0, 0) == MA_NOACTIVATE, "preview cannot activate");
    HDC dc = CreateCompatibleDC(nullptr);
    BITMAPINFO info{};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = 140;
    info.bmiHeader.biHeight = -48;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    void *bits = nullptr;
    HBITMAP bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
    Verify(dc && bitmap && bits, "synthetic preview surface");
    auto old = SelectObject(dc, bitmap);
    picker.color_ = RGB(0x12, 0x34, 0x56);
    SendMessageW(window, WM_PRINTCLIENT, reinterpret_cast<WPARAM>(dc), PRF_CLIENT);
    Verify(GetPixel(dc, 10, 10) == picker.color_, "production preview swatch");
    Verify(GetPixel(dc, 0, 0) == RGB(0, 0, 0), "production preview background");
    SelectObject(dc, old);
    DeleteObject(bitmap);
    DeleteDC(dc);
    picker.DestroyPreview();
    Verify(!IsWindow(window), "preview is destroyed");
    picker.CreatePreview();
    picker.DestroyPreview();
  }
};
}
int main() {
  try {
    Verify(PickerHex(RGB(0x12, 0x34, 0x56)) == "#123456", "hex channels");
    Verify(PickerHex(RGB(0, 0, 0)) == "#000000", "hex padding");
    Verify(PickerHex(RGB(255, 255, 255)) == "#ffffff", "hex lowercase");
    for (const RECT work : {RECT{-1920, -100, 0, 980}, RECT{0, 0, 1920, 1080}, RECT{1920, 0, 3840, 2160}}) {
      for (const POINT point : {POINT{work.left, work.top}, POINT{work.right - 1, work.bottom - 1},
                                POINT{(work.left + work.right) / 2, (work.top + work.bottom) / 2}}) {
        const auto rect = PickerPreviewBounds(point, work);
        Verify(rect.left >= work.left && rect.top >= work.top && rect.right <= work.right && rect.bottom <= work.bottom,
               "monitor bounds including negative coordinates");
        Verify(!PtInRect(&rect, point), "preview does not overlap cursor");
      }
    }
    bool finish;
    PickerInput held(true);
    Verify(!held.Mouse(WM_LBUTTONDOWN, finish) && !finish, "held initiating click ignored");
    Verify(!held.Mouse(WM_LBUTTONUP, finish) && !finish, "initiating release passes through");
    Verify(held.Mouse(WM_LBUTTONDOWN, finish) && !finish, "selection down suppressed");
    Verify(held.Mouse(WM_LBUTTONUP, finish) && finish, "selection up suppressed and completes");
    Verify(!held.Mouse(WM_LBUTTONDOWN, finish), "completed click does not retrigger");
    PickerInput escape(false);
    Verify(!escape.Keyboard(WM_KEYDOWN, 'A', finish), "unrelated key passes through");
    Verify(escape.Keyboard(WM_KEYDOWN, VK_ESCAPE, finish) && !finish, "escape down suppressed");
    Verify(escape.Keyboard(WM_KEYDOWN, VK_ESCAPE, finish) && !finish, "escape repeat suppressed");
    Verify(escape.Keyboard(WM_KEYUP, VK_ESCAPE, finish) && finish, "escape up suppressed and completes");
    ColorPickerPreviewTest::Run();
    return 0;
  } catch (const std::exception &error) {
    std::fprintf(stderr, "%s\n", error.what());
    return 1;
  }
}

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "obs-adapter.hpp"
#include "displays.hpp"
#include "preview-resources.hpp"

#include <windows.h>
#include <graphics/matrix4.h>
#include <graphics/vec4.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <deque>
#include <functional>
#include <future>
#include <filesystem>
#include <limits>
#include <map>
#include <mutex>
#include <thread>

namespace {
using Json = Displays::Json;
using Failure = Displays::Failure;

std::string Text(const Json &value) {
  if (!value.is_string())
    throw Failure("invalid_argument", "Expected a display string");
  auto result = value.get<std::string>();
  if (result.find('\0') != std::string::npos)
    throw Failure("invalid_argument", "NUL is not allowed");
  return result;
}

uint32_t Number(const Json &value) {
  if (!value.is_number_integer() || value.get<int64_t>() < 0 || value.get<uint64_t>() > UINT32_MAX)
    throw Failure("invalid_argument", "Expected uint32 display argument");
  return value.get<uint32_t>();
}

HWND Window(const Json &value) {
  const auto text = Text(value);
  if (text.empty() || text.find_first_not_of("0123456789") != std::string::npos)
    throw Failure("invalid_argument", "Expected decimal uint64 HWND");
  uint64_t address = 0;
  for (auto ch : text) {
    const auto digit = static_cast<uint64_t>(ch - '0');
    if (address > (UINT64_MAX - digit) / 10)
      throw Failure("invalid_argument", "HWND exceeds uint64");
    address = address * 10 + digit;
  }
  if (!address || address > std::numeric_limits<uintptr_t>::max())
    throw Failure("invalid_argument", "Invalid HWND width");
  auto hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(address));
  if (!IsWindow(hwnd))
    throw Failure("invalid_reference", "Parent HWND no longer exists");
  return hwnd;
}

vec4 Color(uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  vec4 result;
  vec4_set(&result, r / 255.0f, g / 255.0f, b / 255.0f, a / 255.0f);
  return result;
}

// A real message pump owns every child HWND. No detached resize/destruction work.
class WindowThread {
public:
  WindowThread() {
    std::promise<void> ready;
    auto started = ready.get_future();
    thread_ = std::thread([this, &ready] {
      MSG message{};
      PeekMessageW(&message, nullptr, WM_USER, WM_USER, PM_NOREMOVE);
      id_ = GetCurrentThreadId();
      SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
      ready.set_value();
      while (GetMessageW(&message, nullptr, 0, 0) > 0) {
        if (message.hwnd == nullptr && message.message == WM_APP) {
          std::deque<std::function<void()>> tasks;
          {
            std::lock_guard<std::mutex> lock(mutex_);
            tasks.swap(tasks_);
          }
          for (auto &task : tasks)
            task();
        } else {
          TranslateMessage(&message);
          DispatchMessageW(&message);
        }
      }
    });
    started.get();
  }
  ~WindowThread() {
    PostThreadMessageW(id_, WM_QUIT, 0, 0);
    thread_.join();
  }
  void Invoke(std::function<void()> function) {
    auto task = std::make_shared<std::packaged_task<void()>>(std::move(function));
    auto result = task->get_future();
    {
      std::lock_guard<std::mutex> lock(mutex_);
      tasks_.emplace_back([task] { (*task)(); });
      if (!PostThreadMessageW(id_, WM_APP, 0, 0)) {
        tasks_.pop_back();
        throw Failure("display_window_failed", "Cannot dispatch window operation");
      }
    }
    result.get();
  }

private:
  DWORD id_ = 0;
  std::thread thread_;
  std::mutex mutex_;
  std::deque<std::function<void()>> tasks_;
};

LRESULT CALLBACK WindowProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_NCHITTEST)
    return HTTRANSPARENT;
  if (message == WM_ERASEBKGND)
    return 1;
  return DefWindowProcW(window, message, wparam, lparam);
}

[[noreturn]] void WindowFailure(const char *operation, DWORD error, HWND parent = nullptr) {
  DWORD parentProcess = 0;
  if (parent)
    GetWindowThreadProcessId(parent, &parentProcess);
  const auto awareness = GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext());
  const auto parentAwareness = parent
                                   ? GetAwarenessFromDpiAwarenessContext(GetWindowDpiAwarenessContext(parent))
                                   : DPI_AWARENESS_INVALID;
  throw Failure("display_window_failed", std::string(operation) + " (Win32 error=" +
                                             std::to_string(error) + ", thread DPI=" + std::to_string(static_cast<int>(awareness)) +
                                             ", parent DPI=" + std::to_string(static_cast<int>(parentAwareness)) +
                                             ", parent PID=" + std::to_string(parentProcess) + ")");
}

class ParentDpiContext {
public:
  explicit ParentDpiContext(HWND parent) {
    const auto context = GetWindowDpiAwarenessContext(parent);
    if (!context)
      WindowFailure("Cannot query parent HWND DPI context", GetLastError(), parent);
    previous_ = SetThreadDpiAwarenessContext(context);
    if (!previous_)
      WindowFailure("Cannot adopt parent HWND DPI context", GetLastError(), parent);
  }
  ~ParentDpiContext() { SetThreadDpiAwarenessContext(previous_); }
  ParentDpiContext(const ParentDpiContext &) = delete;
  ParentDpiContext &operator=(const ParentDpiContext &) = delete;

private:
  DPI_AWARENESS_CONTEXT previous_ = nullptr;
};

void AddWindowStyle(HWND window, LONG_PTR flag) {
  SetLastError(0);
  const auto style = GetWindowLongPtrW(window, GWL_STYLE);
  if (!style && GetLastError())
    WindowFailure("Cannot read parent window style", GetLastError(), window);
  if (style & flag)
    return;
  SetLastError(0);
  if (!SetWindowLongPtrW(window, GWL_STYLE, style | flag) && GetLastError())
    WindowFailure("Cannot configure parent window clipping", GetLastError(), window);
}

void FixChromeClipping(HWND parent) {
  struct Context {
    std::exception_ptr error;
  } context;
  EnumChildWindows(parent, [](HWND child, LPARAM value) -> BOOL {
    auto& context = *reinterpret_cast<Context*>(value);
    wchar_t name[256]{};
    if (GetClassNameW(child, name, 256) && std::wstring(name).find(L"Intermediate D3D Window") != std::wstring::npos) {
      try { AddWindowStyle(child, WS_CLIPSIBLINGS); }
      catch (...) { context.error = std::current_exception(); return FALSE; }
    }
    return TRUE; }, reinterpret_cast<LPARAM>(&context));
  if (context.error)
    std::rethrow_exception(context.error);
  AddWindowStyle(parent, WS_CLIPCHILDREN);
}

void RegisterWindowClass() {
  static std::once_flag once;
  std::call_once(once, [] {
    WNDCLASSEXW value{};
    value.cbSize = sizeof(value);
    value.lpfnWndProc = WindowProc;
    value.hInstance = GetModuleHandleW(nullptr);
    value.lpszClassName = L"NAirObsBridgeDisplay";
    if (!RegisterClassExW(&value) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS)
      throw Failure("display_window_failed", "Cannot register preview window class");
  });
}

struct Assets {
  std::string directory;
  gs_texture_t *font = nullptr;
  gs_texture_t *night = nullptr;
  gs_texture_t *day = nullptr;
  std::atomic<bool> dayTheme{false};

  explicit Assets(std::string directory) : directory(std::move(directory)) {
    if (!bridge_preview::CompleteResources(std::filesystem::u8path(this->directory))) {
      wchar_t executable[32768]{};
      const auto length = GetModuleFileNameW(nullptr, executable, 32768);
      if (!length || length >= 32768)
        throw Failure("display_resource_failed", "Cannot locate preview resources");
      const auto bridgeResources = std::filesystem::path(executable).parent_path() / L"resources";
      this->directory = bridge_preview::ResourceDirectory(
                            std::filesystem::u8path(this->directory), bridgeResources)
                            .u8string();
    }
  }
  void Clear() {
    obs_enter_graphics();
    gs_texture_destroy(font);
    gs_texture_destroy(night);
    gs_texture_destroy(day);
    font = night = day = nullptr;
    obs_leave_graphics();
  }
  void Load() {
    if (font)
      return;
    auto path = [&](const char *name) { return (std::filesystem::u8path(directory) / name).u8string(); };
    const auto fontPath = path("roboto.png"), nightPath = path("overflow-night-mode.png"), dayPath = path("overflow-day-mode.png");
    obs_enter_graphics();
    font = gs_texture_create_from_file(fontPath.c_str());
    night = gs_texture_create_from_file(nightPath.c_str());
    day = gs_texture_create_from_file(dayPath.c_str());
    obs_leave_graphics();
    if (!font || !night || !day) {
      Clear();
      throw Failure("display_resource_failed", "Cannot load bridge preview PNG resources from " + directory +
                                                   " (roboto.png, overflow-night-mode.png, overflow-day-mode.png)");
    }
  }
};

struct Entry {
  WindowThread &windows;
  Assets &assets;
  bool rotation = false;
  HWND window = nullptr;
  obs_display_t *display = nullptr;
  obs_source_t *source = nullptr;
  bridge_obs::VideoInfo *canvas = nullptr;
  bridge_obs::VideoInfo *detachedCanvas = nullptr;
  bool sourceShowing = false;
  bool backstage = false;
  bool bottom = false;
  bool drawUI = true;
  bool guides = true;
  bridge_obs::RenderingMode mode = bridge_obs::OBS_MAIN_VIDEO_RENDERING;
  uint32_t width = 0, height = 0, padding = 10;
  int32_t x = 0, y = 0;
  vec4 paddingColor = Color(34, 34, 34, 255);
  vec4 cropColor = Color(26, 230, 168, 255);
  std::mutex mutex;

  Entry(WindowThread &windows, Assets &assets) : windows(windows), assets(assets) {}
  ~Entry() {
    try {
      Close();
    } catch (...) { /* Explicit destroy reports failures; unwinding must not terminate. */
    }
  }

  void Close() {
    // remove_draw_callback drains in-flight callbacks. Never hold Entry::mutex here.
    if (display) {
      obs_display_set_enabled(display, false);
      obs_display_remove_draw_callback(display, Draw, this);
      obs_display_destroy(display);
      display = nullptr;
    }
    if (source) {
      if (backstage)
        bridge_obs::DeactivateBackstage(source);
      if (sourceShowing)
        obs_source_dec_showing(source);
      obs_source_release(source);
      source = nullptr;
    }
    if (window) {
      windows.Invoke([this] {
        if (IsWindow(window)) {
          // DestroyWindow would otherwise synchronously send WM_PARENTNOTIFY to
          // Electron, whose main thread is waiting for this synchronous request.
          AddWindowStyleForDestruction();
          if (!DestroyWindow(window))
            WindowFailure("Cannot destroy preview child HWND", GetLastError(), GetParent(window));
        }
        window = nullptr;
      });
    }
  }

  void AddWindowStyleForDestruction() {
    SetLastError(0);
    const auto style = GetWindowLongPtrW(window, GWL_EXSTYLE);
    if (!style && GetLastError())
      WindowFailure("Cannot read preview child HWND extended style", GetLastError(), GetParent(window));
    if (!(style & WS_EX_NOPARENTNOTIFY)) {
      SetLastError(0);
      if (!SetWindowLongPtrW(window, GWL_EXSTYLE, style | WS_EX_NOPARENTNOTIFY) && GetLastError())
        WindowFailure("Cannot suppress preview parent notifications", GetLastError(), GetParent(window));
    }
  }

  struct Region {
    uint32_t sourceW, sourceH, width, height;
    int32_t x, y;
  };
  Region Preview(uint32_t cx, uint32_t cy) const {
    uint32_t sw = source ? obs_source_get_width(source) : 0;
    uint32_t sh = source ? obs_source_get_height(source) : 0;
    bridge_obs::VideoInfo info{};
    if (sw <= 1 || sh <= 1) {
      if (canvas) {
        sw = canvas->base_width;
        sh = canvas->base_height;
      } else if (bridge_obs::GetVideoInfo(&info)) {
        sw = info.base_width;
        sh = info.base_height;
      }
    }
    sw = std::max(1U, sw);
    sh = std::max(1U, sh);
    const auto ratio = static_cast<double>(sw) / sh;
    uint32_t pw, ph;
    if (static_cast<double>(cx) > static_cast<double>(cy) * ratio) {
      pw = static_cast<uint32_t>(cy * ratio);
      ph = cy;
    } else {
      pw = cx;
      ph = static_cast<uint32_t>(cx / ratio);
    }
    int32_t px = static_cast<int32_t>(cx / 2) - static_cast<int32_t>(pw / 2);
    int32_t py = static_cast<int32_t>(cy / 2) - static_cast<int32_t>(ph / 2);
    // OSN subtracts horizontal padding after letterboxing. Clamp, rather than
    // reproducing its unsigned underflow for hidden/tiny DOM regions.
    const auto horizontal = std::min(padding, pw / 2);
    const auto vertical = std::min(static_cast<uint64_t>(padding) * sh / sw, uint64_t(ph / 2));
    px += static_cast<int32_t>(horizontal);
    py += static_cast<int32_t>(vertical);
    pw -= horizontal * 2;
    ph -= static_cast<uint32_t>(vertical) * 2;
    return {sw, sh, pw, ph, px, py};
  }

  void Position() {
    windows.Invoke([this] {
      if (!IsWindow(window))
        throw Failure("invalid_reference", "Display HWND no longer exists");
      ParentDpiContext dpi(window);
      if (!SetWindowPos(window, bottom ? HWND_BOTTOM : HWND_TOP, x, y,
                        static_cast<int>(width), static_cast<int>(height), SWP_NOACTIVATE | SWP_NOCOPYBITS | (width && height ? SWP_SHOWWINDOW : SWP_HIDEWINDOW)))
        WindowFailure("Cannot position preview window", GetLastError(), GetParent(window));
    });
  }

  static void Shape(gs_effect_t *effect, const vec4 &color, gs_draw_mode mode,
                    const std::initializer_list<std::pair<float, float>> &points) {
    gs_effect_set_vec4(gs_effect_get_param_by_name(effect, "color"), &color);
    while (gs_effect_loop(effect, "Solid")) {
      gs_render_start(true);
      for (const auto &point : points)
        gs_vertex2f(point.first, point.second);
      gs_render_stop(mode);
      // gs_render_stop destroys its temporary VB without clearing the D3D11
      // current binding. Async source conversion may draw without loading a VB.
      gs_load_vertexbuffer(nullptr);
    }
  }

  struct Overlay {
    Entry *entry;
    Region region;
    gs_effect_t *effect;
    matrix4 parent;
    bool overflow = false;
    unsigned depth = 0;
  };

  static void Label(Overlay &overlay, float x, float y, uint32_t distance) {
    const auto text = std::to_string(distance) + " px";
    auto *effect = obs_get_base_effect(OBS_EFFECT_DEFAULT);
    gs_effect_set_bool(gs_effect_get_param_by_name(effect, "use_color_matrix"), false);
    gs_effect_set_texture(gs_effect_get_param_by_name(effect, "image"), overlay.entry->assets.font);
    while (gs_effect_loop(effect, "Draw")) {
      gs_render_start(true);
      for (size_t index = 0; index < text.size(); ++index) {
        const auto character = text[index];
        int cell = character >= '1' && character <= '9' ? character - '1' : character == '0' ? 9
                                                                        : character == 'p'   ? 10
                                                                        : character == 'x'   ? 11
                                                                                             : -1;
        if (cell < 0)
          continue;
        const float u = (cell % 4) * 0.25f, v = (cell / 4) * 0.25f;
        const float left = x + index * 8;
        const std::array<std::array<float, 4>, 6> vertices{{{{left, y, u, v}}, {{left + 8, y, u + 0.25f, v}}, {{left, y + 16, u, v + 0.25f}}, {{left + 8, y, u + 0.25f, v}}, {{left, y + 16, u, v + 0.25f}}, {{left + 8, y + 16, u + 0.25f, v + 0.25f}}}};
        for (const auto &vertex : vertices) {
          gs_texcoord(vertex[2], vertex[3], 0);
          gs_color(0xffa8e61a);
          gs_vertex2f(vertex[0], vertex[1]);
        }
      }
      gs_render_stop(GS_TRIS);
      gs_load_vertexbuffer(nullptr);
    }
  }

  static bool Selected(obs_scene_t *, obs_sceneitem_t *item, void *context) {
    auto &overlay = *static_cast<Overlay *>(context);
    if (obs_sceneitem_locked(item) ||
        (overlay.depth == 0 && bridge_obs::ItemCanvas(item) != overlay.entry->canvas))
      return true;
    if (obs_sceneitem_is_group(item) && overlay.depth < 64) {
      auto child = overlay;
      matrix4 group;
      obs_sceneitem_get_draw_transform(item, &group);
      matrix4_mul(&child.parent, &group, &overlay.parent);
      ++child.depth;
      obs_sceneitem_group_enum_items(item, Selected, &child);
    }
    auto *source = obs_sceneitem_get_source(item);
    if (!obs_sceneitem_selected(item) || !(obs_source_get_output_flags(source) & OBS_SOURCE_VIDEO) ||
        (!obs_source_get_width(source) && !obs_source_get_height(source)))
      return true;
    matrix4 local, transform, inverse;
    obs_sceneitem_get_box_transform(item, &local);
    matrix4_mul(&transform, &local, &overlay.parent);
    if (!matrix4_inv(&inverse, &transform))
      return true;
    std::array<vec3, 4> world{}, corners{};
    const std::array<std::pair<float, float>, 4> coordinates{{{0, 0}, {1, 0}, {1, 1}, {0, 1}}};
    for (size_t index = 0; index < corners.size(); ++index) {
      vec3 point;
      vec3_set(&point, coordinates[index].first, coordinates[index].second, 0);
      vec3_transform(&world[index], &point, &transform);
      if (!std::isfinite(world[index].x) || !std::isfinite(world[index].y))
        return true;
      corners[index] = world[index];
      corners[index].x = overlay.region.x + world[index].x * overlay.region.width / overlay.region.sourceW;
      corners[index].y = overlay.region.y + world[index].y * overlay.region.height / overlay.region.sourceH;
    }
    if (overlay.overflow) {
      auto *effect = obs_get_base_effect(OBS_EFFECT_REPEAT);
      auto *texture = overlay.entry->assets.dayTheme ? overlay.entry->assets.day : overlay.entry->assets.night;
      vec2 scale;
      vec2_set(&scale, std::hypot(transform.x.x, transform.x.y) / 96,
               std::hypot(transform.y.x, transform.y.y) / 96);
      gs_effect_set_texture(gs_effect_get_param_by_name(effect, "image"), texture);
      gs_effect_set_vec2(gs_effect_get_param_by_name(effect, "scale"), &scale);
      while (gs_effect_loop(effect, "Draw")) {
        gs_render_start(true);
        for (const auto index : {0, 1, 3, 2}) {
          gs_texcoord(coordinates[index].first, coordinates[index].second, 0);
          gs_vertex2f(corners[index].x, corners[index].y);
        }
        gs_render_stop(GS_TRISTRIP);
        gs_load_vertexbuffer(nullptr);
      }
      return true;
    }
    const auto color = Color(26, 230, 168, 255);
    obs_sceneitem_crop crop{};
    obs_sceneitem_get_crop(item, &crop);
    const std::array<bool, 4> cropped{{crop.top != 0, crop.right != 0, crop.bottom != 0, crop.left != 0}};
    vec3 center{};
    for (const auto &point : corners) {
      center.x += point.x / 4;
      center.y += point.y / 4;
    }
    for (size_t index = 0; index < corners.size(); ++index) {
      const auto &a = corners[index];
      const auto &b = corners[(index + 1) % 4];
      const float length = std::hypot(b.x - a.x, b.y - a.y);
      if (cropped[index] && length > 0) {
        const float nx = -(b.y - a.y) / length * 5, ny = (b.x - a.x) / length * 5;
        for (float offset = 0; offset < length; offset += 15) {
          const auto end = std::min(offset + 7.5f, length);
          const float x1 = a.x + (b.x - a.x) * offset / length, y1 = a.y + (b.y - a.y) * offset / length;
          const float x2 = a.x + (b.x - a.x) * end / length, y2 = a.y + (b.y - a.y) * end / length;
          Shape(overlay.effect, overlay.entry->cropColor, GS_TRISTRIP,
                {{x1, y1}, {x2, y2}, {x1 + nx, y1 + ny}, {x2 + nx, y2 + ny}});
        }
      } else
        Shape(overlay.effect, color, GS_LINES, {{a.x, a.y}, {b.x, b.y}});
      for (const auto fraction : {0.0f, 0.5f}) {
        const float x = a.x + (b.x - a.x) * fraction, y = a.y + (b.y - a.y) * fraction;
        Shape(overlay.effect, Color(255, 255, 255, 255), GS_TRISTRIP,
              {{x - 5, y - 5}, {x + 5, y - 5}, {x - 5, y + 5}, {x + 5, y + 5}});
        Shape(overlay.effect, Color(126, 126, 126, 255), GS_LINESTRIP,
              {{x - 5, y - 5}, {x + 5, y - 5}, {x + 5, y + 5}, {x - 5, y + 5}, {x - 5, y - 5}});
      }
      if (overlay.entry->guides) {
        const float x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        const float dx = x - center.x, dy = y - center.y;
        const float worldX = (world[index].x + world[(index + 1) % 4].x) / 2;
        const float worldY = (world[index].y + world[(index + 1) % 4].y) / 2;
        if (std::hypot(dx, dy) == 0)
          continue;
        // Fixed OSN chooses a cardinal outward ray; the 45-degree special case
        // biases the classification to avoid diagonal-edge ambiguity.
        const float rotation = obs_sceneitem_get_rot(item);
        const bool diagonal = rotation == 45 || rotation == 135 || rotation == 225 || rotation == 315;
        const float leftDot = -dx - (diagonal ? dy * 0.2f : 0);
        const float topDot = -dy + (diagonal ? dx * 0.2f : 0);
        float targetX = x, targetY = y, distance = 0;
        bool horizontal = std::abs(leftDot) >= std::abs(topDot);
        if (horizontal) {
          targetX = leftDot > 0 ? overlay.region.x : overlay.region.x + overlay.region.width;
          distance = leftDot > 0 ? worldX : overlay.region.sourceW - worldX;
        } else {
          targetY = topDot > 0 ? overlay.region.y : overlay.region.y + overlay.region.height;
          distance = topDot > 0 ? worldY : overlay.region.sourceH - worldY;
        }
        gs_rect clip{overlay.region.x, overlay.region.y, static_cast<int>(overlay.region.width),
                     static_cast<int>(overlay.region.height)};
        gs_set_scissor_rect(&clip);
        Shape(overlay.effect, color, GS_LINES, {{x, y}, {targetX, targetY}});
        gs_set_scissor_rect(nullptr);
        if (worldX >= 0 && worldX < overlay.region.sourceW && worldY >= 0 && worldY < overlay.region.sourceH &&
            distance > 0 && distance <= UINT32_MAX) {
          const auto labelDistance = static_cast<uint32_t>(distance);
          const float labelWidth = (std::to_string(labelDistance).size() + 3) * 8;
          if ((horizontal && std::abs(targetX - x) > 32) || (!horizontal && std::abs(targetY - y) > 32))
            Label(overlay, horizontal ? (x + targetX) / 2 - labelWidth / 2 : x + 15,
                  horizontal ? y - 16 : (y + targetY) / 2 - 8, labelDistance);
        }
      }
    }
    if (overlay.entry->rotation) {
      const float x = (corners[0].x + corners[1].x) / 2, y = (corners[0].y + corners[1].y) / 2;
      const float length = std::hypot(x - center.x, y - center.y);
      if (length > 0) {
        const float hx = x + (x - center.x) / length * 25, hy = y + (y - center.y) / length * 25;
        Shape(overlay.effect, color, GS_LINES, {{x, y}, {hx, hy}});
        for (int index = 0; index < 40; ++index) {
          const float a = index * 6.2831853f / 40, b = (index + 1) * 6.2831853f / 40;
          Shape(overlay.effect, color, GS_TRIS,
                {{hx, hy}, {hx + std::cos(a) * 7.5f, hy + std::sin(a) * 7.5f}, {hx + std::cos(b) * 7.5f, hy + std::sin(b) * 7.5f}});
        }
      }
    }
    return true;
  }

  static void Draw(void *context, uint32_t cx, uint32_t cy) {
    auto &entry = *static_cast<Entry *>(context);
    std::lock_guard<std::mutex> lock(entry.mutex);
    if (!cx || !cy || entry.detachedCanvas)
      return;
    const auto region = entry.Preview(cx, cy);
    gs_viewport_push();
    gs_projection_push();
    gs_matrix_push();
    gs_blend_state_push();
    const auto oldCanvas = bridge_obs::RenderingCanvas();
    const auto oldMode = bridge_obs::GetRenderingMode();
    if (entry.canvas)
      bridge_obs::SetRenderingCanvas(entry.canvas);
    gs_matrix_identity();
    gs_reset_blend_state();
    gs_clear(GS_CLEAR_COLOR, &entry.paddingColor, 1, 0);
    if (region.width && region.height) {
      obs_source_t *ui = nullptr;
      if (entry.drawUI) {
        ui = entry.source ? obs_source_get_ref(entry.source) : obs_get_output_source(0);
        if (ui && obs_source_get_type(ui) == OBS_SOURCE_TYPE_TRANSITION) {
          auto *active = obs_transition_get_active_source(ui);
          obs_source_release(ui);
          ui = active;
        }
      }
      auto *scene = ui ? obs_scene_from_source(ui) : nullptr;
      auto *solid = obs_get_base_effect(OBS_EFFECT_SOLID);
      Overlay overlay{&entry, region, solid};
      matrix4_identity(&overlay.parent);
      if (scene) {
        gs_set_viewport(0, 0, cx, cy);
        gs_ortho(0, static_cast<float>(cx), 0, static_cast<float>(cy), -100, 100);
        overlay.overflow = true;
        obs_scene_enum_items(scene, Selected, &overlay);
        overlay.overflow = false;
      }
      gs_set_viewport(region.x, region.y, region.width, region.height);
      gs_ortho(0, static_cast<float>(region.sourceW), 0, static_cast<float>(region.sourceH), -100, 100);
      Shape(solid, Color(0, 0, 0, 255), GS_TRISTRIP,
            {{0, 0}, {static_cast<float>(region.sourceW), 0}, {0, static_cast<float>(region.sourceH)}, {static_cast<float>(region.sourceW), static_cast<float>(region.sourceH)}});
      if (entry.source) {
        if (bridge_obs::MultipleRendering() && obs_source_get_type(entry.source) == OBS_SOURCE_TYPE_TRANSITION)
          bridge_obs::SetRenderingMode(entry.mode);
        obs_source_video_render(entry.source);
      } else {
        bridge_obs::RenderTexture(entry.canvas, entry.mode);
      }
      if (scene) {
        gs_set_viewport(0, 0, cx, cy);
        gs_ortho(0, static_cast<float>(cx), 0, static_cast<float>(cy), -100, 100);
        obs_scene_enum_items(scene, Selected, &overlay);
      }
      obs_source_release(ui);
    }
    bridge_obs::SetRenderingMode(oldMode);
    bridge_obs::SetRenderingCanvas(oldCanvas);
    gs_blend_state_pop();
    gs_matrix_pop();
    gs_projection_pop();
    gs_viewport_pop();
  }
};
} // namespace

struct Displays::Impl {
  WindowThread windows;
  Assets assets;
  std::map<std::string, std::unique_ptr<Entry>> entries;
  bool stopped = false;
  explicit Impl(std::string directory) : assets(std::move(directory)) {}
};

Displays::Displays(std::string resourceDirectory) : impl_(std::make_unique<Impl>(std::move(resourceDirectory))) {}
Displays::~Displays() {
  try {
    Stop();
  } catch (...) { /* Member destructors perform the final best-effort cleanup. */
  }
}

Displays::Json Displays::Operation(const std::string &operation, const Json &args, bridge_obs::VideoInfo *canvas) {
  if (impl_->stopped)
    throw Failure("session_closed", "Displays are stopped");
  if (operation == "display.setDayTheme") {
    if (!args.at(0).is_boolean())
      throw Failure("invalid_argument", "Expected boolean theme");
    impl_->assets.dayTheme.store(args.at(0).get<bool>());
    return nullptr;
  }
  if (operation == "display.create" || operation == "display.createSourcePreview") {
    const bool preview = operation == "display.createSourcePreview";
    const auto parent = Window(args.at(0));
    const auto key = Text(args.at(preview ? 2 : 1));
    if (impl_->entries.count(key))
      throw Failure("duplicate_key", "Duplicate key provided to createDisplay");
    if (!args.at(4).is_null() && !canvas)
      throw Failure("invalid_reference", "Video canvas no longer exists");
    if (!obs_get_video())
      throw Failure("not_initialized", "Video must be initialized before creating a display");
    impl_->assets.Load();
    auto entry = std::make_unique<Entry>(impl_->windows, impl_->assets);
    entry->canvas = canvas;
    entry->bottom = args.at(3).get<bool>();
    if (preview) {
      entry->source = obs_get_source_by_name(Text(args.at(1)).c_str());
      if (!entry->source)
        throw Failure("invalid_reference", "Preview source does not exist");
      bridge_obs::ValidateSourcePreview(entry->source);
      obs_source_inc_showing(entry->source);
      entry->sourceShowing = true;
      if (obs_source_get_type(entry->source) == OBS_SOURCE_TYPE_SCENE) {
        bridge_obs::ActivateBackstage(entry->source);
        entry->backstage = true;
      }
    } else {
      const auto mode = args.at(2).get<int32_t>();
      entry->mode = mode >= 0 && mode <= 2 ? static_cast<bridge_obs::RenderingMode>(mode) : bridge_obs::OBS_MAIN_VIDEO_RENDERING;
    }
    RegisterWindowClass();
    impl_->windows.Invoke([&] {
      if (!IsWindow(parent))
        throw Failure("invalid_reference", "Parent HWND no longer exists");
      ParentDpiContext dpi(parent);
      FixChromeClipping(parent);
      // Match OSN: a layered popup can be created without the Windows 8 child-layered
      // compatibility manifest, then attached to Electron's cross-process HWND.
      SetLastError(0);
      entry->window = CreateWindowExW(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_NOPARENTNOTIFY,
                                      L"NAirObsBridgeDisplay", L"N Air Preview", WS_POPUP | WS_CLIPSIBLINGS, 0, 0, 0, 0,
                                      nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
      if (!entry->window)
        WindowFailure("Cannot create preview popup HWND", GetLastError(), parent);
      if (!SetLayeredWindowAttributes(entry->window, 0, 255, LWA_ALPHA))
        WindowFailure("Cannot configure preview HWND transparency", GetLastError(), parent);
      SetLastError(0);
      if (!SetParent(entry->window, parent)) {
        const auto error = GetLastError();
        if (error)
          WindowFailure("Cannot attach preview HWND to parent", error, parent);
      }
      SetLastError(0);
      if (!SetWindowLongPtrW(entry->window, GWL_STYLE, WS_CHILD | WS_CLIPSIBLINGS) && GetLastError())
        WindowFailure("Cannot configure preview child HWND style", GetLastError(), parent);
      // GetParent reports the owner while WS_POPUP is still set, not the
      // parent assigned by SetParent. Validate after changing the window style.
      if (GetAncestor(entry->window, GA_PARENT) != parent || GetParent(entry->window) != parent)
        WindowFailure("Preview child HWND parent does not match", ERROR_INVALID_WINDOW_HANDLE, parent);
      if (!SetWindowPos(entry->window, nullptr, 0, 0, 0, 0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED))
        WindowFailure("Cannot apply preview child HWND style", GetLastError(), parent);
    });
    gs_init_data graphics{};
    graphics.window.hwnd = entry->window;
    graphics.cx = graphics.cy = 1;
    graphics.format = GS_BGRA;
    graphics.zsformat = GS_ZS_NONE;
    graphics.num_backbuffers = 1;
    entry->display = obs_display_create(&graphics, 0);
    if (!entry->display)
      throw Failure("display_create_failed", "Cannot create libobs display");
    obs_display_set_enabled(entry->display, false);
    obs_display_add_draw_callback(entry->display, Entry::Draw, entry.get());
    impl_->entries.emplace(key, std::move(entry));
    return nullptr;
  }
  const auto key = Text(args.at(0));
  auto found = impl_->entries.find(key);
  if (found == impl_->entries.end())
    throw Failure("invalid_reference", "Display key is not valid");
  auto &entry = *found->second;
  if (operation == "display.destroy") {
    entry.Close();
    impl_->entries.erase(found);
    return nullptr;
  }
  if (operation == "display.resize") {
    const auto width = Number(args.at(1)), height = Number(args.at(2));
    if (width > INT32_MAX || height > INT32_MAX)
      throw Failure("invalid_argument", "Display size exceeds Win32 range");
    {
      std::lock_guard<std::mutex> lock(entry.mutex);
      entry.width = width;
      entry.height = height;
    }
    entry.Position();
    obs_display_set_enabled(entry.display, !entry.detachedCanvas && width != 0 && height != 0);
    obs_display_resize(entry.display, std::max(1U, width), std::max(1U, height));
    return nullptr;
  }
  if (operation == "display.move") {
    entry.x = static_cast<int32_t>(Number(args.at(1)));
    entry.y = static_cast<int32_t>(Number(args.at(2)));
    entry.Position();
    return nullptr;
  }
  if (operation == "display.createIOSurface")
    throw Failure("not_implemented", "IOSurface is macOS-only");
  std::lock_guard<std::mutex> lock(entry.mutex);
  if (operation == "display.getPreviewOffset" || operation == "display.getPreviewSize") {
    const auto region = entry.Preview(entry.width, entry.height);
    if (operation == "display.getPreviewOffset")
      return {{"x", region.x}, {"y", region.y}};
    return {{"width", region.width}, {"height", region.height}};
  }
  if (operation == "display.setPaddingSize") {
    entry.padding = Number(args.at(1));
    return nullptr;
  }
  if (operation == "display.setPaddingColor" || operation == "display.setCropOutlineColor") {
    const auto r = static_cast<uint8_t>(Number(args.at(1))), g = static_cast<uint8_t>(Number(args.at(2)));
    const auto b = static_cast<uint8_t>(Number(args.at(3)));
    auto a = Number(args.at(4));
    // Preserve OSN server's unusual padding alpha conversion (default 255 -> 1).
    a = a == 0 ? 255 : operation == "display.setPaddingColor" ? a * 255U
                                                              : a;
    auto color = Color(r, g, b, static_cast<uint8_t>(a));
    if (operation == "display.setPaddingColor")
      entry.paddingColor = color;
    else
      entry.cropColor = color;
    return nullptr;
  }
  if (operation == "display.setShouldDrawUI") {
    entry.drawUI = args.at(1).get<bool>();
    return nullptr;
  }
  if (operation == "display.setDrawGuideLines") {
    entry.guides = args.at(1).get<bool>();
    return nullptr;
  }
  if (operation == "display.setDrawRotationHandle") {
    entry.rotation = args.at(1).get<bool>();
    return nullptr;
  }
  throw Failure("not_implemented", "Display operation is not implemented");
}

void Displays::DetachCanvas(bridge_obs::VideoInfo *canvas) {
  if (!canvas)
    return;
  for (auto &pair : impl_->entries) {
    auto &entry = *pair.second;
    std::lock_guard<std::mutex> lock(entry.mutex);
    if (entry.canvas == canvas) {
      entry.canvas = nullptr;
      entry.detachedCanvas = canvas;
      obs_display_set_enabled(entry.display, false);
    }
  }
}

void Displays::RestoreCanvas(bridge_obs::VideoInfo *canvas) {
  if (!canvas)
    return;
  for (auto &pair : impl_->entries) {
    auto &entry = *pair.second;
    std::lock_guard<std::mutex> lock(entry.mutex);
    if (entry.detachedCanvas == canvas) {
      entry.canvas = canvas;
      entry.detachedCanvas = nullptr;
      obs_display_set_enabled(entry.display, entry.width != 0 && entry.height != 0);
    }
  }
}

void Displays::Stop() {
  if (!impl_ || impl_->stopped)
    return;
  std::exception_ptr failure;
  for (auto item = impl_->entries.begin(); item != impl_->entries.end();) {
    try {
      item->second->Close();
      item = impl_->entries.erase(item);
    } catch (...) {
      if (!failure)
        failure = std::current_exception();
      ++item;
    }
  }
  if (failure)
    std::rethrow_exception(failure);
  impl_->stopped = true;
  if (impl_->assets.font || impl_->assets.night || impl_->assets.day)
    impl_->assets.Clear();
}

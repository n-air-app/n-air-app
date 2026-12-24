#include <windows.h>
#include <GL/gl.h>
#include <d3d11.h>
#include <wrl/client.h>
#include <obs.h>
#include <util/platform.h>
#include <SpoutLibrary.h>
#include <Processing.NDI.Lib.h>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

using Microsoft::WRL::ComPtr;
namespace {
void Check(bool value, const char *message) {
  if (!value)
    throw std::runtime_error(message);
}
void PublishProbeHandle(const std::string &name, HANDLE handle) {
  const auto mapping = OpenFileMappingA(FILE_MAP_ALL_ACCESS, FALSE, name.c_str());
  Check(mapping != nullptr, "Probe sender mapping missing");
  auto *view = static_cast<uint32_t *>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(uint32_t)));
  const auto mutex = OpenMutexA(SYNCHRONIZE | MUTEX_MODIFY_STATE, FALSE, (name + "_mutex").c_str());
  const bool locked = view && mutex && WaitForSingleObject(mutex, 1000) == WAIT_OBJECT_0;
  if (locked) {
    // First field of the pinned Spout SDK's SharedTextureInfo mapping.
    *view = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(handle));
    ReleaseMutex(mutex);
  }
  if (mutex)
    CloseHandle(mutex);
  if (view)
    UnmapViewOfFile(view);
  CloseHandle(mapping);
  Check(locked, "Probe sender mapping update failed");
}
struct TextureOpenFailures {
  log_handler_t previous = nullptr;
  void *previousParam = nullptr;
  std::atomic<unsigned> count{0};

  TextureOpenFailures() {
    base_get_log_handler(&previous, &previousParam);
    base_set_log_handler(Log, this);
  }

  ~TextureOpenFailures() { base_set_log_handler(previous, previousParam); }

  static void Log(int level, const char *message, va_list args, void *param) {
    auto &probe = *static_cast<TextureOpenFailures *>(param);
    if (level == LOG_ERROR) {
      char formatted[512];
      va_list copy;
      va_copy(copy, args);
      std::vsnprintf(formatted, sizeof(formatted), message, copy);
      va_end(copy);
      if (strstr(formatted, "Failed to open shared 2D texture"))
        probe.count.fetch_add(1);
    }
    if (probe.previous)
      probe.previous(level, message, args, probe.previousParam);
  }
};
struct Audio {
  std::atomic<unsigned> frames{0};
  std::atomic<bool> valid{true};
};
void Capture(void *param, obs_source_t *, const audio_data *audio, bool muted) {
  auto &capture = *static_cast<Audio *>(param);
  bool valid = !muted;
  for (int channel = 0; channel < 2; ++channel)
    for (uint32_t frame = 0; frame < audio->frames; ++frame)
      valid &= std::fabs(reinterpret_cast<const float *>(audio->data[channel])[frame] - 0.125f) < 0.001f;
  if (!valid)
    capture.valid.store(false);
  capture.frames.fetch_add(audio->frames);
}
std::array<uint8_t, 32 * 32 * 4> Image(obs_source_t *source) {
  std::array<uint8_t, 32 * 32 * 4> result{};
  obs_enter_graphics();
  auto *render = gs_texrender_create(GS_RGBA, GS_ZS_NONE);
  auto *stage = gs_stagesurface_create(32, 32, GS_RGBA);
  bool mapped = false;
  if (render && stage && gs_texrender_begin(render, 32, 32)) {
    vec4 black{};
    black.w = 1.0f;
    gs_clear(GS_CLEAR_COLOR, &black, 0.0f, 0);
    gs_ortho(0, 32, 0, 32, -100, 100);
    gs_blend_state_push();
    gs_blend_function(GS_BLEND_SRCALPHA, GS_BLEND_INVSRCALPHA);
    gs_matrix_push();
    const auto width = obs_source_get_width(source);
    const auto height = obs_source_get_height(source);
    if (width && height)
      gs_matrix_scale3f(32.0f / width, 32.0f / height, 1.0f);
    obs_source_video_render(source);
    gs_matrix_pop();
    gs_blend_state_pop();
    gs_texrender_end(render);
    gs_stage_texture(stage, gs_texrender_get_texture(render));
    uint8_t *bytes = nullptr;
    uint32_t stride = 0;
    if (gs_stagesurface_map(stage, &bytes, &stride)) {
      for (size_t row = 0; row < 32; ++row)
        memcpy(result.data() + row * 32 * 4, bytes + row * stride, 32 * 4);
      gs_stagesurface_unmap(stage);
      mapped = true;
    }
  }
  gs_stagesurface_destroy(stage);
  gs_texrender_destroy(render);
  obs_leave_graphics();
  Check(mapped, "Source graphics readback failed");
  return result;
}
std::array<uint8_t, 4> Pixel(obs_source_t *source) {
  const auto image = Image(source);
  const auto offset = (16 * 32 + 16) * 4;
  return {image[offset], image[offset + 1], image[offset + 2], image[offset + 3]};
}
template <typename Predicate>
void Wait(Predicate predicate, const char *message) {
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
  while (!predicate()) {
    Check(std::chrono::steady_clock::now() < deadline, message);
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
  }
}
}
int wmain(int argc, wchar_t **wideArgv) {
  if (argc != 3 && argc != 4)
    return 1;
  std::vector<std::string> argv;
  for (int index = 0; index < argc; ++index) {
    const int size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, wideArgv[index], -1, nullptr, 0, nullptr, nullptr);
    if (!size)
      return 1;
    std::string value(size, '\0');
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, wideArgv[index], -1, value.data(), size, nullptr, nullptr))
      return 1;
    value.pop_back();
    argv.push_back(std::move(value));
  }
  const bool camera = std::string(argv[2]) == "spout-camera";
  if (!camera && argv[2] != "spout" && argv[2] != "ndi") {
    std::cerr << "Unknown media fixture mode\n";
    return 1;
  }
  const bool spout = camera || std::string(argv[2]) == "spout";
  if (camera && argc != 4)
    return 1;
  const auto runtime = std::filesystem::u8path(argv[1]);
  const auto root = runtime.parent_path().parent_path();
  obs_source_t *source = nullptr;
  obs_source_t *cameraSource = nullptr;
  SPOUTHANDLE sender = nullptr;
  HMODULE ndiModule = nullptr;
  const NDIlib_v5 *ndi = nullptr;
  NDIlib_send_instance_t ndiSender = nullptr;
  std::atomic<bool> sending{false};
  std::thread sendThread;
  Audio audio;
  TextureOpenFailures textureOpenFailures;
  bool started = false;
  bool audioCapture = false;
  HWND glWindow = nullptr;
  HDC glDC = nullptr;
  HGLRC glContext = nullptr;
  auto cleanup = [&] {
    sending.store(false);
    if (sendThread.joinable())
      sendThread.join();
    if (ndiSender)
      ndi->send_destroy(ndiSender);
    ndiSender = nullptr;
    if (started) {
      if (audioCapture)
        obs_source_remove_audio_capture_callback(source, Capture, &audio);
      obs_set_output_source(0, nullptr);
      obs_source_release(source);
      if (cameraSource) {
        obs_source_dec_showing(cameraSource);
        obs_source_dec_active(cameraSource);
        obs_source_release(cameraSource);
        cameraSource = nullptr;
      }
      source = nullptr;
      while (obs_wait_for_destroy_queue()) {
      }
      obs_shutdown();
      started = false;
    }
    if (sender) {
      sender->ReleaseSender();
      sender->Release();
      sender = nullptr;
    }
    if (glContext) {
      wglMakeCurrent(nullptr, nullptr);
      wglDeleteContext(glContext);
      glContext = nullptr;
    }
    if (glDC) {
      ReleaseDC(glWindow, glDC);
      glDC = nullptr;
    }
    if (glWindow) {
      DestroyWindow(glWindow);
      glWindow = nullptr;
    }
    if (ndi) {
      ndi->destroy();
      ndi = nullptr;
    }
    if (ndiModule) {
      FreeLibrary(ndiModule);
      ndiModule = nullptr;
    }
  };
  try {
    Check(obs_startup("en-US", nullptr, nullptr), "OBS startup failed");
    started = true;
    obs_audio_info ai{};
    ai.samples_per_sec = 48000;
    ai.speakers = SPEAKERS_STEREO;
    Check(obs_reset_audio(&ai), "Audio setup failed");
    const auto data = (root / "data" / "libobs").generic_u8string() + '/';
    obs_add_data_path(data.c_str());
    const auto graphics = (runtime / "libobs-d3d11.dll").generic_u8string();
    obs_video_info video{};
    video.graphics_module = graphics.c_str();
    video.fps_num = 30;
    video.fps_den = 1;
    video.base_width = video.output_width = 32;
    video.base_height = video.output_height = 32;
    video.output_format = VIDEO_FORMAT_NV12;
    video.colorspace = VIDEO_CS_709;
    video.range = VIDEO_RANGE_PARTIAL;
    video.gpu_conversion = true;
    video.scale_type = OBS_SCALE_BICUBIC;
    Check(obs_reset_video(&video) == OBS_VIDEO_SUCCESS, "Video setup failed");
    const std::string moduleName = spout ? "win-spout" : "obs-ndi";
    const auto binary = (root / "obs-plugins" / "64bit" / (moduleName + ".dll")).generic_u8string();
    const auto moduleData = (root / "data" / "obs-plugins" / moduleName).generic_u8string();
    obs_module_t *module = nullptr;
    Check(obs_open_module(&module, binary.c_str(), moduleData.c_str()) == MODULE_SUCCESS && obs_init_module(module), "Plugin load failed");
    const std::string name = "nair-synthetic-" + std::to_string(GetCurrentProcessId());
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11Texture2D> texture;
    std::array<uint32_t, 32 * 32> pixels;
    if (spout) {
      glWindow = CreateWindowExW(0, L"STATIC", L"N Air synthetic Spout fixture", WS_POPUP, 0, 0, 32, 32, nullptr, nullptr, nullptr, nullptr);
      Check(glWindow != nullptr, "Hidden OpenGL fixture window failed");
      glDC = GetDC(glWindow);
      PIXELFORMATDESCRIPTOR format{};
      format.nSize = sizeof(format);
      format.nVersion = 1;
      format.dwFlags = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER;
      format.iPixelType = PFD_TYPE_RGBA;
      format.cColorBits = 32;
      const int index = ChoosePixelFormat(glDC, &format);
      Check(index && SetPixelFormat(glDC, index, &format), "OpenGL pixel format failed");
      glContext = wglCreateContext(glDC);
      Check(glContext && wglMakeCurrent(glDC, glContext), "OpenGL fixture context failed");
      sender = GetSpout();
      Check(sender && sender->OpenDirectX11(), "Spout D3D11 setup failed");
      Check(sender->CreateSender(name.c_str(), 32, 32, DXGI_FORMAT_B8G8R8A8_UNORM), "Spout sender failed");
      device = static_cast<ID3D11Device *>(sender->GetDX11Device());
      device->GetImmediateContext(&context);
      Check(SUCCEEDED(device->OpenSharedResource(sender->GetSenderHandle(), IID_PPV_ARGS(&texture))), "Spout shared texture failed");
      pixels.fill(0x80ff0000);
      context->UpdateSubresource(texture.Get(), 0, nullptr, pixels.data(), 32 * 4, 0);
      context->Flush();
    } else {
      std::array<wchar_t, 32768> directory{};
      const auto length = GetEnvironmentVariableW(L"NDI_RUNTIME_DIR_V5", directory.data(), static_cast<DWORD>(directory.size()));
      Check(length > 0 && length < directory.size(), "External NDI runtime directory required");
      const auto library = std::filesystem::path(directory.data()) / "Processing.NDI.Lib.x64.dll";
      ndiModule = LoadLibraryExW(library.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
      Check(ndiModule != nullptr, "NDI fixture runtime load failed");
      auto load = reinterpret_cast<const NDIlib_v5 *(*)(void)>(GetProcAddress(ndiModule, "NDIlib_v5_load"));
      Check(load && (ndi = load()) && ndi->initialize(), "NDI fixture initialization failed");
      NDIlib_send_create_t create{};
      create.p_ndi_name = name.c_str();
      create.clock_video = false;
      create.clock_audio = false;
      ndiSender = ndi->send_create(&create);
      Check(ndiSender != nullptr, "NDI sender failed");
    }
    auto *settings = obs_data_create();
    if (spout) {
      obs_data_set_string(settings, "spoutsenders", name.c_str());
      obs_data_set_int(settings, "tickspeedlimit", 0);
      obs_data_set_int(settings, "compositemode", 3);
    } else {
      const auto *identity = ndi->send_get_source_name(ndiSender);
      Check(identity && identity->p_ndi_name, "NDI sender identity missing");
      obs_data_set_string(settings, "ndi_source_name", identity->p_ndi_name);
      obs_data_set_bool(settings, "ndi_framesync", false);
    }
    source = obs_source_create(spout ? "spout_capture" : "ndi_source", name.c_str(), settings, nullptr);
    obs_data_release(settings);
    Check(source != nullptr, "Receiver creation failed");
    obs_set_output_source(0, source);
    if (camera) {
      const auto cameraBinary = (root / "obs-plugins" / "64bit" / "win-dshow.dll").generic_u8string();
      const auto cameraData = (root / "data" / "obs-plugins" / "win-dshow").generic_u8string();
      obs_module_t *cameraModule = nullptr;
      Check(obs_open_module(&cameraModule, cameraBinary.c_str(), cameraData.c_str()) == MODULE_SUCCESS && obs_init_module(cameraModule), "Camera plugin load failed");
      auto *cameraSettings = obs_data_create();
      obs_data_set_string(cameraSettings, "video_device_id", argv[3].c_str());
      obs_data_set_bool(cameraSettings, "active", true);
      cameraSource = obs_source_create("dshow_input", "authorized-camera", cameraSettings, nullptr);
      obs_data_release(cameraSettings);
      Check(cameraSource != nullptr, "Camera creation failed");
      obs_source_inc_active(cameraSource);
      obs_source_inc_showing(cameraSource);
      Wait([&] { Image(cameraSource); return obs_source_get_width(cameraSource) > 0 && obs_source_get_height(cameraSource) > 0; }, "Camera dimensions unavailable");
      auto *opaque = obs_data_create();
      obs_data_set_int(opaque, "compositemode", 1);
      obs_source_update(source, opaque);
      obs_data_release(opaque);
      std::array<uint8_t, 32 * 32 * 4> previous{};
      uint64_t brightness = 0;
      uint64_t change = 0;
      for (unsigned iteration = 0; iteration < 120; ++iteration) {
        const auto captured = Image(cameraSource);
        for (size_t index = 0; index < pixels.size(); ++index) {
          const size_t offset = index * 4;
          pixels[index] = 0xff000000u | (uint32_t(captured[offset]) << 16) | (uint32_t(captured[offset + 1]) << 8) | captured[offset + 2];
          for (size_t channel = 0; channel < 3; ++channel) {
            brightness += captured[offset + channel];
            if (iteration)
              change += abs(int(captured[offset + channel]) - int(previous[offset + channel]));
          }
        }
        context->UpdateSubresource(texture.Get(), 0, nullptr, pixels.data(), 32 * 4, 0);
        context->Flush();
        Wait([&] {
          const auto received = Image(source);
          for (size_t offset = 0; offset < received.size(); offset += 4)
            for (size_t channel = 0; channel < 3; ++channel)
              if (abs(int(received[offset + channel]) - int(captured[offset + channel])) > 2)
                return false;
          return true;
        },
             "Camera pixels differ after Spout reception");
        previous = captured;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
      }
      Check(brightness > 120 * 32 * 32 * 3, "Camera capture is black");
      Check(change > 119 * 32 * 32 * 3 / 20, "Camera capture did not change");
      cleanup();
      std::cout << "Spout real camera: 120 frames verified; no images retained\n";
      return 0;
    }
    if (!spout) {
      obs_source_add_audio_capture_callback(source, Capture, &audio);
      audioCapture = true;
      sending.store(true);
      sendThread = std::thread([&] {
        std::array<uint32_t, 32 * 32> image;
        image.fill(0xff00ff00);
        std::array<float, 960 * 2> pcm;
        pcm.fill(0.125f);
        NDIlib_video_frame_v2_t frame{};
        frame.xres = frame.yres = 32;
        frame.FourCC = NDIlib_FourCC_type_BGRA;
        frame.frame_rate_N = 50;
        frame.frame_rate_D = 1;
        frame.picture_aspect_ratio = 1;
        frame.frame_format_type = NDIlib_frame_format_type_progressive;
        frame.p_data = reinterpret_cast<uint8_t *>(image.data());
        frame.line_stride_in_bytes = 32 * 4;
        frame.timecode = NDIlib_send_timecode_synthesize;
        NDIlib_audio_frame_v2_t sound{};
        sound.sample_rate = 48000;
        sound.no_channels = 2;
        sound.no_samples = 960;
        sound.p_data = pcm.data();
        sound.channel_stride_in_bytes = 960 * sizeof(float);
        sound.timecode = NDIlib_send_timecode_synthesize;
        while (sending.load()) {
          ndi->send_send_video_v2(ndiSender, &frame);
          ndi->send_send_audio_v2(ndiSender, &sound);
          std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
      });
    }
    Wait([&] { auto p = Pixel(source); return spout ? p[0] > 110 && p[0] < 145 && p[1] < 10 : p[1] > 230 && p[0] < 20; }, "Received synthetic pixels differ");
    Check(obs_source_get_width(source) == 32 && obs_source_get_height(source) == 32, "Received dimensions differ");
    if (spout) {
      auto *update = obs_data_create();
      obs_data_set_int(update, "compositemode", 1);
      obs_source_update(source, update);
      obs_data_release(update);
      Wait([&] { return Pixel(source)[0] > 240; }, "Opaque composite pixels differ");
      const auto originalHandle = sender->GetSenderHandle();
      D3D11_TEXTURE2D_DESC sharedDesc{};
      texture->GetDesc(&sharedDesc);
      ComPtr<ID3D11Texture2D> replacement;
      Check(SUCCEEDED(device->CreateTexture2D(&sharedDesc, nullptr, &replacement)), "Replacement texture creation failed");
      ComPtr<IDXGIResource> sharedResource;
      HANDLE replacementHandle = nullptr;
      Check(SUCCEEDED(replacement.As(&sharedResource)) && SUCCEEDED(sharedResource->GetSharedHandle(&replacementHandle)) &&
                replacementHandle && replacementHandle != originalHandle,
            "Replacement handle missing or unchanged");
      pixels.fill(0xff00ff00);
      context->UpdateSubresource(replacement.Get(), 0, nullptr, pixels.data(), 32 * 4, 0);
      context->Flush();
      const auto green = [](auto p) { return p[1] > 240 && p[0] < 10; };
      PublishProbeHandle(name, replacementHandle);
      Wait([&] { return green(Pixel(source)); }, "Spout did not reopen a changed handle without disconnecting");

      obs_set_output_source(0, nullptr);
      obs_source_release(source);
      PublishProbeHandle(name, nullptr);
      const auto initialFailures = textureOpenFailures.count.load();
      auto *retrySettings = obs_data_create();
      obs_data_set_string(retrySettings, "spoutsenders", name.c_str());
      obs_data_set_int(retrySettings, "tickspeedlimit", 0);
      obs_data_set_int(retrySettings, "compositemode", 1);
      source = obs_source_create("spout_capture", "nair-synthetic-spout-retry", retrySettings, nullptr);
      obs_data_release(retrySettings);
      Check(source != nullptr, "Spout retry receiver creation failed");
      obs_set_output_source(0, source);
      Wait([&] { return textureOpenFailures.count.load() > initialFailures; }, "Spout initial texture open did not fail");
      const auto failuresBefore = textureOpenFailures.count.load();
      std::this_thread::sleep_for(std::chrono::milliseconds(700));
      const auto retries = textureOpenFailures.count.load() - failuresBefore;
      Check(retries <= 4, "Spout retried a failed texture open too often");
      Wait([&] { return textureOpenFailures.count.load() > failuresBefore; }, "Spout did not retry an unchanged invalid handle");
      const auto recoveredRed = [](auto p) { return p[0] > 240 && p[1] < 10; };
      PublishProbeHandle(name, originalHandle);
      Wait([&] { return recoveredRed(Pixel(source)); }, "Spout did not recover after a texture open failure");

      texture.Reset();
      sender->ReleaseSender();
      Wait([&] { auto p = Pixel(source); return p[0] < 10 && p[1] < 10; }, "Disconnected Spout retained pixels");
      Check(sender->CreateSender(name.c_str(), 32, 32, DXGI_FORMAT_B8G8R8A8_UNORM), "Spout reconnect sender failed");
      Check(SUCCEEDED(device->OpenSharedResource(sender->GetSenderHandle(), IID_PPV_ARGS(&texture))), "Reconnected texture failed");
      pixels.fill(0xff00ff00);
      context->UpdateSubresource(texture.Get(), 0, nullptr, pixels.data(), 32 * 4, 0);
      context->Flush();
      Wait([&] { auto p = Pixel(source); return p[1] > 240 && p[0] < 10; }, "Spout reconnect pixels differ");
    } else {
      Wait([&] { return audio.frames.load() >= 4800; }, "NDI audio not received");
      Check(audio.valid.load(), "NDI PCM samples differ");
    }
    cleanup();
    std::cout << moduleName << " synthetic media verified\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    cleanup();
    return 1;
  }
}

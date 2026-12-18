#include "qt-host.hpp"
#include <windows.h>
#include <obs.h>
#include <util/platform.h>
#include <array>
#include <cmath>
#include <iostream>
#include <stdexcept>

namespace
{
  void Check(bool value, const char *message)
  {
    if (!value)
      throw std::runtime_error(message);
  }
  void *Create(obs_data_t *, obs_source_t *source) { return source; }
  const char *Name(void *) { return "Owned audio fixture"; }
  struct Captured
  {
    unsigned frames = 0;
    bool valid = true;
  };
  void Capture(void *param, obs_source_t *, const audio_data *audio, bool muted)
  {
    auto &captured = *static_cast<Captured *>(param);
    captured.frames += audio->frames;
    captured.valid &= !muted;
    for (int channel = 0; channel < 2; ++channel)
      for (uint32_t frame = 0; frame < audio->frames; ++frame)
        captured.valid &= std::fabs(reinterpret_cast<const float *>(audio->data[channel])[frame] - 0.125f) < 0.00001f;
  }
}
int main(int argc, char **argv)
{
  if (argc != 3)
    return 1;
  bridge_qt::Host qt;
  bool started = false;
  bool videoReady = false;
  obs_source_t *source = nullptr;
  obs_source_t *filter = nullptr;
  HMODULE fixture = nullptr;
  Captured captured;
  bool capturing = false;
  auto drain = [&]
  {
    if (videoReady)
    {
      while (obs_wait_for_destroy_queue())
      {
      }
    }
    else
    {
      obs_queue_task(OBS_TASK_DESTROY, [](void *) {}, nullptr, true);
    }
    bridge_qt::Pump();
  };
  auto cleanup = [&]
  {
    if (capturing && source)
      obs_source_remove_audio_capture_callback(source, Capture, &captured);
    capturing = false;
    if (source && filter)
      obs_source_filter_remove(source, filter);
    obs_source_release(filter);
    filter = nullptr;
    obs_source_release(source);
    source = nullptr;
    if (started)
    {
      drain();
      obs_shutdown();
      started = false;
    }
    if (fixture)
    {
      FreeLibrary(fixture);
      fixture = nullptr;
    }
  };
  try
  {
    const auto runtime = std::filesystem::u8path(argv[1]);
    const auto root = runtime.parent_path().parent_path();
    qt.Initialize(runtime);
    fixture = LoadLibraryW(std::filesystem::u8path(argv[2]).c_str());
    Check(fixture != nullptr, "Cannot load owned fixture for counters");
    const auto counter = reinterpret_cast<long (*)(int)>(GetProcAddress(fixture, "VstFixtureCounter"));
    Check(counter != nullptr, "Missing owned fixture counter export");
    Check(obs_startup("en-US", nullptr, nullptr), "OBS startup failed");
    started = true;
    obs_audio_info audio{};
    audio.samples_per_sec = 48000;
    audio.speakers = SPEAKERS_STEREO;
    Check(obs_reset_audio(&audio), "OBS audio setup failed");
    const auto libobsData = (root / "data" / "libobs").generic_u8string() + '/';
    obs_add_data_path(libobsData.c_str());
    const auto graphicsModule = (runtime / "libobs-d3d11.dll").generic_u8string();
    obs_video_info video{};
    video.graphics_module = graphicsModule.c_str();
    video.fps_num = 30;
    video.fps_den = 1;
    video.base_width = video.output_width = 32;
    video.base_height = video.output_height = 32;
    video.output_format = VIDEO_FORMAT_NV12;
    video.colorspace = VIDEO_CS_709;
    video.range = VIDEO_RANGE_PARTIAL;
    video.gpu_conversion = true;
    video.scale_type = OBS_SCALE_BICUBIC;
    Check(obs_reset_video(&video) == OBS_VIDEO_SUCCESS, "OBS D3D11 video setup failed");
    videoReady = true;
    obs_module_t *module = nullptr;
    const auto binary = (root / "obs-plugins" / "64bit" / "obs-vst.dll").generic_u8string();
    const auto data = (root / "data" / "obs-plugins" / "obs-vst").generic_u8string();
    Check(obs_open_module(&module, binary.c_str(), data.c_str()) == MODULE_SUCCESS && obs_init_module(module), "Real official VST module failed");
    obs_source_info info{};
    info.id = "nair_owned_audio_fixture";
    info.type = OBS_SOURCE_TYPE_INPUT;
    info.output_flags = OBS_SOURCE_AUDIO;
    info.get_name = Name;
    info.create = Create;
    info.destroy = [](void *) {};
    obs_register_source(&info);
    source = obs_source_create(info.id, "owned parent", nullptr, nullptr);
    Check(source != nullptr, "Owned audio parent failed");
    auto *settings = obs_data_create();
    obs_data_set_string(settings, "plugin_path", argv[2]);
    filter = obs_source_create("vst_filter", "owned gain", settings, nullptr);
    obs_data_release(settings);
    Check(filter != nullptr && counter(0) == 1, "Real VST effect did not open");
    obs_source_filter_add(source, filter);
    obs_source_add_audio_capture_callback(source, Capture, &captured);
    capturing = true;
    std::array<float, 1024> samples;
    samples.fill(0.5f);
    obs_source_audio input{};
    input.frames = static_cast<uint32_t>(samples.size());
    input.speakers = SPEAKERS_STEREO;
    input.format = AUDIO_FORMAT_FLOAT_PLANAR;
    input.samples_per_sec = 48000;
    input.timestamp = os_gettime_ns();
    input.data[0] = input.data[1] = reinterpret_cast<const uint8_t *>(samples.data());
    obs_source_output_audio(source, &input);
    Check(captured.frames == samples.size() && captured.valid, "VST did not produce deterministic quarter-gain PCM");
    Check(counter(2) == 2 && counter(3) == 2048, "Real VST DSP block counts differ");
    obs_source_remove_audio_capture_callback(source, Capture, &captured);
    capturing = false;
    obs_source_filter_remove(source, filter);
    obs_source_release(filter);
    filter = nullptr;
    obs_source_release(source);
    source = nullptr;
    drain();
    Check(counter(1) == 1 && counter(4) == 0, "VST close missing or plugin lifecycle escaped owning thread");
    Check(counter(5) == 1 && counter(6) == 1, "VST mains activation/deactivation differ");
    cleanup();
    return 0;
  }
  catch (const std::exception &error)
  {
    std::cerr << error.what() << '\n';
    cleanup();
    return 1;
  }
}
#include "obs-adapter.hpp"
#include "outputs.hpp"
#include <util/platform.h>
#include <util/bmem.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <condition_variable>
#include <chrono>
#include <cstring>
#include <cmath>
#include <cstdio>
#include <deque>
#include <filesystem>
#include <map>
#include <mutex>
#include <thread>
#include <vector>

namespace {
using Json = Outputs::Json;
using Failure = Outputs::Failure;
using Data = std::unique_ptr<obs_data_t, decltype(&obs_data_release)>;
Data Settings(const Json& value) {
  if (!value.is_object()) throw Failure("invalid_argument", "Expected output settings object");
  Data data(obs_data_create_from_json(value.dump().c_str()), obs_data_release);
  if (!data) throw Failure("invalid_argument", "Cannot deserialize output settings");
  return data;
}
std::string Text(const Json& value) {
  if (!value.is_string()) throw Failure("invalid_argument", "Expected string");
  auto text = value.get<std::string>();
  if (text.find('\0') != std::string::npos) throw Failure("invalid_argument", "NUL is not allowed");
  return text;
}
int Index(const Json& value) {
  if (!value.is_number_integer()) throw Failure("invalid_argument", "Expected stream index");
  const auto index = value.get<int>();
  if (index != 0 && index != 1) throw Failure("invalid_argument", "Invalid stream index");
  return index;
}
std::string EncoderId(const std::string& id) {
  static const std::map<std::string, std::string> aliases{
    {"x264", "obs_x264"}, {"x264_lowcpu", "obs_x264"}, {"qsv", "obs_qsv11"},
    {"qsv_av1", "obs_qsv11_av1"}, {"nvenc", "ffmpeg_nvenc"}, {"nvenc_hevc", "jim_hevc_nvenc"}, {"nvenc_av1", "jim_av1_nvenc"},
    {"amd", "h264_texture_amf"}, {"amd_hevc", "h265_texture_amf"}, {"amd_av1", "av1_texture_amf"},
    {"aac", "ffmpeg_aac"}, {"opus", "ffmpeg_opus"}};
  const auto it = aliases.find(id);
  return it == aliases.end() ? id : it->second;
}
}

struct Outputs::Impl {
  struct Entry;
  struct Signal {
    Entry* entry;
    const char* name;
  };
  struct Entry {
    Impl* owner;
    std::string type;
    int index;
    obs_output_t* output = nullptr;
    uint64_t generation = 0;
    uint64_t startedAt = 0;
    obs_service_t* service = nullptr;
    obs_encoder_t* video = nullptr;
    bridge_obs::VideoInfo* canvas = nullptr;
    bool usesStreamEncoder = false;
    std::string filePath;
    std::vector<obs_encoder_t*> audio;
    std::vector<Signal> signals;
    std::atomic<bool> pending{false};
    std::atomic<bool> saving{false};
    // writing_error precedes plugin pipe cleanup; only get_last_file/wrote
    // proves the mux thread has left its writing phase.
    std::atomic<bool> saveNeedsDrain{false};
    ~Entry() {
      if (output) {
        if (obs_output_active(output)) obs_output_force_stop(output);
        auto* handler = obs_output_get_signal_handler(output);
        for (auto& signal : signals)
          signal_handler_disconnect(handler, signal.name, Callback, &signal);
        obs_output_release(output);
      }
      for (auto* encoder : audio) obs_encoder_release(encoder);
      if (video) obs_encoder_release(video);
      if (service) obs_service_release(service);
    }
  };
  std::string session;
  Publisher publisher;
  config_t* basic = nullptr;
  config_t* global = nullptr;
  std::array<Json, 2> services{Json::object(), Json::object()};
  std::array<obs_service_t*, 2> serviceObjects{};
  Json streamSettings = Json::object(), recordSettings = Json::object();
  bool encoderSettingsSupplied = false;
  std::array<bridge_obs::VideoInfo*, 2> canvases{};
  std::array<std::unique_ptr<Entry>, 4> entries;
  uint64_t nextGeneration = 0;
  std::mutex mutex;
  std::condition_variable wake;
  std::deque<Json> events;
  bool stopped = false;
  bool shutdownTimedOut = false;
  bool subscribed = false;
  std::atomic<bool> failed{false};
  std::atomic<bool> exited{false};
  std::thread worker;

  Impl(std::string session, Publisher publisher)
      : session(std::move(session)), publisher(std::move(publisher)), worker([this] { Publish(); }) {}
  ~Impl() = default;
  void Check() const {
    if (stopped) throw Failure("session_closed", "Outputs are stopped");
    if (failed.load()) throw Failure("output_events_failed", "Output event delivery failed");
  }
  std::string String(const char* section, const char* name, const char* fallback = "") const {
    const auto* value = config_get_string(basic, section, name);
    return value && *value ? value : fallback;
  }
  int Number(const char* section, const char* name, int fallback) const {
    return config_has_user_value(basic, section, name) || config_has_default_value(basic, section, name)
      ? static_cast<int>(config_get_int(basic, section, name)) : fallback;
  }
  bool Bool(const char* section, const char* name) const { return config_get_bool(basic, section, name); }
  bool Saving(Entry& entry) const {
    if (entry.saving.load()) return true;
    if (!entry.saveNeedsDrain.load()) return false;
    calldata_t data;
    calldata_init(&data);
    const bool called = proc_handler_call(obs_output_get_proc_handler(entry.output), "get_last_file", &data);
    const auto* path = calldata_string(&data, "path");
    const bool finished = called && path && *path;
    calldata_free(&data);
    if (finished) entry.saveNeedsDrain.store(false);
    return !finished;
  }
  bool Active(Entry& entry) const {
    return entry.pending.load() || Saving(entry) || (entry.output && obs_output_active(entry.output));
  }
  bool IsActive() const {
    for (const auto& entry : entries) if (entry && Active(*entry)) return true;
    return false;
  }
  static size_t Slot(const std::string& type, int index) {
    if (type == "streaming") return index;
    if (index != 0) throw Failure("invalid_argument", "Local outputs have no secondary service");
    if (type == "recording") return 2;
    if (type == "replay-buffer") return 3;
    throw Failure("unsupported_output", "Output type is not supported");
  }
  void Enqueue(const Entry& entry, const char* signal, int code, const std::string& error) {
    Json value{{"type", entry.type}, {"signal", signal}, {"code", code}, {"error", error},
      {"service", entry.index ? "vertical" : "default"}};
    if (entry.type == "replay-buffer"
      && (std::string(signal) == "writing" || std::string(signal) == "wrote" || std::string(signal) == "writing_error")) {
      // Counts only: packet payloads, paths and encoder settings can contain private data.
      value["diagnostics"] = {{"frames", obs_output_get_total_frames(entry.output)},
        {"bytesSubmitted", obs_output_get_total_bytes(entry.output)}};
    }
    std::lock_guard<std::mutex> lock(mutex);
    if (stopped || !subscribed) return;
    // Lifecycle events cannot be dropped or coalesced. Overflow fails the session visibly.
    if (events.size() >= 4096) { failed.store(true); return; }
    events.push_back({{"version", 1}, {"session", session}, {"event", "output.signal"}, {"value", std::move(value)}});
    wake.notify_one();
  }
  static void Callback(void* context, calldata_t* data) noexcept {
    auto& signal = *static_cast<Signal*>(context);
    auto& entry = *signal.entry;
    const bool wrote = std::strcmp(signal.name, "wrote") == 0;
    const bool writing = std::strcmp(signal.name, "writing") == 0;
    const bool stop = std::strcmp(signal.name, "stop") == 0;
    const bool completesSave = wrote || std::strcmp(signal.name, "writing_error") == 0
      || (stop && calldata_int(data, "code") != 0);
    if (stop || std::strcmp(signal.name, "deactivate") == 0) entry.pending.store(false);
    if (writing) {
      std::lock_guard<std::mutex> lock(entry.owner->mutex);
      entry.saveNeedsDrain.store(true);
      entry.saving.store(true);
    }
    try {
      const std::string name = signal.name;
      int code = name == "stop" || name == "writing_error" ? static_cast<int>(calldata_int(data, "code")) : 0;
      std::string error;
      if (name == "stop" || name == "writing_error") {
        const auto* detail = obs_output_get_last_error(entry.output);
        // Streaming errors can contain server URLs/credentials; do not forward raw plugin text.
        if (detail && *detail) error = "Output failed";
        if (!code && !error.empty()) code = OBS_OUTPUT_ERROR;
      }
      entry.owner->Enqueue(entry, signal.name, code, error);
    } catch (...) { entry.owner->failed.store(true); }
    // Allocation/serialization failure must not strand shutdown waiting for
    // a completion event that the plugin has already delivered.
    if (completesSave) {
      std::lock_guard<std::mutex> lock(entry.owner->mutex);
      // Entry may be released after this lock is dropped; do not access it below.
      entry.saving.store(false);
      if (wrote) entry.saveNeedsDrain.store(false);
      entry.owner->wake.notify_all();
    }
  }
  void Publish() noexcept {
    try {
      for (;;) {
        Json event;
        {
          std::unique_lock<std::mutex> lock(mutex);
          wake.wait(lock, [this] { return stopped || !events.empty(); });
          if (stopped) break;
          event = std::move(events.front()); events.pop_front();
        }
        if (!publisher(event)) { failed.store(true); break; }
      }
    } catch (...) { failed.store(true); }
    exited.store(true);
    wake.notify_all();
  }
  void Stop(std::chrono::steady_clock::time_point deadline =
    std::chrono::steady_clock::now() + std::chrono::seconds(45)) {
    {
      std::lock_guard<std::mutex> lock(mutex);
      stopped = true; subscribed = false; events.clear();
    }
    wake.notify_all();
    if (worker.joinable()) {
      worker.join();
    }
    // libobs output release may defer plugin destruction.  Wait for a replay
    // mux already in progress before obs_shutdown or transport process exit.
    // The fixed SDK bounds a stalled mux pipe's drain/cancellation.
    if (shutdownTimedOut)
      throw Failure("output_shutdown_timeout", "Replay mux shutdown timed out; terminate backend process");
    {
      std::unique_lock<std::mutex> lock(mutex);
      // SDK drain (30s) + child termination grace (5s), with scheduling margin.
      for (;;) {
        bool saving = false;
        for (const auto& entry : entries) if (entry && Saving(*entry)) saving = true;
        if (!saving) break;
        if (std::chrono::steady_clock::now() >= deadline) {
          shutdownTimedOut = true;
          failed.store(true);
          // Do not release a plugin/encoder or callback context still in use.
          // The caller must hard-close the isolated backend, not obs_shutdown.
          throw Failure("output_shutdown_timeout", "Replay mux shutdown timed out; terminate backend process");
        }
        // writing_error has no subsequent success signal after plugin cleanup.
        wake.wait_until(lock, std::min(deadline,
          std::chrono::steady_clock::now() + std::chrono::milliseconds(20)));
      }
    }
    for (auto& entry : entries) {
      if (!entry) continue;
      if (entry->output && obs_output_active(entry->output)) obs_output_force_stop(entry->output);
      entry.reset();
    }
    for (auto*& service : serviceObjects) { if (service) obs_service_release(service); service = nullptr; }
    canvases.fill(nullptr);
  }
  void Connect(Entry& entry) {
    const std::vector<const char*> names = entry.type == "streaming"
      ? std::vector<const char*>{"start", "stop", "starting", "stopping", "activate", "deactivate", "reconnect", "reconnect_success"}
      : entry.type == "recording" ? std::vector<const char*>{"start", "stop", "stopping", "wrote"}
      : std::vector<const char*>{"start", "stop", "stopping", "writing", "wrote", "writing_error"};
    entry.signals.reserve(names.size());
    for (const auto* name : names) entry.signals.push_back({&entry, name});
    auto* handler = obs_output_get_signal_handler(entry.output);
    for (auto& signal : entry.signals) signal_handler_connect(handler, signal.name, Callback, &signal);
  }
  void VideoEncoder(Entry& entry, const std::string& id, Data& settings) {
    entry.video = obs_video_encoder_create(EncoderId(id).c_str(), (entry.type + "_video_" + std::to_string(entry.index)).c_str(), settings.get(), nullptr);
    if (!entry.video) throw Failure("encoder_create_failed", "Video encoder is unavailable");
    auto* canvas = canvases[entry.index];
    if (!canvas) canvas = bridge_obs::RenderingCanvas();
    if (!canvas) throw Failure("video_not_initialized", "Output needs an initialized video canvas");
    entry.canvas = canvas;
    const bool streamingMix = entry.type == "streaming" || (entry.type == "replay-buffer"
      && bridge_obs::GetReplayMode() == bridge_obs::OBS_STREAMING_REPLAY_BUFFER_RENDERING);
    const auto mode = bridge_obs::MultipleRendering()
      ? (streamingMix ? bridge_obs::OBS_STREAMING_VIDEO_RENDERING : bridge_obs::OBS_RECORDING_VIDEO_RENDERING)
      : bridge_obs::OBS_MAIN_VIDEO_RENDERING;
    auto* mix = bridge_obs::VideoMix(canvas, mode);
    if (!mix) throw Failure("video_not_initialized", "Output video mix is unavailable");
    bridge_obs::EncoderVideo(entry.video, mix);
    if (String("Output", "Mode", "Simple") == "Simple" && id.find("qsv") != std::string::npos && entry.type != "streaming") {
      auto* properties = obs_encoder_properties(entry.video);
      auto* control = properties ? obs_properties_get(properties, "rate_control") : nullptr;
      if (control) for (size_t i = 0; i < obs_property_list_item_count(control); ++i) {
        const auto* value = obs_property_list_item_string(control, i);
        if (value && std::string(value) == "ICQ" && std::string(obs_data_get_string(settings.get(), "rate_control")) == "CQP") {
          obs_data_set_string(settings.get(), "rate_control", "ICQ");
          obs_encoder_update(entry.video, settings.get()); break;
        }
      }
      if (properties) obs_properties_destroy(properties);
    }
    obs_output_set_video_encoder(entry.output, entry.video);
  }
  void AudioEncoder(Entry& entry, const std::string& id, unsigned track, unsigned slot, int bitrate) {
    if (!obs_get_audio()) throw Failure("audio_not_initialized", "Output needs initialized audio");
    auto settings = Settings({{"bitrate", bitrate}});
    auto* encoder = obs_audio_encoder_create(EncoderId(id).c_str(), (entry.type + "_audio_" + std::to_string(entry.index) + "_" + std::to_string(track)).c_str(), settings.get(), track, nullptr);
    if (!encoder) throw Failure("encoder_create_failed", "Audio encoder is unavailable");
    entry.audio.push_back(encoder);
    obs_encoder_set_audio(encoder, obs_get_audio());
    auto* canvas = canvases[entry.index] ? canvases[entry.index] : bridge_obs::RenderingCanvas();
    const bool stream = entry.type == "streaming" || (entry.type == "replay-buffer" && bridge_obs::GetReplayMode() == bridge_obs::OBS_STREAMING_REPLAY_BUFFER_RENDERING);
    auto* mix = canvas ? bridge_obs::VideoMix(canvas, bridge_obs::MultipleRendering() ? (stream ? bridge_obs::OBS_STREAMING_VIDEO_RENDERING : bridge_obs::OBS_RECORDING_VIDEO_RENDERING) : bridge_obs::OBS_MAIN_VIDEO_RENDERING) : nullptr;
    if (mix) bridge_obs::EncoderVideo(encoder, mix);
    obs_output_set_audio_encoder(entry.output, encoder, slot);
  }
  void LocalSettings(Entry& entry, bool simple, bool streamEncoder, const char* forcedFormat = nullptr) {
    const auto* section = simple ? "SimpleOutput" : "AdvOut";
    const auto path = String(section, simple ? "FilePath" : "RecFilePath");
    if (path.empty() || !std::filesystem::is_directory(std::filesystem::u8path(path)))
      throw Failure("bad_path", "Recording directory does not exist");
    auto format = forcedFormat ? std::string(forcedFormat) : String(section, "RecFormat", "mkv");
    if (format == "fragmented_mp4") format = "mp4";
    else if (format == "fragmented_mov") format = "mov";
    else if (format == "mpegts") format = "ts";
    else if (format == "hls") format = "m3u8";
    else if (format != "mkv" && format != "mp4" && format != "mov" && format != "flv" && format != "ts" && format != "m3u8" && format != "avi")
      throw Failure("unsupported_format", "Recording container is not implemented");
    const bool spaces = !Bool(section, simple ? "FileNameWithoutSpace" : "RecFileNameWithoutSpace");
    auto naming = String("Output", "FilenameFormatting", "%CCYY-%MM-%DD %hh-%mm-%ss");
    if (entry.type == "replay-buffer") {
      const auto prefix = String("SimpleOutput", "RecRBPrefix");
      const auto suffix = String("SimpleOutput", "RecRBSuffix");
      if (!prefix.empty()) naming = prefix + (prefix.back() == ' ' ? "" : " ") + naming;
      if (!suffix.empty()) naming += (suffix.front() == ' ' ? "" : " ") + suffix;
    }
    auto* canvas = entry.canvas ? entry.canvas : bridge_obs::RenderingCanvas();
    if (!canvas) throw Failure("video_not_initialized", "Recording needs an initialized video canvas");
    std::unique_ptr<char, decltype(&bfree)> generated(bridge_obs::Filename(format.c_str(), spaces, naming.c_str(), canvas), bfree);
    if (!generated) throw Failure("bad_path", "Cannot generate recording filename");
    auto filename = std::filesystem::u8path(generated.get());
    if (filename.is_absolute() || filename.has_parent_path()) throw Failure("bad_path", "Filename template must not contain a directory");
    auto full = std::filesystem::u8path(path) / filename;
    const bool overwrite = Bool("Output", "OverwriteIfExists");
    if (!overwrite) {
      const auto stem = full.stem().u8string(); const auto extension = full.extension().u8string();
      for (unsigned n = 2; std::filesystem::exists(full); ++n)
        full = std::filesystem::u8path(path) / std::filesystem::u8path(stem + " (" + std::to_string(n) + ")" + extension);
    }
    entry.filePath = full.u8string();
    auto data = Settings({{"path", full.u8string()}, {"directory", path}, {"extension", format},
      {"format", naming}, {"allow_spaces", spaces}, {"allow_overwrite", overwrite},
      {"muxer_settings", String(section, simple ? "MuxerCustom" : "RecMuxerCustom")}});
    if (entry.type == "replay-buffer") {
      const int seconds = Number(section, "RecRBTime", 20);
      const int size = Number(section, "RecRBSize", 512);
      if (seconds <= 0 || size < 0) throw Failure("invalid_argument", "Invalid replay buffer limits");
      const auto& encoderSettings = streamEncoder ? streamSettings : recordSettings;
      const auto control = simple ? (streamEncoder ? "CBR" : "CRF") : encoderSettings.value("rate_control", std::string());
      const bool bitrate = control == "CBR" || control == "VBR" || control == "ABR";
      obs_data_set_int(data.get(), "max_time_sec", seconds);
      obs_data_set_int(data.get(), "max_size_mb", bitrate ? 0 : size);
    }
    if (entry.type == "recording" && !simple && Bool("AdvOut", "RecSplitFile")) {
      obs_data_set_bool(data.get(), "split_file", true);
      obs_data_set_bool(data.get(), "reset_timestamps", Bool("AdvOut", "RecSplitFileResetTimestamps"));
      const auto split = String("AdvOut", "RecSplitFileType", "Time");
      if (split == "Time") obs_data_set_int(data.get(), "max_time_sec", Number("AdvOut", "RecSplitFileTime", 15) * 60);
      else if (split == "Size") obs_data_set_int(data.get(), "max_size_mb", Number("AdvOut", "RecSplitFileSize", 2048));
      else throw Failure("invalid_argument", "Unknown recording split type");
    }
    obs_output_update(entry.output, data.get());
  }
  void StartOutput(std::unique_ptr<Entry> entry, size_t slot) {
    entry->generation = ++nextGeneration;
    entry->startedAt = os_gettime_ns();
    Connect(*entry);
    entries[slot] = std::move(entry);
    auto& started = *entries[slot];
    started.pending.store(true);
    if (!obs_output_start(started.output)) {
      started.pending.store(false);
      Enqueue(started, "stop", OBS_OUTPUT_ERROR, "Output failed to start");
      throw Failure("output_start_failed", "Output failed to start");
    }
  }
  void RawRecording(bool lossless) {
    auto entry = std::make_unique<Entry>();
    entry->owner = this; entry->type = "recording"; entry->index = 0;
    entry->output = obs_output_create("ffmpeg_output", "raw_recording_output", nullptr, nullptr);
    if (!entry->output) throw Failure("output_create_failed", "FFmpeg recording plugin is unavailable");
    auto* canvas = canvases[0] ? canvases[0] : bridge_obs::RenderingCanvas();
    entry->canvas = canvas;
    auto* mix = canvas ? bridge_obs::VideoMix(canvas, bridge_obs::MultipleRendering() ? bridge_obs::OBS_RECORDING_VIDEO_RENDERING : bridge_obs::OBS_MAIN_VIDEO_RENDERING) : nullptr;
    if (!mix || !obs_get_audio()) throw Failure("video_not_initialized", "Recording media is not initialized");
    auto settings = Settings(Json::object());
    if (lossless) {
      LocalSettings(*entry, true, false, "avi");
      Data local(obs_output_get_settings(entry->output), obs_data_release);
      auto path = std::filesystem::u8path(obs_data_get_string(local.get(), "path"));
      path.replace_extension("avi");
      obs_data_set_string(settings.get(), "url", path.u8string().c_str());
      obs_data_set_string(settings.get(), "format_name", "avi");
      obs_data_set_string(settings.get(), "video_encoder", "utvideo");
      obs_data_set_string(settings.get(), "audio_encoder", "pcm_s16le");
      obs_output_set_mixers(entry->output, 1);
    } else {
      if (Bool("AdvOut", "FFOutputToFile")) {
      const auto directory = String("AdvOut", "FFFilePath");
      if (!std::filesystem::is_directory(std::filesystem::u8path(directory))) throw Failure("bad_path", "FFmpeg recording directory does not exist");
      const auto extension = String("AdvOut", "FFExtension", "mkv");
      std::unique_ptr<char, decltype(&bfree)> file(bridge_obs::Filename(extension.c_str(), !Bool("AdvOut", "FFFileNameWithoutSpace"), String("Output", "FilenameFormatting", "%CCYY-%MM-%DD %hh-%mm-%ss").c_str(), canvas), bfree);
      if (!file) throw Failure("bad_path", "Cannot generate FFmpeg filename");
      auto name = std::filesystem::u8path(file.get());
      if (name.has_parent_path()) throw Failure("bad_path", "FFmpeg filename contains directory");
      auto path = std::filesystem::u8path(directory) / name;
      if (!Bool("Output", "OverwriteIfExists")) {
        const auto original = path;
        for (unsigned n = 2; std::filesystem::exists(path); ++n)
          path = original.parent_path() / std::filesystem::u8path(original.stem().u8string() + " (" + std::to_string(n) + ")" + original.extension().u8string());
      }
      obs_data_set_string(settings.get(), "url", path.u8string().c_str());
      } else {
        const auto url = String("AdvOut", "FFURL");
        if (url.empty()) throw Failure("invalid_argument", "FFmpeg URL is empty");
        obs_data_set_string(settings.get(), "url", url.c_str());
      }
      for (const auto& field : std::vector<std::pair<const char*, const char*>>{{"format_name", "FFFormat"}, {"format_mime_type", "FFFormatMimeType"}, {"muxer_settings", "FFMCustom"}, {"video_encoder", "FFVEncoder"}, {"video_settings", "FFVCustom"}, {"audio_encoder", "FFAEncoder"}, {"audio_settings", "FFACustom"}})
        obs_data_set_string(settings.get(), field.first, String("AdvOut", field.second).c_str());
      for (const auto& field : std::vector<std::pair<const char*, const char*>>{{"video_bitrate", "FFVBitrate"}, {"gop_size", "FFVGOPSize"}, {"video_encoder_id", "FFVEncoderId"}, {"audio_bitrate", "FFABitrate"}, {"audio_encoder_id", "FFAEncoderId"}})
        obs_data_set_int(settings.get(), field.first, Number("AdvOut", field.second, 0));
      if (Bool("AdvOut", "FFRescale")) {
        unsigned width = 0, height = 0;
        if (sscanf(String("AdvOut", "FFRescaleRes").c_str(), "%ux%u", &width, &height) != 2 || !width || !height) throw Failure("invalid_argument", "Invalid FFmpeg scale");
        obs_data_set_int(settings.get(), "scale_width", width); obs_data_set_int(settings.get(), "scale_height", height);
      }
      const int track = Number("AdvOut", "FFAudioTrack", 1);
      if (track < 1 || track > 6) throw Failure("invalid_argument", "Invalid FFmpeg audio track");
      obs_output_set_mixer(entry->output, track - 1);
    }
    entry->filePath = lossless || Bool("AdvOut", "FFOutputToFile") ? obs_data_get_string(settings.get(), "url") : "";
    obs_output_set_media(entry->output, bridge_obs::MixVideo(mix), obs_get_audio());
    obs_output_update(entry->output, settings.get());
    StartOutput(std::move(entry), 2);
  }
  void Start(const std::string& type, int index) {
#if NAIR_OBS_UPSTREAM
    if (type == "replay-buffer")
      throw Failure("unsupported_feature", "Experimental OBS 33 adapter does not implement stock replay-buffer save/shutdown lifecycle");
#endif
    Check();
    const auto slot = Slot(type, index);
    if (entries[slot] && Active(*entries[slot])) return;
    entries[slot].reset();
    if (!basic) throw Failure("settings_not_initialized", "Output configuration is unavailable");
    const auto mode = String("Output", "Mode", "Simple");
    if (mode != "Simple" && mode != "Advanced") throw Failure("unsupported_config", "Unknown output mode");
    const bool simple = mode == "Simple";
    if (type == "recording" && ((simple && String("SimpleOutput", "RecQuality", "Stream") == "Lossless")
      || (!simple && String("AdvOut", "RecType", "Standard") == "FFmpeg"))) {
      RawRecording(simple); return;
    }
    if (!simple && !encoderSettingsSupplied)
      throw Failure("settings_not_initialized", "Advanced encoder JSON must be supplied explicitly");
    if (!simple && type != "streaming" && String("AdvOut", "RecType", "Standard") != "Standard" && String("AdvOut", "RecType") != "FFmpeg")
      throw Failure("unsupported_config", "Unknown advanced recording mode");
    if (!simple && type == "replay-buffer" && String("AdvOut", "RecType", "Standard") == "FFmpeg")
      throw Failure("unsupported_config", "Custom FFmpeg recording cannot provide a replay buffer");
    auto entry = std::make_unique<Entry>();
    entry->owner = this; entry->type = type; entry->index = index;
    std::string outputId = type == "streaming" ? "rtmp_output" : type == "recording" ? "ffmpeg_muxer" : "replay_buffer";
    if (type == "streaming") {
      const auto& description = services[index];
      if (!description.contains("type") || !description.contains("settings"))
        throw Failure("service_not_initialized", "Streaming service must be supplied explicitly");
      entry->service = obs_service_get_ref(serviceObjects[index]);
      if (!entry->service) throw Failure("service_create_failed", "Streaming service is unavailable");
      const auto* preferred = obs_service_get_preferred_output_type(entry->service);
      if (preferred && *preferred) outputId = preferred;
      else {
        const auto* protocol = obs_service_get_protocol(entry->service);
        const std::string name = protocol ? protocol : "";
        if (name == "HLS") outputId = "ffmpeg_hls_muxer";
        else if (name == "SRT" || name == "RIST") outputId = "ffmpeg_mpegts_muxer";
        else if (name != "RTMP" && name != "RTMPS") throw Failure("unsupported_output", "Unsupported streaming protocol");
      }
    }
    entry->output = obs_output_create(outputId.c_str(), (type + "_output_" + std::to_string(index)).c_str(), nullptr, nullptr);
    if (!entry->output) throw Failure("output_create_failed", "Output plugin is unavailable");
    const bool streaming = type == "streaming";
    const auto quality = String("SimpleOutput", "RecQuality", "Stream");
    const bool streamEncoder = streaming || (type == "replay-buffer" && bridge_obs::MultipleRendering()
      && bridge_obs::GetReplayMode() == bridge_obs::OBS_STREAMING_REPLAY_BUFFER_RENDERING)
      || (simple ? quality == "Stream" : String("AdvOut", "RecEncoder", "none") == "none");
    if (!streaming && simple && quality == "Lossless") throw Failure("unsupported_config", "Lossless recording cannot provide a replay buffer");
    if (!streaming && simple && quality != "Stream" && quality != "Small" && quality != "HQ")
      throw Failure("unsupported_config", "Unknown recording quality");
    const auto encoderId = simple ? String("SimpleOutput", streamEncoder ? "StreamEncoder" : "RecEncoder", "x264")
      : String("AdvOut", streamEncoder ? "Encoder" : "RecEncoder", "obs_x264");
    auto videoSettings = Settings(simple ? Json::object() : streamEncoder ? streamSettings : recordSettings);
    const int streamTrack = simple ? 1 : Number("AdvOut", "TrackIndex", 1);
    if (streamTrack < 1 || streamTrack > 6) throw Failure("invalid_argument", "Invalid streaming audio track");
    const auto streamBitrateKey = "Track" + std::to_string(streamTrack) + "Bitrate";
    auto audioSettings = Settings({{"bitrate", simple ? Number("SimpleOutput", "ABitrate", 160) : Number("AdvOut", streamBitrateKey.c_str(), 160)}});
    if (simple) {
      obs_data_set_string(videoSettings.get(), "rate_control", streamEncoder ? "CBR" : "CRF");
      obs_data_set_int(videoSettings.get(), "bitrate", Number("SimpleOutput", "VBitrate", 2500));
      obs_data_set_int(videoSettings.get(), "keyint_sec", 2);
      if (EncoderId(encoderId) == "obs_x264")
        obs_data_set_string(videoSettings.get(), "preset", String("SimpleOutput", "Preset", "veryfast").c_str());
      obs_data_set_string(videoSettings.get(), "profile", String("SimpleOutput", "Profile", "main").c_str());
      if (!streamEncoder) {
        const double width = Number("Video", "OutputCX", 1920);
        const double height = Number("Video", "OutputCY", 1080);
        const int reduction = static_cast<int>((1.0 - std::fmin(2000.0, std::hypot(width, height)) / 2000.0) * 10.0);
        const int qp = (quality == "HQ" ? 16 : 23) - reduction - (encoderId == "x264_lowcpu" ? 2 : 0);
        obs_data_set_int(videoSettings.get(), "crf", qp);
        obs_data_set_int(videoSettings.get(), "cqp", qp);
        obs_data_set_int(videoSettings.get(), "qpi", qp);
        obs_data_set_int(videoSettings.get(), "qpp", qp);
        obs_data_set_int(videoSettings.get(), "qpb", qp);
        obs_data_set_int(videoSettings.get(), "icq_quality", qp);
        if (EncoderId(encoderId) != "obs_x264") {
          obs_data_set_string(videoSettings.get(), "rate_control", "CQP");
          const bool amd = EncoderId(encoderId).find("amf") != std::string::npos;
          if (EncoderId(encoderId).find("qsv") == std::string::npos)
            obs_data_set_string(videoSettings.get(), "preset", amd ? "quality" : "hq");
          obs_data_set_string(videoSettings.get(), "profile", EncoderId(encoderId).find("hevc") != std::string::npos || EncoderId(encoderId).find("h265") != std::string::npos ? "main" : "high");
          obs_data_set_int(videoSettings.get(), "bitrate", 0);
        }
        obs_data_set_bool(videoSettings.get(), "use_bufsize", true);
        if (EncoderId(encoderId) == "obs_x264") obs_data_set_string(videoSettings.get(), "profile", "high");
        if (EncoderId(encoderId) == "obs_x264")
          obs_data_set_string(videoSettings.get(), "preset", encoderId == "x264_lowcpu" ? "ultrafast" : "veryfast");
      }
      if (streamEncoder && EncoderId(encoderId).find("amf") != std::string::npos) {
        obs_data_set_string(videoSettings.get(), "preset", "quality");
        obs_data_set_int(videoSettings.get(), "cqp", 20);
        obs_data_set_int(videoSettings.get(), "bf", 3);
        obs_data_set_string(videoSettings.get(), "profile", "high");
      }
      if (streamEncoder && Bool("SimpleOutput", "UseAdvanced")) {
        const auto id = EncoderId(encoderId);
        const auto* presetKey = id.find("qsv") != std::string::npos ? "QSVPreset" : id.find("amf") != std::string::npos ? "AMDPreset" : id.find("nvenc") != std::string::npos ? "NVENCPreset" : "Preset";
        obs_data_set_string(videoSettings.get(), "preset", String("SimpleOutput", presetKey).c_str());
        obs_data_set_string(videoSettings.get(), "x264opts", String("SimpleOutput", "x264Settings").c_str());
      }
    }
    if (streaming) {
      if (simple ? !Bool("SimpleOutput", "UseAdvanced") || Bool("SimpleOutput", "EnforceBitrate") : Bool("AdvOut", "ApplyServiceSettings"))
        obs_service_apply_encoder_settings(entry->service, videoSettings.get(), audioSettings.get());
      obs_output_set_service(entry->output, entry->service);
    }
    Entry* shared = nullptr;
    if (!bridge_obs::MultipleRendering()) {
      if (index == 0 && streamEncoder && entries[0] && Active(*entries[0])) shared = entries[0].get();
      if (streaming && index == 0 && streamEncoder && entries[2] && Active(*entries[2])
        && (simple ? quality == "Stream" : String("AdvOut", "RecEncoder", "none") == "none")) shared = entries[2].get();
    }
    // Fixed OSN retains the recording encoder pair across recording/replay starts.
    // Reuse both members, including an idle pair, so replay never pairs a retained video with new audio.
    if (!streaming && (!bridge_obs::MultipleRendering()
      || bridge_obs::GetReplayMode() == bridge_obs::OBS_RECORDING_REPLAY_BUFFER_RENDERING)) {
      auto& local = entries[type == "recording" ? 3 : 2];
      if (local && local->video && !local->audio.empty()) shared = local.get();
    }
    entry->usesStreamEncoder = streamEncoder;
    entry->canvas = canvases[index] ? canvases[index] : bridge_obs::RenderingCanvas();
    if (shared && (shared->canvas != entry->canvas || shared->usesStreamEncoder != streamEncoder)) shared = nullptr;
    if (shared && shared->video) {
      entry->video = obs_encoder_get_ref(shared->video);
      obs_output_set_video_encoder(entry->output, entry->video);
    } else {
      shared = nullptr;
      VideoEncoder(*entry, encoderId, videoSettings);
    }
    if (!shared && !simple && Bool("AdvOut", streamEncoder ? "UseRescale" : "RecUseRescale")) {
      unsigned width = 0, height = 0;
      const auto size = String("AdvOut", streamEncoder ? "RescaleRes" : "RecRescaleRes");
      if (sscanf(size.c_str(), "%ux%u", &width, &height) != 2 || !width || !height)
        throw Failure("invalid_argument", "Invalid encoder rescale dimensions");
      obs_encoder_set_scaled_size(entry->video, width, height);
    }
    const auto audioId = simple ? String("SimpleOutput", streaming || streamEncoder ? "StreamAudioEncoder" : "RecAEncoder", "aac")
      : String("AdvOut", streaming ? "AudioEncoder" : "RecAEncoder", "ffmpeg_aac");
    if (shared && !streaming && (shared->type != "streaming" || simple)) {
      const size_t count = shared->type == "streaming" ? 1 : shared->audio.size();
      for (size_t track = 0; track < count; ++track) {
        auto* encoder = obs_encoder_get_ref(shared->audio[track]);
        entry->audio.push_back(encoder);
        obs_output_set_audio_encoder(entry->output, encoder, track);
      }
    } else if (simple || streaming) {
      AudioEncoder(*entry, audioId, streamTrack - 1, 0, simple && !streaming && !streamEncoder ? 192 : static_cast<int>(obs_data_get_int(audioSettings.get(), "bitrate")));
      if (streaming && index == 0) {
        const auto& document = services[index];
        const auto serviceType = document.value("type", std::string());
        const auto serviceName = document.at("settings").value("service", std::string());
        const bool customVod = serviceType == "rtmp_custom" && global && config_get_bool(global, "General", "EnableCustomServerVodTrack");
        const bool enabled = (customVod || serviceName == "Twitch") && (simple
          ? Bool("SimpleOutput", "UseAdvanced") && Bool("SimpleOutput", "VodTrackEnabled") : Bool("AdvOut", "VodTrackEnabled"));
        const int vod = simple ? 2 : Number("AdvOut", "VodTrackIndex", 2);
        if (enabled) {
          if (vod < 1 || vod > 6) throw Failure("invalid_argument", "Invalid VOD audio track");
          if (vod != streamTrack) {
            const auto key = "Track" + std::to_string(vod) + "Bitrate";
            AudioEncoder(*entry, audioId, vod - 1, 1, simple ? Number("SimpleOutput", "ABitrate", 160) : Number("AdvOut", key.c_str(), 160));
          }
        }
      }
    } else {
      const int tracks = Number("AdvOut", "RecTracks", 1);
      if (tracks <= 0 || tracks > 63) throw Failure("invalid_argument", "Invalid recording audio tracks");
      unsigned outputTrack = 0;
      for (unsigned track = 0; track < 6; ++track) if (tracks & (1 << track)) {
        const auto key = "Track" + std::to_string(track + 1) + "Bitrate";
        AudioEncoder(*entry, audioId, track, outputTrack++, Number("AdvOut", key.c_str(), 160));
      }
    }
    if (streaming) {
      auto settings = Settings({{"bind_ip", String("Output", "BindIP", "default")},
        {"dyn_bitrate", Bool("Output", "DynamicBitrate")}, {"new_socket_loop_enabled", Bool("Output", "NewSocketLoopEnable")},
        {"low_latency_mode_enabled", Bool("Output", "LowLatencyEnable")}});
      obs_output_update(entry->output, settings.get());
      obs_output_set_reconnect_settings(entry->output, Bool("Output", "Reconnect") ? Number("Output", "MaxRetries", 20) : 0, Number("Output", "RetryDelay", 10));
      obs_output_set_delay(entry->output, Bool("Output", "DelayEnable") ? Number("Output", "DelaySec", 20) : 0,
        Bool("Output", "DelayPreserve") ? OBS_OUTPUT_DELAY_PRESERVE : 0);
    } else LocalSettings(*entry, simple, streamEncoder);
    StartOutput(std::move(entry), slot);
  }
  Json LastFile(const std::string& type) {
    auto& entry = entries[Slot(type, 0)];
    if (!entry) throw Failure("invalid_output", "Output has not been created");
    calldata_t data; calldata_init(&data);
    const bool result = proc_handler_call(obs_output_get_proc_handler(entry->output), "get_last_file", &data);
    const auto* path = calldata_string(&data, "path");
    std::string copy = path ? path : "";
    calldata_free(&data);
    if (!result) {
      const auto* id = obs_output_get_id(entry->output);
      if (type == "recording" && id && std::string(id) == "ffmpeg_output") return entry->filePath;
#ifdef NAIR_OBS_UPSTREAM
      // OBS 30's muxer has no last-file procedure; the configured path is exact
      // only when automatic/manual file splitting is disabled.
      if (type == "recording" && id && std::string(id) == "ffmpeg_muxer") {
        Data settings(obs_output_get_settings(entry->output), obs_data_release);
        if (!obs_data_get_bool(settings.get(), "split_file")) return entry->filePath;
      }
#endif
      throw Failure("unsupported_output", "Output has no last file procedure");
    }
    return copy;
  }
};

Outputs::Outputs(std::string session, Publisher publisher)
    : impl_(std::make_unique<Impl>(std::move(session), std::move(publisher))) {}
Outputs::~Outputs() {
  try { impl_->Stop(); }
  catch (...) {
    // A timed-out mux owns these callback contexts.  Keep them alive until
    // isolated-process termination rather than run unsafe plugin destruction.
    impl_.release();
  }
}
void Outputs::SetConfigs(config_t* basic, config_t* global) {
  impl_->Check();
  if (IsActive()) throw Failure("output_active", "Cannot replace configuration while outputs are active");
  InvalidatePreparedOutputs();
  impl_->basic = basic; impl_->global = global;
}
void Outputs::SetService(int index, const Json& service) {
  impl_->Check(); Index(index);
  if (impl_->entries[index] && impl_->Active(*impl_->entries[index]))
    throw Failure("output_active", "Cannot change an active streaming service");
  if (!service.is_object() || !service.contains("type") || Text(service.at("type")).empty()
    || !service.contains("settings") || !service.at("settings").is_object())
    throw Failure("invalid_argument", "Expected streaming service type and settings");
  auto settings = Settings(service.at("settings"));
  auto hotkeys = Settings(service.value("hotkeys", Json::object()));
  auto* replacement = obs_service_create(Text(service.at("type")).c_str(), index ? "second_service" : "default_service", settings.get(), hotkeys.get());
  if (!replacement) throw Failure("service_create_failed", "Streaming service is unavailable");
  if (impl_->serviceObjects[index]) obs_service_release(impl_->serviceObjects[index]);
  impl_->serviceObjects[index] = replacement;
  impl_->services[index] = service;
}
obs_service_t* Outputs::GetService(int index) const { Index(index); return impl_->serviceObjects[index]; }
Outputs::Json Outputs::GetServiceDocument(int index) const { Index(index); return impl_->services[index]; }
Outputs::Json Outputs::GetEncoderSettings(bool recording) const { return recording ? impl_->recordSettings : impl_->streamSettings; }
void Outputs::SetEncoderSettings(const Json& streaming, const Json& recording) {
  impl_->Check();
  if (IsActive()) throw Failure("output_active", "Cannot replace active encoder settings");
  if (!streaming.is_object() || !recording.is_object()) throw Failure("invalid_argument", "Expected encoder settings objects");
  InvalidatePreparedOutputs();
  impl_->streamSettings = streaming; impl_->recordSettings = recording;
  impl_->encoderSettingsSupplied = true;
}
std::array<Outputs::PerformanceCounter, 3> Outputs::GetPerformanceCounters() const {
  impl_->Check();
  std::array<PerformanceCounter, 3> result{};
  for (size_t index = 0; index < result.size(); ++index) {
    const auto& entry = impl_->entries[index];
    if (!entry || !entry->output) continue;
    auto& counter = result[index];
    counter.generation = entry->generation;
    counter.startedAt = entry->startedAt;
    counter.active = obs_output_active(entry->output);
    if (!counter.active) continue;
    counter.bytes = obs_output_get_total_bytes(entry->output);
    counter.droppedFrames = obs_output_get_frames_dropped(entry->output);
    counter.totalFrames = obs_output_get_total_frames(entry->output);
  }
  return result;
}
bool Outputs::IsActive() const { return impl_->IsActive(); }
bool Outputs::StreamsInactive() const {
  for (size_t index = 0; index < 2; ++index)
    if (impl_->entries[index] && impl_->Active(*impl_->entries[index])) return false;
  return true;
}
void Outputs::InvalidatePreparedOutputs() {
  impl_->Check();
  if (IsActive()) throw Failure("output_active", "Cannot invalidate prepared outputs while outputs are active");
  for (auto& entry : impl_->entries) entry.reset();
}
bool Outputs::UsesVideo(const bridge_obs::VideoInfo* canvas) const {
  for (size_t slot = 0; slot < impl_->entries.size(); ++slot) {
    const auto& entry = impl_->entries[slot];
    if (entry && impl_->Active(*entry)) {
      if (entry->canvas == canvas) return true;
    }
  }
  return false;
}
void Outputs::ForgetVideo(const bridge_obs::VideoInfo* canvas) {
  if (UsesVideo(canvas)) throw Failure("output_active", "Cannot remove an active output canvas");
  // Inactive encoders still hold mix references. Release them before a canvas reset/removal.
  for (auto& entry : impl_->entries) {
    if (!entry) continue;
    if (entry->canvas == canvas) entry.reset();
  }
  for (auto& used : impl_->canvases) if (used == canvas) used = nullptr;
}
void Outputs::Stop(std::chrono::steady_clock::time_point deadline) { impl_->Stop(deadline); }
Outputs::Json Outputs::Operation(const std::string& operation, const Json& args, bridge_obs::VideoInfo* resolvedVideo) {
  // Event transport failure must not prevent an explicit stop or reset interlock query.
  if (operation != "output.stop" && operation != "output.isActive") impl_->Check();
  static const std::map<std::string, size_t> arity{{"output.subscribe", 0}, {"output.unsubscribe", 0},
    {"output.isActive", 0}, {"output.setVideo", 2}, {"output.start", 2}, {"output.stop", 3},
    {"output.lastFile", 1}, {"output.saveReplay", 0}, {"output.splitFile", 0}};
  const auto expected = arity.find(operation);
  if (expected == arity.end()) throw Failure("not_implemented", "Output operation is not implemented");
  if (!args.is_array() || args.size() != expected->second) throw Failure("invalid_argument", "Invalid output arguments");
  if (operation == "output.subscribe" || operation == "output.unsubscribe") {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    impl_->subscribed = operation == "output.subscribe";
    if (!impl_->subscribed) impl_->events.clear();
    return impl_->subscribed ? Json(true) : Json(nullptr);
  }
  if (operation == "output.isActive") return IsActive();
  if (operation == "output.setVideo") {
    const auto index = Index(args.at(1));
    if (!resolvedVideo) throw Failure("invalid_reference", "Output video canvas is invalid");
    if (IsActive()) throw Failure("output_active", "Cannot reassign canvas while outputs are active");
    impl_->canvases[index] = resolvedVideo; return nullptr;
  }
  if (operation == "output.start") { impl_->Start(Text(args.at(0)), Index(args.at(1))); return nullptr; }
  if (operation == "output.stop") {
    auto& entry = impl_->entries[Impl::Slot(Text(args.at(0)), Index(args.at(1)))];
    if (!args.at(2).is_boolean()) throw Failure("invalid_argument", "Expected force-stop flag");
    if (entry && impl_->Active(*entry)) {
      if (args.at(2).get<bool>()) obs_output_force_stop(entry->output);
      else obs_output_stop(entry->output);
    }
    return nullptr;
  }
  if (operation == "output.lastFile") {
    const auto type = Text(args.at(0));
    if (type == "streaming") throw Failure("invalid_argument", "Streaming has no local file");
    return impl_->LastFile(type);
  }
#if NAIR_OBS_UPSTREAM
  if (operation == "output.saveReplay")
    throw Failure("unsupported_feature", "Experimental OBS 33 adapter does not implement stock replay-buffer save/shutdown lifecycle");
#endif
  if (operation == "output.saveReplay" || operation == "output.splitFile") {
    auto& entry = impl_->entries[operation == "output.saveReplay" ? 3 : 2];
    if (!entry || !impl_->Active(*entry)) throw Failure("output_inactive", "Output is not active");
    calldata_t data; calldata_init(&data);
    bool result = proc_handler_call(obs_output_get_proc_handler(entry->output), operation == "output.saveReplay" ? "save" : "split_file", &data);
    calldata_free(&data);
    if (!result && operation == "output.saveReplay") {
      struct Find { obs_hotkey_id id = OBS_INVALID_HOTKEY_ID; } found;
      obs_enum_hotkeys([](void* context, obs_hotkey_id id, obs_hotkey_t* key) {
        auto& found = *static_cast<Find*>(context);
        const auto* name = obs_hotkey_get_name(key);
        if (obs_hotkey_get_registerer_type(key) == OBS_HOTKEY_REGISTERER_OUTPUT
          && name && std::string(name) == "ReplayBuffer.Save") {
          found.id = id; return false;
        }
        return true;
      }, &found);
      if (found.id != OBS_INVALID_HOTKEY_ID) {
        obs_hotkey_trigger_routed_callback(found.id, true);
        obs_hotkey_trigger_routed_callback(found.id, false);
        result = true;
      }
    }
    if (!result) throw Failure("unsupported_output", "Output procedure is unavailable");
    return nullptr;
  }
  throw Failure("not_implemented", "Output operation is not implemented");
}

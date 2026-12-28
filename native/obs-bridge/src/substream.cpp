#include "substream.hpp"
#include "backend-error.hpp"
#include <obs.h>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <mutex>

namespace {
using Json = Substream::Json;
using bridge_backend::Error;
using Data = std::unique_ptr<obs_data_t, decltype(&obs_data_release)>;
Data Settings(const Json &value) {
  if (!value.is_object())
    throw Error("invalid_argument", "Expected substream settings object");
  Data result(obs_data_create_from_json(value.dump().c_str()), obs_data_release);
  if (!result)
    throw Error("invalid_argument", "Invalid substream settings");
  return result;
}
std::string EncoderId(const std::string &requested, obs_encoder_type type) {
  const char *id = nullptr;
  for (size_t i = 0; obs_enum_encoder_types(i, &id); ++i)
    if (requested == id && obs_get_encoder_type(id) == type)
      return requested;
  const auto *preferred = type == OBS_ENCODER_VIDEO ? "obs_x264" : "ffmpeg_aac";
  const auto *codec = obs_get_encoder_codec(preferred);
  if (codec && requested == codec && obs_get_encoder_type(preferred) == type)
    return preferred;
  for (size_t i = 0; obs_enum_encoder_types(i, &id); ++i) {
    codec = obs_get_encoder_codec(id);
    if (obs_get_encoder_type(id) == type && codec && requested == codec)
      return id;
  }
  return {};
}
const char *StopError(int64_t code) {
  switch (code) {
  case OBS_OUTPUT_SUCCESS:
    return "";
  case OBS_OUTPUT_BAD_PATH:
    return "bad path";
  case OBS_OUTPUT_CONNECT_FAILED:
    return "connect failed";
  case OBS_OUTPUT_INVALID_STREAM:
    return "invalid stream";
  case OBS_OUTPUT_DISCONNECTED:
    return "disconnected";
  case OBS_OUTPUT_UNSUPPORTED:
    return "unsupported";
  case OBS_OUTPUT_NO_SPACE:
    return "no space";
  case OBS_OUTPUT_ENCODE_ERROR:
    return "encode error";
  default:
    return "error";
  }
}
}

struct Substream::Impl {
  struct Signal {
    Impl *owner;
    const char *name;
  };
  std::array<Signal, 7> signals{{{this, "starting"}, {this, "start"}, {this, "stopping"}, {this, "stop"}, {this, "reconnect"}, {this, "reconnect_success"}, {this, "deactivate"}}};
  obs_output_t *output = nullptr;
  obs_service_t *service = nullptr;
  obs_encoder_t *video = nullptr;
  obs_encoder_t *audio = nullptr;
  bool connected = false;
  mutable std::mutex mutex;
  std::condition_variable wake;
  std::string status = "stopped", error;
  bool busy = false, streaming = false, pending = false, stopSeen = true;
  bool shutdownTimedOut = false;
  std::chrono::steady_clock::time_point began;

  static void Callback(void *context, calldata_t *data) noexcept {
    const auto &signal = *static_cast<Signal *>(context);
    auto &self = *signal.owner;
    try {
      std::lock_guard<std::mutex> lock(self.mutex);
      const std::string name = signal.name;
      if (name == "starting") {
        self.status = "starting";
        self.error.clear();
        self.busy = true;
        self.streaming = false;
      } else if (name == "start") {
        self.status = "started";
        self.busy = false;
        self.streaming = true;
        self.pending = false;
      } else if (name == "stopping") {
        self.status = "stopping";
        self.busy = true;
      } else if (name == "stop") {
        self.status = "stopped";
        self.error = StopError(calldata_int(data, "code"));
        self.busy = false;
        self.streaming = false;
        self.pending = false;
        self.stopSeen = true;
      } else if (name == "reconnect")
        self.status = "reconnect";
      else if (name == "reconnect_success")
        self.status = "reconnected";
      else if (name == "deactivate")
        self.status = "deactive";
      self.wake.notify_all();
    } catch (...) {
      // Never propagate an allocation failure through the C signal ABI.
    }
  }
  bool IsActive() const {
    std::lock_guard<std::mutex> lock(mutex);
    return pending || !stopSeen || (output && obs_output_active(output));
  }
  void Release() {
    if (output) {
      if (connected) {
        auto *handler = obs_output_get_signal_handler(output);
        // libobs disconnect synchronizes with in-flight handlers. Do not hold
        // our state mutex while draining callbacks which need that same mutex.
        for (auto &signal : signals)
          signal_handler_disconnect(handler, signal.name, Callback, &signal);
      }
      obs_output_release(output);
      output = nullptr;
    }
    if (video)
      obs_encoder_release(video);
    if (audio)
      obs_encoder_release(audio);
    if (service)
      obs_service_release(service);
    video = nullptr;
    audio = nullptr;
    service = nullptr;
    connected = false;
  }
  void Shutdown(std::chrono::steady_clock::time_point deadline =
                    std::chrono::steady_clock::now() + std::chrono::seconds(45)) {
    if (shutdownTimedOut)
      throw Error("output_shutdown_timeout", "Substream shutdown timed out; terminate backend process");
    if (!output)
      return;
    if (IsActive()) {
      obs_output_force_stop(output);
      std::unique_lock<std::mutex> lock(mutex);
      while (!stopSeen || obs_output_active(output)) {
        if (std::chrono::steady_clock::now() >= deadline) {
          shutdownTimedOut = true;
          // Keep output, encoders and callback contexts alive until hard-close.
          throw Error("output_shutdown_timeout", "Substream shutdown timed out; terminate backend process");
        }
        wake.wait_for(lock, std::chrono::milliseconds(20));
      }
    }
    Release();
  }
  Json Start(const Json &param) {
    if (!param.is_object())
      throw Error("invalid_argument", "Expected substream parameters");
    const auto videoId = bridge_backend::Text(param.at("videoId"));
    const auto audioId = bridge_backend::Text(param.at("audioId"));
    if (videoId.empty() || audioId.empty())
      throw Error("invalid_argument", "Expected encoder identifiers");
    auto outputSettings = Settings(param.at("output"));
    auto serviceSettings = Settings(param.at("service"));
    auto videoSettings = Settings(param.at("video"));
    auto audioSettings = Settings(param.at("audio"));
    // Validate before stopping the previous run: malformed requests have no side effects.
    Shutdown();
    const auto videoType = EncoderId(videoId, OBS_ENCODER_VIDEO);
    const auto audioType = EncoderId(audioId, OBS_ENCODER_AUDIO);
    auto fail = [this](const char *message) -> Json {
      Release();
      std::lock_guard<std::mutex> lock(mutex);
      status = "stopped";
      error = "error";
      busy = streaming = pending = false;
      stopSeen = true;
      return {{"error", message}};
    };
    if (!obs_get_video() || !obs_get_audio())
      return fail("video or audio not initialized");
    if (videoType.empty())
      return fail("video encoder create failed");
    if (audioType.empty())
      return fail("audio encoder create failed");
    output = obs_output_create("rtmp_output", "nair-substream-output", outputSettings.get(), nullptr);
    if (!output)
      return fail("output create failed");
    service = obs_service_create("rtmp_custom", "nair-substream-service", serviceSettings.get(), nullptr);
    if (!service)
      return fail("service create failed");
    video = obs_video_encoder_create(videoType.c_str(), "nair-substream-video", videoSettings.get(), nullptr);
    if (!video)
      return fail("video encoder create failed");
    audio = obs_audio_encoder_create(audioType.c_str(), "nair-substream-audio", audioSettings.get(), 0, nullptr);
    if (!audio)
      return fail("audio encoder create failed");
    obs_encoder_set_video(video, obs_get_video());
    obs_encoder_set_audio(audio, obs_get_audio());
    obs_output_set_service(output, service);
    obs_output_set_video_encoder(output, video);
    obs_output_set_audio_encoder(output, audio, 0);
    auto *handler = obs_output_get_signal_handler(output);
    if (!handler)
      return fail("signal handler get failed");
    for (auto &signal : signals)
      signal_handler_connect(handler, signal.name, Callback, &signal);
    connected = true;
    {
      std::lock_guard<std::mutex> lock(mutex);
      status = "starting";
      error.clear();
      busy = pending = true;
      streaming = false;
      stopSeen = false;
      began = std::chrono::steady_clock::now();
    }
    if (!obs_output_start(output)) {
      // A synchronous start failure does not schedule a stop callback.
      {
        std::lock_guard<std::mutex> lock(mutex);
        pending = false;
        stopSeen = true;
      }
      return fail("output start failed");
    }
    return {{"result", "OK"}};
  }
  Json Status() const {
    std::lock_guard<std::mutex> lock(mutex);
    const bool active = output && obs_output_active(output);
    Json result{{"active", active}, {"status", status}, {"error", error}, {"busy", busy}, {"streaming", streaming}};
    if (active) {
      result["duration"] = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now() - began).count();
      result["connectTime"] = obs_output_get_connect_time_ms(output);
      result["bytes"] = obs_output_get_total_bytes(output);
      result["frames"] = obs_output_get_total_frames(output);
      result["congestion"] = obs_output_get_congestion(output);
      result["dropped"] = obs_output_get_frames_dropped(output);
    }
    return result;
  }
};

Substream::Substream() : impl_(std::make_unique<Impl>()) {}
Substream::~Substream() {
  try {
    impl_->Shutdown();
  } catch (...) {
    impl_.release();
  }
}
bool Substream::IsActive() const { return impl_->IsActive(); }
void Substream::Shutdown(std::chrono::steady_clock::time_point deadline) { impl_->Shutdown(deadline); }
Substream::Json Substream::Operation(const std::string &operation, const Json &args) {
  if (!args.is_array() || args.size() != (operation == "substream.start" ? 1U : 0U))
    throw Error("invalid_argument", "Invalid substream arguments");
  if (operation == "substream.enumEncoderTypes") {
    Json video = Json::array(), audio = Json::array();
    const char *id = nullptr;
    for (size_t i = 0; obs_enum_encoder_types(i, &id); ++i) {
      const auto *name = obs_encoder_get_display_name(id);
      Json encoder{{"id", id}, {"name", name ? name : id}};
      if (obs_get_encoder_type(id) == OBS_ENCODER_AUDIO)
        audio.push_back(encoder);
      else if (obs_get_encoder_type(id) == OBS_ENCODER_VIDEO)
        video.push_back(encoder);
    }
    return {{"encoders", {{"video", video}, {"audio", audio}}}};
  }
  if (operation == "substream.start")
    return impl_->Start(args.at(0));
  if (operation == "substream.stop") {
    impl_->Shutdown();
    return {{"result", "OK"}};
  }
  if (operation == "substream.status")
    return impl_->Status();
  throw Error("unsupported_operation", "Unknown substream operation");
}

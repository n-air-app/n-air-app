#include "source-audio.hpp"
#include "backend-error.hpp"

#include <windows.h>
#include <wincrypt.h>
#include <media-io/audio-resampler.h>
#include <array>
#include <utility>
#include <vector>

namespace bridge_audio
{
  namespace
  {
    constexpr uint32_t OutputRate = 16000;
    constexpr uint64_t MaxSafeId = 9007199254740991ULL;
    constexpr const char *StateSignals[] = {"mute", "enable", "remove", "push_to_mute_changed", "push_to_talk_changed"};
    using SourceRef = std::unique_ptr<obs_source_t, decltype(&obs_source_release)>;

    bool Blocked(obs_source_t *source)
    {
      return obs_source_removed(source) || obs_source_muted(source) || !obs_source_enabled(source);
    }

    std::string Base64(const uint8_t *bytes, DWORD count)
    {
      constexpr DWORD flags = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
      DWORD length = 0;
      if (!CryptBinaryToStringA(bytes, count, flags, nullptr, &length))
        throw bridge_backend::Error("audio_capture_failed", "Cannot size PCM reply");
      std::string text(length, '\0');
      if (!CryptBinaryToStringA(bytes, count, flags, text.data(), &length))
        throw bridge_backend::Error("audio_capture_failed", "Cannot encode PCM reply");
      text.resize(length); // The successful write's length does not include the NUL.
      return text;
    }
  }

  struct SourceAudio::Capture
  {
    Capture(uint64_t id, obs_source_t *source, const obs_audio_info &info)
        : id(id), identity(source), weak(obs_source_get_weak_source(source), obs_weak_source_release),
          input{info.samples_per_sec, AUDIO_FORMAT_FLOAT_PLANAR, info.speakers},
          channels(get_audio_channels(info.speakers)), limit(info.samples_per_sec / 2)
    {
      if (!channels || !limit)
        throw bridge_backend::Error("audio_capture_failed", "Invalid source audio format");
      for (size_t ch = 0; ch < channels; ++ch)
      {
        pending[ch].reserve(limit);
        work[ch].reserve(limit);
      }
      ResetConverter();
    }

    void ResetConverter()
    {
      const resample_info output{OutputRate, AUDIO_FORMAT_16BIT, SPEAKERS_MONO};
      converter.reset(audio_resampler_create(&output, &input));
      if (!converter)
        throw bridge_backend::Error("audio_capture_failed", "Cannot initialize the PCM resampler");
    }

    void Discard()
    {
      for (size_t ch = 0; ch < channels; ++ch)
        pending[ch].clear();
      discontinuity = true;
    }

    void Invalidate()
    {
      Discard();
      ++privacyEpoch;
    }

    const uint64_t id;
    // Comparison only; the weak ref must be upgraded to use the source on the request thread.
    obs_source_t *const identity;
    const std::unique_ptr<obs_weak_source_t, decltype(&obs_weak_source_release)> weak;
    const resample_info input;
    const size_t channels;
    const size_t limit;
    std::array<std::vector<float>, MAX_AUDIO_CHANNELS> pending, work;
    bool discontinuity = false;
    uint64_t privacyEpoch = 0;
    std::unique_ptr<audio_resampler_t, decltype(&audio_resampler_destroy)> converter{nullptr, audio_resampler_destroy};
  };

  SourceAudio::SourceAudio() = default;
  SourceAudio::~SourceAudio() { Stop(); }

  uint64_t SourceAudio::Start(obs_source_t *source)
  {
    if (obs_source_removed(source))
      throw bridge_backend::Error("invalid_reference", "Source has been removed");
    if (obs_source_get_type(source) != OBS_SOURCE_TYPE_INPUT || !(obs_source_get_output_flags(source) & OBS_SOURCE_AUDIO))
      throw bridge_backend::Error("invalid_argument", "Expected an audio input source");
    obs_audio_info info{};
    if (!obs_get_audio_info(&info))
      throw bridge_backend::Error("not_initialized", "Audio is not initialized");
    if (nextId_ == MaxSafeId)
      throw bridge_backend::Error("audio_capture_failed", "Capture IDs exhausted");
    auto next = std::make_unique<Capture>(nextId_ + 1, source, info);
    Stop();
    {
      std::lock_guard lock(mutex_);
      capture_ = std::move(next);
    }
    auto *signals = obs_source_get_signal_handler(source);
    for (const auto *signal : StateSignals)
      signal_handler_connect(signals, signal, OnSourceState, this);
    obs_source_add_audio_capture_callback(source, OnAudio, this);
    return ++nextId_;
  }

  void SourceAudio::OnAudio(void *context, obs_source_t *source, const audio_data *audio, bool muted)
  {
    auto &self = *static_cast<SourceAudio *>(context);
    std::lock_guard lock(self.mutex_);
    auto *capture = self.capture_.get();
    if (!capture || capture->identity != source)
      return;
    if (muted || Blocked(source))
    {
      capture->Invalidate();
      return;
    }
    const auto frames = audio->frames;
    if (!frames)
      return;
    // OBS delivers filtered float-planar samples in its configured mix layout.
    // Keep only recent audio when the consumer falls behind. No allocation,
    // resampling, or JSON work on the producer thread.
    if (frames > capture->limit - capture->pending[0].size())
      capture->Discard();
    if (frames > capture->limit)
      return;
    for (size_t ch = 0; ch < capture->channels; ++ch)
    {
      if (!audio->data[ch])
      {
        capture->Discard();
        return;
      }
      const auto *samples = reinterpret_cast<const float *>(audio->data[ch]);
      auto &plane = capture->pending[ch];
      plane.insert(plane.end(), samples, samples + frames);
    }
  }

  void SourceAudio::OnSourceState(void *context, calldata_t *data)
  {
    auto &self = *static_cast<SourceAudio *>(context);
    std::lock_guard lock(self.mutex_);
    if (self.capture_ && self.capture_->identity == calldata_ptr(data, "source"))
      self.capture_->Invalidate();
  }

  std::string SourceAudio::Read(uint64_t id)
  {
    if (!capture_ || capture_->id != id)
      return {};
    auto &capture = *capture_;
    SourceRef source(obs_weak_source_get_source(capture.weak.get()), obs_source_release);
    if (!source || obs_source_removed(source.get()))
    {
      Stop();
      return {};
    }

    uint64_t epoch;
    bool reset;
    {
      std::lock_guard lock(mutex_);
      if (Blocked(source.get()))
      {
        capture.Invalidate();
        return {};
      }
      if (capture.pending[0].empty())
        return {};
      for (size_t ch = 0; ch < capture.channels; ++ch)
      {
        capture.work[ch].clear();
        capture.work[ch].swap(capture.pending[ch]);
      }
      epoch = capture.privacyEpoch;
      reset = std::exchange(capture.discontinuity, false);
    }

    // Conversion is synchronous on the requesting thread, outside the queue lock.
    // Reset filter history after mutes/gaps so it cannot bleed into later reads.
    if (reset || !capture.converter)
      capture.ResetConverter();
    const uint8_t *input[MAX_AV_PLANES]{};
    for (size_t ch = 0; ch < capture.channels; ++ch)
      input[ch] = reinterpret_cast<const uint8_t *>(capture.work[ch].data());
    uint8_t *output[MAX_AV_PLANES]{};
    uint32_t frames = 0;
    uint64_t offset = 0;
    if (!audio_resampler_resample(capture.converter.get(), output, &frames, &offset, input,
                                  static_cast<uint32_t>(capture.work[0].size())))
    {
      capture.converter.reset();
      throw bridge_backend::Error("audio_capture_failed", "Cannot convert source PCM");
    }
    auto encoded = frames ? Base64(output[0], frames * 2) : std::string{}; // Windows S16 is little-endian.
    {
      std::lock_guard lock(mutex_);
      if (Blocked(source.get()))
        capture.Invalidate();
      if (epoch != capture.privacyEpoch)
        return {};
    }
    return encoded;
  }

  void SourceAudio::Stop(uint64_t id)
  {
    if (capture_ && capture_->id == id)
      Stop();
  }

  void SourceAudio::StopFor(obs_source_t *source)
  {
    if (capture_ && capture_->identity == source)
      Stop();
  }

  void SourceAudio::Stop()
  {
    std::unique_ptr<Capture> previous;
    {
      std::lock_guard lock(mutex_);
      previous = std::move(capture_);
    }
    if (!previous)
      return;
    SourceRef source(obs_weak_source_get_source(previous->weak.get()), obs_source_release);
    if (!source)
      return; // libobs owns teardown; its callbacks can only see the stable manager.
    // These calls wait for in-flight callbacks, so never hold mutex_ across them.
    obs_source_remove_audio_capture_callback(source.get(), OnAudio, this);
    auto *signals = obs_source_get_signal_handler(source.get());
    for (const auto *signal : StateSignals)
      signal_handler_disconnect(signals, signal, OnSourceState, this);
  }
}

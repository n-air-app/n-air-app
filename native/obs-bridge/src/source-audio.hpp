#pragma once

#include <obs.h>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>

namespace bridge_audio
{
  // Request-thread API. Keep this object alive until after obs_shutdown(); an
  // expiring weak source may still be finishing its own callback teardown.
  class SourceAudio
  {
  public:
    SourceAudio();
    ~SourceAudio();
    uint64_t Start(obs_source_t *source);
    std::string Read(uint64_t id);
    void Stop(uint64_t id);
    void StopFor(obs_source_t *source);
    void Stop();

  private:
    struct Capture;
    static void OnAudio(void *context, obs_source_t *source, const audio_data *audio, bool muted);
    static void OnSourceState(void *context, calldata_t *data);

    std::mutex mutex_;
    std::unique_ptr<Capture> capture_;
    uint64_t nextId_ = 0;
  };
}

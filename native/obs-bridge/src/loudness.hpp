#pragma once

#include <nlohmann/json.hpp>
#include <memory>

struct obs_audio_info2;

namespace bridge_backend
{

    // Owned by the backend request thread. No audio callback or worker runs without a meter.
    class Loudness
    {
    public:
        Loudness();
        ~Loudness();
        nlohmann::json Operation(const std::string &operation, const nlohmann::json &args);
        bool ResetAudio(const obs_audio_info2 &info);
        void Stop();

    private:
        struct Meter;
        std::unique_ptr<Meter> meter_;
        uint64_t id_ = 0;
    };

}
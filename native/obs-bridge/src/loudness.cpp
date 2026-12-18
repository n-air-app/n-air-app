#include "loudness.hpp"
#include "backend-error.hpp"

#include <obs.h>
#include <ebur128.h>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <vector>

namespace bridge_backend
{
    namespace
    {

        struct StateDeleter
        {
            void operator()(ebur128_state *state) const { ebur128_destroy(&state); }
        };

        struct Sample
        {
            double momentary = NAN, shortTerm = NAN, integrated = NAN, range = NAN;
        };

        Json Value(double value) { return std::isfinite(value) ? Json(value) : Json(nullptr); }

    }

    struct Loudness::Meter
    {
        explicit Meter(size_t mix) : track(mix)
        {
            obs_audio_info info{};
            if (!obs_get_audio_info(&info))
                throw Error("not_initialized", "Audio is not initialized");
            rate = info.samples_per_sec;
            channels = get_audio_channels(info.speakers);
            state.reset(ebur128_init(channels, rate, EBUR128_MODE_I | EBUR128_MODE_LRA | EBUR128_MODE_HISTOGRAM));
            if (!state)
                throw Error("loudness_init_failed", "Cannot initialize libebur128");
            // libebur128's defaults describe 5.1. OBS also has layouts with LFE or rear center at other indices.
            if (info.speakers == SPEAKERS_2POINT1)
                ebur128_set_channel(state.get(), 2, EBUR128_UNUSED);
            if (info.speakers == SPEAKERS_4POINT0)
                ebur128_set_channel(state.get(), 3, EBUR128_Mp180);
            if (info.speakers == SPEAKERS_4POINT1)
                ebur128_set_channel(state.get(), 4, EBUR128_Mp180);
            if (info.speakers == SPEAKERS_7POINT1)
            {
                ebur128_set_channel(state.get(), 4, EBUR128_Mp135);
                ebur128_set_channel(state.get(), 5, EBUR128_Mm135);
                ebur128_set_channel(state.get(), 6, EBUR128_Mp090);
                ebur128_set_channel(state.get(), 7, EBUR128_Mm090);
            }
            pending.reserve(static_cast<size_t>(rate) * channels);
            work.reserve(pending.capacity());
            worker = std::thread([this]
                                 { Run(); });
            obs_add_raw_audio_callback(track, nullptr, OnAudio, this);
        }

        ~Meter()
        {
            // Removal waits for callbacks. Do not hold the queue lock across it.
            obs_remove_raw_audio_callback(track, OnAudio, this);
            {
                std::lock_guard lock(queueMutex);
                stopping = true;
            }
            ready.notify_one();
            worker.join();
        }

        Json Read()
        {
            Sample sample;
            {
                std::lock_guard lock(sampleMutex);
                sample = latest;
            }
            return {{"momentary", Value(sample.momentary)}, {"shortTerm", Value(sample.shortTerm)}, {"integrated", Value(sample.integrated)}, {"range", Value(sample.range)}};
        }

        const size_t track;

    private:
        static void OnAudio(void *param, size_t, audio_data *audio)
        {
            auto &meter = *static_cast<Meter *>(param);
            std::lock_guard lock(meter.queueMutex);
            auto &samples = meter.pending;
            const size_t count = static_cast<size_t>(audio->frames) * meter.channels;
            // Never allocate or calculate loudness in the OBS audio callback.
            if (!count || count > samples.capacity() - samples.size())
                return;
            const auto offset = samples.size();
            samples.resize(offset + count);
            for (size_t ch = 0; ch < meter.channels; ++ch)
            {
                const auto *plane = reinterpret_cast<const float *>(audio->data[ch]);
                for (size_t frame = 0; frame < audio->frames; ++frame)
                    samples[offset + frame * meter.channels + ch] = plane ? plane[frame] : 0.0f;
            }
            meter.ready.notify_one();
        }

        void Run()
        {
            uint64_t frames = 0, published = 0;
            for (;;)
            {
                {
                    std::unique_lock lock(queueMutex);
                    ready.wait(lock, [this]
                               { return stopping || !pending.empty(); });
                    if (stopping)
                        return;
                    work.swap(pending);
                }
                const auto count = work.size() / channels;
                ebur128_add_frames_float(state.get(), work.data(), count);
                work.clear();
                frames += count;
                if (frames - published < rate / 10)
                    continue;
                published = frames;
                Sample sample;
                if (frames >= rate * 4 / 10)
                    ebur128_loudness_momentary(state.get(), &sample.momentary);
                if (frames >= rate * 3)
                    ebur128_loudness_shortterm(state.get(), &sample.shortTerm);
                ebur128_loudness_global(state.get(), &sample.integrated);
                if (frames >= rate * 3 && std::isfinite(sample.integrated))
                    ebur128_loudness_range(state.get(), &sample.range);
                std::lock_guard lock(sampleMutex);
                latest = sample;
            }
        }

        uint32_t rate = 0, channels = 0;
        std::unique_ptr<ebur128_state, StateDeleter> state;
        std::mutex queueMutex, sampleMutex;
        std::condition_variable ready;
        bool stopping = false;
        Sample latest;
        std::vector<float> pending, work;
        std::thread worker;
    };

    Loudness::Loudness() = default;
    Loudness::~Loudness() = default;
    void Loudness::Stop() { meter_.reset(); }

    bool Loudness::ResetAudio(const obs_audio_info2 &info)
    {
        if (!meter_)
            return obs_reset_audio2(&info);
        const auto track = meter_->track;
        Stop(); // libobs cannot reset audio with a raw mix callback attached.
        const bool reset = obs_reset_audio2(&info);
        try
        {
            meter_ = std::make_unique<Meter>(track);
        }
        catch (const std::exception &error)
        {
            blog(LOG_WARNING, "Cannot restart loudness meter after audio reset: %s", error.what());
        }
        return reset;
    }

    Json Loudness::Operation(const std::string &operation, const Json &args)
    {
        if ((operation == "loudness.supported" || operation == "loudness.destroyAll") && args.empty())
        {
            if (operation == "loudness.supported")
                return true;
            Stop();
            return nullptr;
        }
        if (args.size() != 1 || !args[0].is_number_unsigned())
            throw Error("invalid_argument", "Expected a loudness track or meter ID");
        const auto value = args[0].get<uint64_t>();
        if (operation == "loudness.create")
        {
            if (value >= MAX_AUDIO_MIXES)
                throw Error("invalid_argument", "Invalid loudness track");
            Stop();
            meter_ = std::make_unique<Meter>(static_cast<size_t>(value));
            return {{"meterId", ++id_}};
        }
        if (operation == "loudness.destroy")
        {
            if (value == id_)
                Stop();
            return nullptr;
        }
        if (operation == "loudness.get")
        {
            if (!meter_ || value != id_)
                throw Error("invalid_reference", "Loudness meter is no longer active");
            return meter_->Read();
        }
        throw Error("unsupported_operation", "Loudness operation is not implemented");
    }

}
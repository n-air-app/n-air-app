#pragma once

#include <nlohmann/json.hpp>
#include <algorithm>
#include <cctype>
#include <map>
#include <string>
#include <vector>

// No libobs/GPU dependency. Properties are a snapshot of the registered encoder,
// not a schema inferred from its vendor name. Advanced documents never enter here.
namespace bridge_encoder
{
    using Json = nlohmann::json;
    struct Choice
    {
        std::string label;
        Json value;
    };
    struct Property
    {
        enum Kind
        {
            String,
            Integer,
            Boolean,
            List
        } kind;
        std::vector<Choice> choices;
    };
    using Properties = std::map<std::string, Property>;
    inline std::string Lower(std::string value)
    {
        std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c)
                       { return static_cast<char>(std::tolower(c)); });
        return value;
    }
    inline bool Set(Json &data, const Properties &properties, const char *key, const Json &value)
    {
        const auto it = properties.find(key);
        if (it == properties.end())
            return false;
        const auto &property = it->second;
        if (property.kind == Property::List)
        {
            for (const auto &choice : property.choices)
                if (choice.value == value)
                {
                    data[key] = value;
                    return true;
                }
            return false;
        }
        if ((property.kind == Property::String && value.is_string()) || (property.kind == Property::Integer && value.is_number_integer()) || (property.kind == Property::Boolean && value.is_boolean()))
        {
            data[key] = value;
            return true;
        }
        return false;
    }
    inline bool ChoiceValue(Json &data, const Properties &properties, const char *key, const std::string &value)
    {
        if (Set(data, properties, key, value))
            return true;
        const auto it = properties.find(key);
        if (it == properties.end() || it->second.kind != Property::List)
            return false;
        // Legacy AMF uses integer enum values. Use the registered labels, never guess
        // enum ordinals (they differ between supplier/plugin versions).
        for (const auto &choice : it->second.choices)
            if (Lower(choice.label) == Lower(value))
                return Set(data, properties, key, choice.value);
        return false;
    }
    inline void VendorChoice(Json &data, const Properties &properties, const char *modern,
                             const char *legacy, const std::string &value)
    {
        if (properties.count(modern))
            ChoiceValue(data, properties, modern, value);
        else
            ChoiceValue(data, properties, legacy, value);
    }
    inline std::string QsvUsage(const std::string &value)
    {
        const auto lower = Lower(value);
        if (lower == "quality" || lower == "veryslow")
            return "TU1";
        if (lower == "slower")
            return "TU2";
        if (lower == "slow")
            return "TU3";
        if (lower == "balanced" || lower == "medium")
            return "TU4";
        if (lower == "fast")
            return "TU5";
        if (lower == "faster")
            return "TU6";
        if (lower == "speed" || lower == "veryfast")
            return "TU7";
        return value;
    }
    inline bool Hevc(const std::string &id) { return id.find("hevc") != std::string::npos || id.find("h265") != std::string::npos; }
    inline bool Av1(const std::string &id) { return id.find("av1") != std::string::npos; }
    inline std::string SavedNvencPreset(bool modernSaved, bool legacySaved, const std::string &modern)
    {
        return modernSaved || !legacySaved ? modern : "";
    }
    inline void NvencPreset(Json &data, const Properties &properties, const std::string &id,
                            const std::string &modern, const std::string &legacy)
    {
        if (!modern.empty() && Set(data, properties, "preset2", modern))
            return;
        if (legacy.empty())
            return; // Let encoder defaults supply preset/tune/multipass.
        if (!properties.count("preset2"))
        {
            ChoiceValue(data, properties, "preset", legacy);
            return;
        }
        const auto value = Lower(legacy);
        if (Set(data, properties, "preset2", value))
            return;
        // FFmpeg's deprecated presets use its own migration. The hidden "preset"
        // key is explicitly supported by OBS 30's ffmpeg NVENC implementation.
        if (id == "ffmpeg_nvenc" || id == "ffmpeg_hevc_nvenc")
        {
            if (value == "mq" || value == "hq" || value == "hp" || value == "default" || value == "ll" || value == "llhq" || value == "llhp")
                data["preset"] = value;
            return;
        }
        // Match OBS 30 texture NVENC's H.264/HEVC legacy migration, including tune
        // and multipass. AV1 has no legacy migration in libobs: use H.264 policy.
        std::string preset, tune = "hq", multipass = "disabled";
        if (value == "hq" || value == "mq")
        {
            preset = Hevc(id) ? "p6" : "p5";
            if (value == "mq")
                multipass = "qres";
        }
        else if (value == "default")
            preset = Hevc(id) ? "p5" : "p3";
        else if (value == "hp")
            preset = "p1";
        else if (value == "ll" || value == "llhq" || value == "llhp")
        {
            preset = value == "llhq" ? "p4" : value == "llhp" ? "p2"
                                                              : "p3";
            tune = "ll";
        }
        if (!preset.empty() && Set(data, properties, "preset2", preset))
        {
            Set(data, properties, "tune", tune);
            Set(data, properties, "multipass", multipass);
        }
    }
    struct SimpleConfig
    {
        bool stream = true;
        bool advanced = false;
        bool lowCpu = false;
        int bitrate = 2500;
        int qp = 23;
        int nvencBFrames = 2;
        std::string preset = "veryfast", profile = "main", x264Options;
        std::string nvencPreset, nvencLegacy, qsvPreset, amdPreset;
    };
    inline Json SimpleSettings(const std::string &id, const Properties &properties, const SimpleConfig &config)
    {
        Json data = Json::object();
        const bool x264 = id == "obs_x264", qsv = id.find("qsv") != std::string::npos;
        const bool nvenc = id.find("nvenc") != std::string::npos, amf = id.find("amf") != std::string::npos;
        const auto control = config.stream ? "CBR" : x264 ? "CRF"
                                                          : "CQP";
        VendorChoice(data, properties, "rate_control", "RateControlMethod", control);
        Set(data, properties, "bitrate", config.stream ? config.bitrate : 0);
        Set(data, properties, "keyint_sec", 2);
        if (x264)
        {
            Set(data, properties, "preset", config.stream ? config.preset : config.lowCpu ? "ultrafast"
                                                                                          : "veryfast");
            Set(data, properties, "profile", config.stream ? config.profile : "high");
            if (config.stream && config.advanced)
                Set(data, properties, "x264opts", config.x264Options);
            if (!config.stream)
            {
                Set(data, properties, "crf", config.qp);
                Set(data, properties, "use_bufsize", true);
            }
        }
        else if (nvenc)
        {
            NvencPreset(data, properties, id, config.stream && config.advanced ? config.nvencPreset : "",
                        config.stream ? (config.advanced ? config.nvencLegacy : "") : "hq");
            Set(data, properties, "profile", Hevc(id) || Av1(id) ? "main" : config.stream ? config.profile
                                                                                          : "high");
            if (config.stream && config.advanced)
                Set(data, properties, "bf", config.nvencBFrames);
            if (!config.stream)
                Set(data, properties, "cqp", config.qp);
        }
        else if (qsv)
        {
            if (config.stream && config.advanced && !config.qsvPreset.empty())
            {
                if (!ChoiceValue(data, properties, "target_usage", config.qsvPreset))
                    ChoiceValue(data, properties, "target_usage", QsvUsage(config.qsvPreset));
            }
            Set(data, properties, "profile", Hevc(id) || Av1(id) ? "main" : "high");
            if (!config.stream)
            {
                // AV1 only supports CQP; never switch it to ICQ based on another codec.
                if (!Av1(id) && Set(data, properties, "rate_control", "ICQ"))
                    Set(data, properties, "icq_quality", config.qp);
                else if (!Set(data, properties, "cqp", config.qp))
                    for (const auto *key : {"qpi", "qpp", "qpb"})
                        Set(data, properties, key, config.qp);
            }
        }
        else if (amf)
        {
            VendorChoice(data, properties, "preset", "QualityPreset",
                         config.stream && config.advanced && !config.amdPreset.empty() ? config.amdPreset : "quality");
            VendorChoice(data, properties, "profile", "Profile", Hevc(id) || Av1(id) ? "main" : "high");
            if (config.stream)
                Set(data, properties, "bf", 3);
            else
            {
                if (!Set(data, properties, "cqp", config.qp))
                    for (const auto *key : {"QP.IFrame", "QP.PFrame", "QP.BFrame"})
                        Set(data, properties, key, config.qp);
            }
        }
        return data;
    }
    inline std::vector<std::string> VideoCandidates(const std::string &requested, bool independentRecording)
    {
        if (requested == "nvenc")
            return independentRecording
                       ? std::vector<std::string>{"jim_nvenc", "ffmpeg_nvenc"}
                       : std::vector<std::string>{"ffmpeg_nvenc"};
        static const std::map<std::string, std::string> aliases{{"x264", "obs_x264"}, {"x264_lowcpu", "obs_x264"}, {"qsv", "obs_qsv11_v2"}, {"qsv_av1", "obs_qsv11_av1"}, {"nvenc_hevc", "jim_hevc_nvenc"}, {"nvenc_av1", "jim_av1_nvenc"}, {"amd", "h264_texture_amf"}, {"amd_hevc", "h265_texture_amf"}, {"amd_av1", "av1_texture_amf"}};
        const auto it = aliases.find(requested);
        return {it == aliases.end() ? requested : it->second};
    }
    inline Json VideoSettings(const std::string &id, const Properties &properties,
                              const SimpleConfig *simple, const Json &advanced)
    {
        return simple ? SimpleSettings(id, properties, *simple) : advanced;
    }
    template <typename Registered, typename Create>
    inline auto CreateVideo(const std::string &requested, bool recording, Registered registered, Create create)
        -> decltype(create(requested))
    {
        for (const auto &id : VideoCandidates(requested, recording))
        {
            if (!registered(id))
                continue;
            if (auto encoder = create(id))
                return encoder;
        }
        return nullptr;
    }
    // Creation only allocates libobs's wrapper. Prepare must bind the video mix
    // and perform actual initialization before a candidate can be accepted.
    // Release also detaches the candidate from any output holding a reference.
    template <typename Registered, typename Create, typename Prepare, typename Release>
    inline auto CreateInitializedVideo(const std::string &requested, bool recording,
                                       Registered registered, Create create, Prepare prepare, Release release)
        -> decltype(create(requested))
    {
        return CreateVideo(requested, recording, registered, [&](const std::string &id)
                           {
    auto encoder = create(id);
    if (!encoder) return encoder;
    try {
      if (prepare(encoder)) return encoder;
    } catch (...) {
      release(encoder);
      throw;
    }
    release(encoder);
    return decltype(encoder)(nullptr); });
    }
    // Preserve the configured canvas quality unless an individual valid filter was
    // explicitly supplied. Enum values are supplied by the libobs caller.
    inline int ScaleFilter(int individual, int canvas, int disable, int last)
    {
        return individual > disable && individual <= last ? individual : canvas;
    }
    inline bool GpuScale(bool stock, bool texture, bool rescale) { return stock && texture && rescale; }
}

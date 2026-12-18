#include "encoder-config.hpp"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>
#include <functional>
#include <stdexcept>

using namespace bridge_encoder;
Property List(std::initializer_list<const char *> values)
{
    Property result{Property::List, {}};
    for (const auto *value : values)
        result.choices.push_back({value, value});
    return result;
}
Properties Nvenc(bool modern = true)
{
    Properties properties{{"rate_control", List({"CBR", "CQP"})}, {"bitrate", {Property::Integer, {}}}, {"keyint_sec", {Property::Integer, {}}}, {"profile", List({"high", "main"})}, {"cqp", {Property::Integer, {}}}};
    if (modern)
    {
        properties["preset2"] = List({"p1", "p2", "p3", "p4", "p5", "p6", "p7"});
        properties["tune"] = List({"hq", "ll", "ull"});
        properties["multipass"] = List({"disabled", "qres", "fullres"});
    }
    else
        properties["preset"] = List({"hq", "mq", "hp", "default", "ll", "llhq", "llhp"});
    properties["bf"] = {Property::Integer, {}};
    return properties;
}
int main()
{
    assert(SavedNvencPreset(false, true, "p5").empty());
    assert(SavedNvencPreset(true, true, "p7") == "p7");
    assert(SavedNvencPreset(false, false, "p5") == "p5");
    assert(SavedNvencPreset(true, true, "").empty());
    const auto properties = Nvenc();
    for (const auto *id : {"jim_nvenc", "jim_hevc_nvenc", "jim_av1_nvenc"})
    {
        for (const auto *legacy : {"hq", "mq", "default", "hp", "ll", "llhq", "llhp"})
        {
            Json settings = Json::object();
            NvencPreset(settings, properties, id, "", legacy);
            assert(settings.contains("preset2") && !settings.contains("preset"));
            assert(settings["multipass"] == (std::string(legacy) == "mq" ? "qres" : "disabled"));
            assert(settings["tune"] == (std::string(legacy).find("ll") == 0 ? "ll" : "hq"));
            if (std::string(legacy) == "hq")
                assert(settings["preset2"] == (Hevc(id) ? "p6" : "p5"));
            if (std::string(legacy) == "default")
                assert(settings["preset2"] == (Hevc(id) ? "p5" : "p3"));
            Json modern = Json::object();
            NvencPreset(modern, properties, id, "p7", legacy);
            assert(modern == Json({{"preset2", "p7"}}));
        }
    }
    Json invalid = Json::object();
    NvencPreset(invalid, properties, "jim_nvenc", "invalid", "invalid");
    assert(invalid.empty());
    Json old = Json::object();
    NvencPreset(old, Nvenc(false), "jim_nvenc", "p5", "mq");
    assert(old == Json({{"preset", "mq"}}));
    Json ffmpeg = Json::object();
    NvencPreset(ffmpeg, properties, "ffmpeg_nvenc", "", "mq");
    assert(ffmpeg == Json({{"preset", "mq"}}));
    for (const auto *id : {"jim_nvenc", "ffmpeg_nvenc"})
    {
        Json explicitModern = Json::object();
        NvencPreset(explicitModern, properties, id, "p3", "llhq");
        assert(explicitModern == Json({{"preset2", "p3"}}));
    }
    SimpleConfig config;
    config.advanced = true;
    config.nvencPreset = "p6";
    config.nvencLegacy = "llhp";
    config.x264Options = "must-not-leak";
    auto settings = SimpleSettings("jim_nvenc", properties, config);
    assert(settings["preset2"] == "p6" && !settings.contains("x264opts"));
    assert(!settings.contains("crf") && !settings.contains("cqp"));
    assert(config.nvencBFrames == 2 && settings["bf"] == 2);
    for (const auto *id : {"jim_nvenc", "ffmpeg_nvenc"})
    {
        for (int frames : {0, 2, 4})
        {
            config.nvencBFrames = frames;
            assert(SimpleSettings(id, properties, config)["bf"] == frames);
        }
        auto missing = properties;
        missing.erase("bf");
        assert(!SimpleSettings(id, missing, config).contains("bf"));
        missing["bf"] = {Property::Boolean, {}};
        assert(!SimpleSettings(id, missing, config).contains("bf"));
        config.advanced = false;
        auto defaults = Json({{"bf", 3}});
        const auto basic = SimpleSettings(id, properties, config);
        defaults.update(basic);
        assert(!basic.contains("bf") && defaults["bf"] == 3);
        config.advanced = true;
        config.stream = false;
        const auto recording = SimpleSettings(id, properties, config);
        defaults.update(recording);
        assert(!recording.contains("bf") && defaults["bf"] == 3);
        config.stream = true;
    }
    config.nvencBFrames = 2;
    config.stream = false;
    config.qp = 17;
    settings = SimpleSettings("jim_hevc_nvenc", properties, config);
    assert(settings["preset2"] == "p6" && settings["profile"] == "main" && settings["cqp"] == 17);
    auto av1 = properties;
    av1.erase("profile");
    assert(!SimpleSettings("jim_av1_nvenc", av1, config).contains("profile"));
    config.stream = true;
    config.qsvPreset = "quality";
    Properties qsv{{"target_usage", List({"TU1", "TU2", "TU3", "TU4", "TU5", "TU6", "TU7"})},
                   {"rate_control", List({"CBR", "CQP", "ICQ"})},
                   {"icq_quality", {Property::Integer, {}}},
                   {"cqp", {Property::Integer, {}}}};
    assert(SimpleSettings("obs_qsv11", qsv, config)["target_usage"] == "TU1");
    assert(SimpleSettings("obs_qsv11_v2", qsv, config)["target_usage"] == "TU1");
    assert(!SimpleSettings("obs_qsv11_v2", qsv, config).contains("bf"));
    config.qsvPreset = "balanced";
    assert(SimpleSettings("obs_qsv11", qsv, config)["target_usage"] == "TU4");
    config.qsvPreset = "speed";
    assert(SimpleSettings("obs_qsv11", qsv, config)["target_usage"] == "TU7");
    assert(QsvUsage("slower") == "TU2" && QsvUsage("slow") == "TU3");
    assert(QsvUsage("fast") == "TU5" && QsvUsage("faster") == "TU6");
    qsv["target_usage"] = List({"quality", "balanced", "speed"});
    assert(SimpleSettings("obs_qsv11", qsv, config)["target_usage"] == "speed");
    config.stream = false;
    assert(SimpleSettings("obs_qsv11", qsv, config)["rate_control"] == "ICQ");
    assert(SimpleSettings("obs_qsv11_av1", qsv, config)["rate_control"] == "CQP");
    qsv["rate_control"] = List({"CBR", "CQP"});
    qsv.erase("cqp");
    for (const auto *key : {"qpi", "qpp", "qpb"})
        qsv[key] = {Property::Integer, {}};
    settings = SimpleSettings("obs_qsv11", qsv, config);
    for (const auto *key : {"qpi", "qpp", "qpb"})
        assert(settings[key] == 17);
    assert(!settings.contains("cqp") && !settings.contains("preset"));
    Properties amf{{"preset", List({"quality", "balanced", "speed"})}, {"rate_control", List({"CBR", "CQP"})}, {"profile", List({"high", "main", "baseline"})}, {"cqp", {Property::Integer, {}}}, {"bf", {Property::Integer, {}}}};
    settings = SimpleSettings("h264_texture_amf", amf, config);
    assert(settings["preset"] == "quality" && settings["cqp"] == 17 && !settings.contains("QualityPreset"));
    amf.erase("profile");
    amf.erase("bf");
    settings = SimpleSettings("h265_texture_amf", amf, config);
    assert(!settings.contains("profile") && !settings.contains("bf"));
    amf["profile"] = List({"main"});
    assert(SimpleSettings("av1_texture_amf", amf, config)["profile"] == "main");
    // Synthetic older supplier registration: enum numbers are arbitrary on
    // purpose. Never derive them from modern string choices.
    Properties supplier{{"QualityPreset", {Property::List, {{"Quality", 87}, {"Speed", 42}}}},
                        {"RateControlMethod", {Property::List, {{"CQP", 99}}}},
                        {"QP.IFrame", {Property::Integer, {}}}};
    settings = SimpleSettings("amd_amf_h264", supplier, config);
    assert(settings["QualityPreset"] == 87 && settings["RateControlMethod"] == 99 && settings["QP.IFrame"] == 17);
    assert(!settings.contains("preset") && !settings.contains("cqp"));
    assert(SimpleSettings("unknown", {}, config).empty());
    assert(!Set(settings, supplier, "QualityPreset", "bogus"));
    assert(!Set(settings, supplier, "QP.IFrame", "17"));
    assert((VideoCandidates("nvenc", true) == std::vector<std::string>{"jim_nvenc", "ffmpeg_nvenc"}));
    assert((VideoCandidates("nvenc", false) == std::vector<std::string>{"ffmpeg_nvenc"}));
    assert((VideoCandidates("ffmpeg_nvenc", true) == std::vector<std::string>{"ffmpeg_nvenc"}));
    assert(VideoCandidates("nvenc_av1", true)[0] == "jim_av1_nvenc");
    assert(VideoCandidates("qsv", false)[0] == "obs_qsv11_v2");
    assert(VideoCandidates("qsv", true)[0] == "obs_qsv11_v2");
    assert(VideoCandidates("obs_qsv11", false)[0] == "obs_qsv11");
    assert(VideoCandidates("obs_qsv11", true)[0] == "obs_qsv11");
    const Json advanced{{"preset2", "custom"}, {"profile", "main10"}, {"bf", 3}, {"unrecognized_supplier_key", 73}};
    for (const auto *id : {"jim_nvenc", "jim_hevc_nvenc", "jim_av1_nvenc", "h264_texture_amf", "obs_qsv11"})
        assert(VideoSettings(id, {}, nullptr, advanced) == advanced);
    int encoder = 0;
    std::vector<std::string> tried;
    auto qsvCreate = [&](const std::string &id) -> int *
    {
        tried.push_back(id);
        return &encoder;
    };
    assert(CreateVideo("qsv", false, [](const auto &id)
                       { return id == "obs_qsv11_v2"; }, qsvCreate) == &encoder);
    assert(tried == std::vector<std::string>{"obs_qsv11_v2"});
    tried.clear();
    assert(!CreateVideo("qsv", false, [](const auto &id)
                       { return id == "obs_qsv11"; }, qsvCreate));
    assert(tried.empty());
    assert(CreateVideo("obs_qsv11", false, [](const auto &id)
                       { return id == "obs_qsv11"; }, qsvCreate) == &encoder);
    assert(tried == std::vector<std::string>{"obs_qsv11"});
    tried.clear();
    auto create = [&](const std::string &id) -> int *
    {
        tried.push_back(id);
        return id == "ffmpeg_nvenc" ? &encoder : nullptr;
    };
    assert(CreateVideo("nvenc", true, [](const auto &)
                       { return true; }, create) == &encoder);
    assert((tried == std::vector<std::string>{"jim_nvenc", "ffmpeg_nvenc"}));
    tried.clear();
    assert(CreateVideo("nvenc", true, [](const auto &id)
                       { return id != "jim_nvenc"; }, create) == &encoder);
    assert((tried == std::vector<std::string>{"ffmpeg_nvenc"}));
    tried.clear();
    assert(CreateVideo("nvenc", false, [](const auto &)
                       { return true; }, create) == &encoder);
    assert((tried == std::vector<std::string>{"ffmpeg_nvenc"}));
    assert(CreateVideo("nvenc", true, [](const auto &)
                       { return true; }, [&](const auto &) -> int *
                       { return &encoder; }) == &encoder);
    assert(CreateVideo("nvenc", true, [](const auto &)
                       { return false; }, create) == nullptr);
    std::vector<Json> candidates;
    assert(CreateVideo("nvenc", true, [](const auto &)
                       { return true; }, [&](const std::string &id) -> int *
                       {
      candidates.push_back(SimpleSettings(id, properties, config));
      return id == "ffmpeg_nvenc" ? &encoder : nullptr; }) == &encoder);
    assert(candidates.size() == 2);
    assert(candidates[0]["preset2"] == "p5" && !candidates[0].contains("preset"));
    assert(candidates[1]["preset"] == "hq" && !candidates[1].contains("preset2"));
    // Both wrappers succeed: only actual initialization detects the bad texture
    // encoder. Model both the caller and output reference, with no callbacks or
    // output start until the candidate has been accepted.
    int texture = 0, cpu = 0, liveReferences = 0;
    int *attached = nullptr;
    std::vector<int *> released;
    tried.clear();
    candidates.clear();
    auto wrappers = [&](const std::string &id) -> int *
    {
        tried.push_back(id);
        candidates.push_back(SimpleSettings(id, properties, config));
        ++liveReferences;
        return id == "jim_nvenc" ? &texture : &cpu;
    };
    auto prepare = [&](int *value)
    {
        assert(!attached);
        attached = value;
        ++liveReferences;
        return value == &cpu;
    };
    auto release = [&](int *value)
    {
        assert(attached == value);
        attached = nullptr;
        liveReferences -= 2;
        released.push_back(value);
    };
    auto initialized = CreateInitializedVideo("nvenc", true, [](const auto &)
                                              { return true; }, wrappers, prepare, release);
    assert(initialized == &cpu && attached == &cpu && liveReferences == 2);
    assert((tried == std::vector<std::string>{"jim_nvenc", "ffmpeg_nvenc"}));
    assert((released == std::vector<int *>{&texture}));
    assert(candidates[0].contains("preset2") && !candidates[1].contains("preset2"));
    release(initialized);
    assert(liveReferences == 0);
    for (const auto *id : {"jim_nvenc", "ffmpeg_nvenc"})
    {
        tried.clear();
        released.clear();
        assert(!CreateInitializedVideo(id, true, [](const auto &)
                                       { return true; }, wrappers, [&](int *value)
                                       { prepare(value); return false; }, release));
        assert(tried == std::vector<std::string>{id});
        assert(released.size() == 1 && !attached && liveReferences == 0);
    }
    tried.clear();
    released.clear();
    assert(!CreateInitializedVideo("nvenc", true, [](const auto &)
                                   { return true; }, wrappers, [&](int *value)
                                   { prepare(value); return false; }, release));
    assert(tried.size() == 2 && released.size() == 2 && liveReferences == 0);
    tried.clear();
    released.clear();
    assert(CreateInitializedVideo("nvenc", false, [](const auto &)
                                  { return true; }, wrappers, prepare, release) == &cpu);
    assert(tried == std::vector<std::string>{"ffmpeg_nvenc"});
    release(&cpu);
    tried.clear();
    released.clear();
    std::function<bool(int *)> throwingPrepare = [&](int *value) -> bool
    {
        prepare(value);
        throw std::runtime_error("prepare");
    };
    try
    {
        CreateInitializedVideo("nvenc", true, [](const auto &)
                               { return true; }, wrappers, throwingPrepare, release);
        assert(false);
    }
    catch (const std::runtime_error &)
    {
    }
    assert(tried == std::vector<std::string>{"jim_nvenc"});
    assert(released.size() == 1 && !attached && liveReferences == 0);
    Properties x264{{"preset", List({"veryfast", "ultrafast"})}, {"rate_control", List({"CBR", "CRF"})}, {"profile", List({"high", "main"})}, {"crf", {Property::Integer, {}}}, {"use_bufsize", {Property::Boolean, {}}}};
    settings = SimpleSettings("obs_x264", x264, config);
    assert(settings["rate_control"] == "CRF" && settings["crf"] == 17 && settings["preset"] == "veryfast");
    assert(settings["profile"] == "high" && settings["use_bufsize"] == true);
    config.lowCpu = true;
    assert(SimpleSettings("obs_x264", x264, config)["preset"] == "ultrafast");
    assert(GpuScale(true, true, true) && !GpuScale(false, true, true));
    assert(!GpuScale(true, false, true) && !GpuScale(true, true, false));
    assert(ScaleFilter(0, 3, 0, 5) == 3 && ScaleFilter(99, 3, 0, 5) == 3);
    assert(ScaleFilter(2, 3, 0, 5) == 2);
}

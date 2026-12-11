#include "obs-adapter.hpp"
#include "settings.hpp"
#include "startup-settings.hpp"
#include "encoder-config.hpp"
#include <windows.h>
#include <dshow.h>
#include <shlobj.h>
#include <mmdeviceapi.h>
#include <audiopolicy.h>
#include <wrl/client.h>
#include <array>
#include <cmath>
#include <limits>
#include <memory>
#include <regex>
#include <filesystem>
#include <obs-service.h>

namespace bridge_settings
{
  void ApplyStartupSettings(config_t *global)
  {
    bridge_startup::InitializeGlobalDefaults(global);
    const auto priority = config_get_string(global, "General", "ProcessPriority");
    bridge_startup::ApplyProcessPriority(bridge_startup::ProcessPriorityClass(priority ? priority : ""));
    bridge_startup::ApplyBrowserHardwareAcceleration(global);
  }
  namespace
  {
    const char *Bool = "OBS_PROPERTY_BOOL";
    const char *Uint = "OBS_PROPERTY_UINT";
    const char *Double = "OBS_PROPERTY_DOUBLE";
    const char *List = "OBS_PROPERTY_LIST";
    const char *StringList = "OBS_COMBO_FORMAT_STRING";
    const char *Resolution = "OBS_INPUT_RESOLUTION_LIST";
    const std::array<const char *, 8> Categories = {
        "General", "Stream", "StreamSecond", "Output", "Audio", "Video", "Hotkeys", "Advanced"};
    std::string Text(const Json &value)
    {
      if (!value.is_string())
        throw Failure("invalid_argument", "Expected settings text");
      auto text = value.get<std::string>();
      if (text.find('\0') != std::string::npos)
        throw Failure("invalid_argument", "NUL is not allowed in settings");
      return text;
    }
    std::string ConfigText(config_t *config, const char *section, const char *name)
    {
      const auto *text = config_get_string(config, section, name);
      return text ? text : "";
    }
    config_t *Required(config_t *config)
    {
      if (!config)
        throw Failure("config_unavailable", "Backend has not supplied the required settings config");
      return config;
    }
    void Flush(config_t *config)
    {
      SetLastError(ERROR_SUCCESS);
      const int status = config_save_safe(config, "tmp", nullptr);
      const DWORD observedError = GetLastError();
      if (status != CONFIG_SUCCESS)
        throw Failure("settings_save_failed", ("Cannot persist OBS settings config (status=" +
                                               std::to_string(status) + ", last_error_observed=" + std::to_string(observedError) + ")")
                                                  .c_str());
    }
    Json Options(std::initializer_list<const char *> values)
    {
      auto result = Json::array();
      for (const auto *value : values)
        result.push_back({{value, value}});
      return result;
    }
    Json Parameter(const char *name, const char *type, const char *description, Json value,
                   const char *subtype = "", Json values = Json::array(), bool enabled = true,
                   double min = 0, double max = 0, double step = 1)
    {
      Json result = {{"name", name}, {"type", type}, {"description", description}, {"subType", subtype}, {"currentValue", std::move(value)}, {"values", std::move(values)}, {"visible", true}, {"enabled", enabled}, {"masked", false}};
      if (type == std::string(Uint) || type == std::string(Double) || type == std::string("OBS_PROPERTY_INT") || std::string(subtype) == "OBS_COMBO_FORMAT_INT" || std::string(subtype) == "OBS_COMBO_FORMAT_FLOAT")
      {
        result["minVal"] = min;
        result["maxVal"] = max;
        result["stepVal"] = step;
      }
      return result;
    }
    Json Group(const char *name, Json parameters)
    {
      return {{"nameSubCategory", name}, {"parameters", std::move(parameters)}};
    }
    struct GeneralField
    {
      const char *name;
      const char *description;
    };
    const GeneralField OutputFields[] = {
        {"WarnBeforeStartingStream", "Show confirmation dialog when starting streams"},
        {"WarnBeforeStoppingStream", "Show confirmation dialog when stopping streams"},
        {"RecordWhenStreaming", "Automatically record when streaming"},
        {"KeepRecordingWhenStreamStops", "Keep recording when stream stops"},
        {"ReplayBufferWhileStreaming", "Automatically start replay buffer when streaming"},
        {"KeepReplayBufferStreamStops", "Keep replay buffer active when stream stops"}};
    const GeneralField SnapFields[] = {{"SnappingEnabled", "Enable"},
                                       {"ScreenSnapping", "Snap Sources to edge of screen"},
                                       {"SourceSnapping", "Snap Sources to other sources"},
                                       {"CenterSnapping", "Snap Sources to horizontal and vertical center"}};
    const GeneralField ProjectorFields[] = {{"HideProjectorCursor", "Hide cursor over projectors"},
                                            {"ProjectorAlwaysOnTop", "Make projectors always on top"},
                                            {"SaveProjectors", "Save projectors on exit"}};
    const GeneralField TrayFields[] = {{"SysTrayEnabled", "Enable"},
                                       {"SysTrayWhenStarted", "Minimize to system tray when started"},
                                       {"SysTrayMinimizeToTray", "Always minimize to system tray instead of task bar"}};
    template <size_t N>
    Json GeneralParameters(config_t *config, const GeneralField (&fields)[N])
    {
      auto result = Json::array();
      for (const auto &field : fields)
        result.push_back(Parameter(field.name, Bool, field.description, config_get_bool(config, "BasicWindow", field.name)));
      return result;
    }
    Json General(config_t *config)
    {
      Required(config);
      config_set_default_bool(config, "BasicWindow", "SnappingEnabled", true);
      config_set_default_double(config, "BasicWindow", "SnapDistance", 10);
      config_set_default_bool(config, "BasicWindow", "ScreenSnapping", true);
      config_set_default_bool(config, "BasicWindow", "SourceSnapping", true);
      config_set_default_bool(config, "BasicWindow", "CenterSnapping", false);
      auto snap = GeneralParameters(config, SnapFields);
      snap.insert(snap.begin() + 1, Parameter("SnapDistance", Double, "Snap Sensitivity",
                                              config_get_double(config, "BasicWindow", "SnapDistance"), "", Json::array(), true, 0, 100, 0.5));
      return Json::array({Group("Output", GeneralParameters(config, OutputFields)),
                          Group("Source Alignement Snapping", snap), Group("Projectors", GeneralParameters(config, ProjectorFields)),
                          Group("System Tray", GeneralParameters(config, TrayFields))});
    }
    Json Audio(config_t *config)
    {
      Required(config);
      return Json::array({Group("Untitled", Json::array({Parameter("SampleRate", List, "Sample Rate (requires a restart)", config_get_uint(config, "Audio", "SampleRate"),
                                                                   "OBS_COMBO_FORMAT_INT", Json::array({{{"44.1khz", 44100}}, {{"48khz", 48000}}}), true, -200, 200),
                                                         Parameter("ChannelSetup", List, "Channels (requires a restart)", ConfigText(config, "Audio", "ChannelSetup"),
                                                                   StringList, Options({"Mono", "Stereo", "2.1", "4.0", "4.1", "5.1", "7.1"}))}))});
    }
    std::string Res(uint64_t width, uint64_t height) { return std::to_string(width) + "x" + std::to_string(height); }
    Json Video(const Context &context)
    {
      auto *config = Required(context.basic);
      if (!context.videoSettingsEnabled || !context.displayResolutions)
        throw Failure("settings_dependency_unavailable", "Video settings need output activity and display resolution hooks");
      const bool enabled = context.videoSettingsEnabled();
      const auto width = config_get_uint(config, "Video", "BaseCX");
      const auto height = config_get_uint(config, "Video", "BaseCY");
      const auto base = Res(width, height);
      auto baseOptions = Options({"1920x1080", "1280x720"});
      const auto append = [&](const std::string &resolution)
      {
        for (const auto &item : baseOptions)
          if (item.contains(resolution))
            return;
        baseOptions.push_back({{resolution, resolution}});
      };
      for (const auto &resolution : context.displayResolutions())
        append(Res(resolution.first, resolution.second));
      append(base);
      auto outputOptions = Json::array();
      for (double factor : {1.0, 1.25, 1.0 / 0.75, 1.5, 1.0 / 0.6, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0})
      {
        const auto resolution = Res(static_cast<uint64_t>(width / factor) & 0xFFFFFFFE,
                                    static_cast<uint64_t>(height / factor) & 0xFFFFFFFE);
        outputOptions.push_back({{resolution, resolution}});
      }
      auto fpsType = config_get_uint(config, "Video", "FPSType");
      if (fpsType > 2)
      {
        fpsType = config_get_default_uint(config, "Video", "FPSType");
        if (fpsType > 2)
          throw Failure("invalid_config", "Invalid default FPS type");
        config_set_uint(config, "Video", "FPSType", fpsType);
        Flush(config);
      }
      const char *fpsNames[] = {"Common FPS Values", "Integer FPS Value", "Fractional FPS Value"};
      auto parameters = Json::array({Parameter("Base", Resolution, "Base (Canvas) Resolution", base, StringList, baseOptions, enabled),
                                     Parameter("Output", Resolution, "Output (Scaled) Resolution",
                                               Res(config_get_uint(config, "Video", "OutputCX"), config_get_uint(config, "Video", "OutputCY")),
                                               StringList, outputOptions, enabled),
                                     Parameter("ScaleType", List, "Downscale Filter", ConfigText(config, "Video", "ScaleType"), StringList,
                                               Json::array({{{"Bilinear (Fastest, but blurry if scaling)", "bilinear"}},
                                                            {{"Bicubic (Sharpened scaling, 16 samples)", "bicubic"}},
                                                            {{"Lanczos (Sharpened scaling, 32 samples)", "lanczos"}}}),
                                               enabled),
                                     Parameter("FPSType", List, "FPS Type", fpsNames[fpsType], StringList,
                                               Options({fpsNames[0], fpsNames[1], fpsNames[2]}), enabled)});
      if (fpsType == 0)
        parameters.push_back(Parameter("FPSCommon", List, "Common FPS Values",
                                       ConfigText(config, "Video", "FPSCommon"), StringList,
                                       Options({"10", "20", "24 NTSC", "29.97", "30", "48", "59.94", "60"}), enabled));
      if (fpsType == 1)
        parameters.push_back(Parameter("FPSInt", Uint, "Integer FPS Value",
                                       config_get_uint(config, "Video", "FPSInt"), "", Json::array(), enabled, 0, 120));
      if (fpsType == 2)
      {
        parameters.push_back(Parameter("FPSNum", Uint, "FPS Numerator", config_get_uint(config, "Video", "FPSNum"),
                                       "", Json::array(), enabled, 0, 1000000));
        parameters.push_back(Parameter("FPSDen", Uint, "FPS Denominator", config_get_uint(config, "Video", "FPSDen"),
                                       "", Json::array(), enabled, 0, 1000000));
      }
      return Json::array({Group("Untitled", parameters)});
    }
    void ValidateGroups(const Json &groups)
    {
      if (!groups.is_array())
        throw Failure("invalid_argument", "Settings must be an array");
      for (const auto &group : groups)
      {
        Text(group.at("nameSubCategory"));
        if (!group.at("parameters").is_array())
          throw Failure("invalid_argument", "Parameters must be an array");
        for (const auto &parameter : group.at("parameters"))
        {
          Text(parameter.at("name"));
          Text(parameter.at("type"));
          Text(parameter.at("subType"));
          const auto &value = parameter.at("currentValue");
          if (!value.is_string() && !value.is_boolean() && !value.is_number())
            throw Failure("invalid_argument", "Invalid settings value");
          if (value.is_string())
            Text(value);
        }
      }
    }
    const Json &Positional(const Json &parameters, size_t index, const char *name, const char *type, const char *subtype = "")
    {
      const auto &parameter = parameters.at(index);
      if (Text(parameter.at("name")) != name || Text(parameter.at("type")) != type || Text(parameter.at("subType")) != subtype)
        throw Failure("invalid_argument", "Unexpected positional settings parameter");
      return parameter.at("currentValue");
    }
    uint64_t Unsigned(const Json &value)
    {
      if (!value.is_number_integer() || (value.is_number_integer() && !value.is_number_unsigned() && value.get<int64_t>() < 0))
        throw Failure("invalid_argument", "Expected unsigned settings integer");
      return value.get<uint64_t>();
    }
    bool ParseResolution(const std::string &value, uint32_t &width, uint32_t &height)
    {
      static const std::regex pattern("^\\s*([0-9]+)\\s*x\\s*([0-9]+)\\s*$", std::regex::icase);
      std::smatch match;
      if (!std::regex_match(value, match, pattern))
        return false;
      try
      {
        const auto x = std::stoull(match[1].str()), y = std::stoull(match[2].str());
        if (x > UINT32_MAX || y > UINT32_MAX)
          return false;
        width = static_cast<uint32_t>(x);
        height = static_cast<uint32_t>(y);
        return true;
      }
      catch (const std::exception &)
      {
        return false;
      }
    }
    void SaveVideo(config_t *config, const Json &groups)
    {
      Required(config);
      const auto &parameters = groups.at(0).at("parameters");
      const auto base = Text(Positional(parameters, 0, "Base", Resolution, StringList));
      const auto output = Text(Positional(parameters, 1, "Output", Resolution, StringList));
      const auto scale = Text(Positional(parameters, 2, "ScaleType", List, StringList));
      const auto fps = Text(Positional(parameters, 3, "FPSType", List, StringList));
      const uint64_t oldType = config_get_uint(config, "Video", "FPSType");
      uint64_t newType;
      if (fps == "Common FPS Values")
        newType = 0;
      else if (fps == "Integer FPS Value")
        newType = 1;
      else if (fps == "Fractional FPS Value")
        newType = 2;
      else
        throw Failure("invalid_argument", "Invalid FPS type");
      std::string common;
      uint64_t integer = 0, numerator = 0, denominator = 0;
      // Fixed OSN ignores the old conditional FPS fields on the first type change.
      if (oldType == newType)
      {
        if (newType == 0)
          common = Text(Positional(parameters, 4, "FPSCommon", List, StringList));
        if (newType == 1)
          integer = Unsigned(Positional(parameters, 4, "FPSInt", Uint));
        if (newType == 2)
        {
          numerator = Unsigned(Positional(parameters, 4, "FPSNum", Uint)) & UINT32_MAX;
          if (parameters.size() > 5)
            denominator = Unsigned(Positional(parameters, 5, "FPSDen", Uint)) & UINT32_MAX;
        }
      }
      uint32_t width = 0, height = 0;
      if (ParseResolution(base, width, height))
      {
        config_set_uint(config, "Video", "BaseCX", width);
        config_set_uint(config, "Video", "BaseCY", height);
      }
      if (ParseResolution(output, width, height))
      {
        config_set_uint(config, "Video", "OutputCX", width);
        config_set_uint(config, "Video", "OutputCY", height);
      }
      config_set_string(config, "Video", "ScaleType", scale.c_str());
      if (oldType != newType)
        config_set_uint(config, "Video", "FPSType", newType);
      else if (newType == 0)
        config_set_string(config, "Video", "FPSCommon", common.c_str());
      else if (newType == 1 && integer > 0 && integer < 500)
        config_set_uint(config, "Video", "FPSInt", integer);
      else if (newType == 2)
      {
        if (numerator > 0 && numerator < 500)
          config_set_uint(config, "Video", "FPSNum", numerator);
        if (denominator > 0)
          config_set_uint(config, "Video", "FPSDen", denominator);
      }
      Flush(config);
    }
    void SaveAudio(config_t *config, const Json &groups)
    {
      Required(config);
      const auto &parameters = groups.at(0).at("parameters");
      const auto sampleRate = Unsigned(Positional(parameters, 0, "SampleRate", List, "OBS_COMBO_FORMAT_INT"));
      const auto channels = Text(Positional(parameters, 1, "ChannelSetup", List, StringList));
      if (sampleRate)
        config_set_uint(config, "Audio", "SampleRate", sampleRate);
      config_set_string(config, "Audio", "ChannelSetup", channels.c_str());
      Flush(config);
    }
    void SaveGeneral(config_t *config, const Json &groups)
    {
      const auto schema = General(config);
      // Validate the entire update before changing either the config or disk.
      for (const auto &group : groups)
        for (const auto &parameter : group.at("parameters"))
        {
          const auto name = Text(parameter.at("name"));
          bool found = false;
          for (const auto &expectedGroup : schema)
            for (const auto &expected : expectedGroup.at("parameters"))
            {
              if (expected.at("name") != name)
                continue;
              found = true;
              if (expected.at("type") != parameter.at("type") || expected.at("subType") != parameter.at("subType"))
                throw Failure("invalid_argument", "Unexpected General settings type");
              const auto &value = parameter.at("currentValue");
              if (name == "SnapDistance" ? !value.is_number() : !value.is_boolean())
                throw Failure("invalid_argument", "Unexpected General settings value");
            }
          if (!found)
            throw Failure("unsupported_property", "General settings parameter is not implemented");
        }
      for (const auto &group : groups)
        for (const auto &parameter : group.at("parameters"))
        {
          const auto name = Text(parameter.at("name"));
          if (name == "SnapDistance")
            config_set_double(config, "BasicWindow", name.c_str(), parameter.at("currentValue").get<double>());
          else
            config_set_bool(config, "BasicWindow", name.c_str(), parameter.at("currentValue").get<bool>());
        }
      Flush(config);
    }
    using Data = std::unique_ptr<obs_data_t, decltype(&obs_data_release)>;
    using Properties = std::unique_ptr<obs_properties_t, decltype(&obs_properties_destroy)>;
    Data DataFrom(const Json &document)
    {
      if (!document.is_object())
        throw Failure("invalid_argument", "Settings document must be an object");
      Data data(obs_data_create_from_json(document.dump().c_str()), obs_data_release);
      if (!data)
        throw Failure("invalid_argument", "Cannot decode settings document");
      return data;
    }
    Json Document(obs_data_t *data)
    {
      const char *json = obs_data_get_json_with_defaults(data);
      return json ? Json::parse(json) : Json::object();
    }
    void PersistDocument(const Context &context, const char *filename, const Json &document)
    {
      if (context.configDirectory.empty())
        throw Failure("config_unavailable", "Settings directory was not supplied");
      auto data = DataFrom(document);
      const auto path = (std::filesystem::u8path(context.configDirectory) / filename).u8string();
      if (!obs_data_save_json_safe(data.get(), path.c_str(), "tmp", "bak"))
        throw Failure("settings_save_failed", "Cannot persist OBS settings document");
    }
    void RequireIdle(const Context &context)
    {
      if (!context.videoSettingsEnabled)
        throw Failure("settings_dependency_unavailable", "Output activity hook is required");
      if (!context.videoSettingsEnabled())
        throw Failure("output_active", "Cannot change settings while outputs are active");
    }
    Json PropertyParameters(obs_properties_t *properties, obs_data_t *data, bool enabled, bool service = false)
    {
      if (!properties)
        throw Failure("settings_dependency_unavailable", "Plugin properties are unavailable");
      obs_properties_apply_settings(properties, data);
      auto parameters = Json::array();
      for (auto *property = obs_properties_first(properties); property; obs_property_next(&property))
      {
        const auto *name = obs_property_name(property);
        const auto *description = obs_property_description(property);
        const auto kind = obs_property_get_type(property);
        Json value, options = Json::array();
        const char *type = nullptr;
        const char *subtype = "";
        double min = -200, max = 200, step = 1;
        switch (kind)
        {
        case OBS_PROPERTY_BOOL:
          type = Bool;
          value = obs_data_get_bool(data, name);
          break;
        case OBS_PROPERTY_INT:
          type = "OBS_PROPERTY_INT";
          value = obs_data_get_int(data, name);
          min = obs_property_int_min(property);
          max = obs_property_int_max(property);
          step = obs_property_int_step(property);
          break;
        case OBS_PROPERTY_FLOAT:
          type = Double;
          value = obs_data_get_double(data, name);
          min = obs_property_float_min(property);
          max = obs_property_float_max(property);
          step = obs_property_float_step(property);
          break;
        case OBS_PROPERTY_TEXT:
          type = service ? "OBS_PROPERTY_EDIT_TEXT" : "OBS_PROPERTY_TEXT";
          value = obs_data_get_string(data, name);
          break;
        case OBS_PROPERTY_PATH:
          type = "OBS_PROPERTY_PATH";
          value = obs_data_get_string(data, name);
          break;
        case OBS_PROPERTY_LIST:
        {
          type = List;
          const auto format = obs_property_list_format(property);
          if (format == OBS_COMBO_FORMAT_INT)
          {
            subtype = "OBS_COMBO_FORMAT_INT";
            value = obs_data_get_int(data, name);
          }
          else if (format == OBS_COMBO_FORMAT_FLOAT)
          {
            subtype = "OBS_COMBO_FORMAT_FLOAT";
            value = obs_data_get_double(data, name);
          }
          else if (format == OBS_COMBO_FORMAT_STRING)
          {
            subtype = StringList;
            value = obs_data_get_string(data, name);
          }
          else
            throw Failure("unsupported_property", "Unsupported plugin list format");
          for (size_t i = 0; i < obs_property_list_item_count(property); ++i)
          {
            const auto *label = obs_property_list_item_name(property, i);
            Json item;
            if (format == OBS_COMBO_FORMAT_INT)
              item = obs_property_list_item_int(property, i);
            else if (format == OBS_COMBO_FORMAT_FLOAT)
              item = obs_property_list_item_float(property, i);
            else
              item = obs_property_list_item_string(property, i);
            options.push_back({{label ? label : "", item}});
          }
          break;
        }
        case OBS_PROPERTY_BUTTON:
          continue;
        default:
          throw Failure("unsupported_property", "Unsupported plugin settings property");
        }
        auto parameter = Parameter(name, type, description ? description : "", value, subtype, options, enabled, min, max, step);
        parameter["visible"] = obs_property_visible(property);
        parameter["masked"] = kind == OBS_PROPERTY_TEXT && obs_property_text_type(property) == OBS_TEXT_PASSWORD;
        parameters.push_back(std::move(parameter));
      }
      return parameters;
    }
    void ValidateAgainst(const Json &groups, const Json &schema)
    {
      if (groups.size() != schema.size())
        throw Failure("invalid_argument", "Unexpected settings group count");
      for (size_t i = 0; i < groups.size(); ++i)
      {
        if (groups[i].at("nameSubCategory") != schema[i].at("nameSubCategory"))
          throw Failure("invalid_argument", "Unexpected settings group");
        const auto &expected = schema[i].at("parameters");
        const auto &parameters = groups[i].at("parameters");
        if (parameters.size() != expected.size())
          throw Failure("invalid_argument", "Settings schema changed; reload before saving");
        for (size_t j = 0; j < parameters.size(); ++j)
        {
          const auto &p = parameters[j];
          const auto &e = expected[j];
          if (p.at("name") != e.at("name") || p.at("type") != e.at("type") || p.at("subType") != e.at("subType"))
            throw Failure("invalid_argument", "Settings schema changed; reload before saving");
          const auto &v = p.at("currentValue");
          const auto type = Text(p.at("type")), sub = Text(p.at("subType"));
          if (type == Bool ? !v.is_boolean() : type == "OBS_PROPERTY_INT" || type == Uint || type == "OBS_PROPERTY_BITMASK" || sub == "OBS_COMBO_FORMAT_INT" ? !v.is_number_integer()
                                           : type == Double || sub == "OBS_COMBO_FORMAT_FLOAT"                                                               ? !v.is_number()
                                                                                                                                                             : !v.is_string())
            throw Failure("invalid_argument", "Unexpected typed settings value");
        }
      }
    }
    void WriteConfig(config_t *config, const char *section, const Json &parameters)
    {
      for (const auto &p : parameters)
      {
        auto name = Text(p.at("name"));
        const auto &value = p.at("currentValue");
#if NAIR_OBS_UPSTREAM
        if (name == "fileCaching")
          continue; // Preserve the fork preference while this capability is unavailable.
#endif
        if (value.is_boolean())
          config_set_bool(config, section, name.c_str(), value.get<bool>());
        else if (value.is_number_integer())
          config_set_int(config, section, name.c_str(), value.get<int64_t>());
        else if (value.is_number())
          config_set_double(config, section, name.c_str(), value.get<double>());
        else
          config_set_string(config, section, name.c_str(), Text(value).c_str());
      }
    }
    obs_service_t *Service(const Context &context, int index)
    {
      if (!context.getService)
        throw Failure("settings_dependency_unavailable", "Service owner hook is required");
      auto *service = context.getService(index);
      if (!service)
      {
        if (!context.setService || context.configDirectory.empty())
          throw Failure("settings_dependency_unavailable", "Default service requires setter and config directory");
        RequireIdle(context);
        auto document = DefaultServiceDocument();
        context.setService(index, document);
        service = context.getService(index);
        if (!service)
          throw Failure("settings_apply_failed", "Output owner did not retain the default service");
        PersistDocument(context, index == 0 ? "service.json" : "service1.json", document);
      }
      return service;
    }
    Json Stream(const Context &context, int index)
    {
      auto *service = Service(context, index);
#if NAIR_OBS_UPSTREAM
      const bool enabled = context.videoSettingsEnabled && context.videoSettingsEnabled();
#else
      const bool enabled = obs_service_is_ready_to_update(service);
#endif
      auto types = Json::array();
      const char *type;
      for (size_t i = 0; obs_enum_service_types(i, &type); ++i)
      {
        const auto *label = obs_service_get_display_name(type);
        types.push_back({{label ? label : type, type}});
      }
      Data settings(obs_service_get_settings(service), obs_data_release);
      Properties properties(obs_service_properties(service), obs_properties_destroy);
      auto parameters = PropertyParameters(properties.get(), settings.get(), enabled, true);
      for (auto &parameter : parameters)
        if (parameter["values"].empty())
        {
          const auto name = parameter["name"].get<std::string>();
          uint32_t info = UINT32_MAX;
          if (name == "key")
            info = OBS_SERVICE_CONNECT_INFO_STREAM_KEY;
          else if (name == "server")
            info = OBS_SERVICE_CONNECT_INFO_SERVER_URL;
          else if (name == "username")
            info = OBS_SERVICE_CONNECT_INFO_USERNAME;
          else if (name == "password")
            info = OBS_SERVICE_CONNECT_INFO_PASSWORD;
          else if (name == "bearer_token")
            info = OBS_SERVICE_CONNECT_INFO_BEARER_TOKEN;
          if (info != UINT32_MAX)
          {
            const char *value = obs_service_get_connect_info(service, info);
            parameter["currentValue"] = value ? value : "";
          }
        }
      return Json::array({Group("Untitled", Json::array({Parameter("streamType", List, "Stream Type",
                                                                   obs_service_get_type(service), StringList, types, enabled)})),
                          Group("Untitled", parameters)});
    }
    void SaveStream(const Context &context, int index, const Json &groups)
    {
      if (!context.setService || context.configDirectory.empty())
        throw Failure("settings_dependency_unavailable", "Service setter and config directory are required");
      RequireIdle(context);
      auto *current = Service(context, index);
#if !NAIR_OBS_UPSTREAM
      if (!obs_service_is_ready_to_update(current))
        throw Failure("output_active", "Service is not ready to update");
#endif
      ValidateAgainst(groups, Stream(context, index));
      const auto type = Text(groups.at(0).at("parameters").at(0).at("currentValue"));
      if (type.empty())
        throw Failure("invalid_argument", "Service type must not be empty");
      Data settings(obs_service_defaults(type.c_str()), obs_data_release);
      if (!settings)
        throw Failure("unsupported_property", "Unknown service type");
      auto document = Document(settings.get());
      for (const auto &p : groups.at(1).at("parameters"))
        document[Text(p.at("name"))] = p.at("currentValue");
      if (document.contains("service") && document["service"] == "")
        throw Failure("invalid_argument", "Service must not be empty");
      auto nextSettings = DataFrom(document);
      Properties nextProperties(obs_get_service_properties(type.c_str()), obs_properties_destroy);
      if (!nextProperties)
        throw Failure("unsupported_property", "Service properties are unavailable");
      obs_properties_apply_settings(nextProperties.get(), nextSettings.get());
      if (auto *server = obs_properties_get(nextProperties.get(), "server"))
      {
        if (obs_property_get_type(server) == OBS_PROPERTY_LIST && obs_property_list_format(server) == OBS_COMBO_FORMAT_STRING)
        {
          const auto value = document.value("server", std::string());
          bool found = false;
          for (size_t i = 0; i < obs_property_list_item_count(server); ++i)
            if (value == obs_property_list_item_string(server, i))
              found = true;
          if (!found && obs_property_list_item_count(server) > 0)
            document["server"] = obs_property_list_item_string(server, 0);
        }
      }
      Data hotkeys(obs_hotkeys_save_service(current), obs_data_release);
      Json root = {{"type", type}, {"settings", document}};
      if (hotkeys)
        root["hotkeys"] = Document(hotkeys.get());
      // The output owner validates/creates the replacement and retains its reference.
      context.setService(index, root);
      PersistDocument(context, index == 0 ? "service.json" : "service1.json", root);
    }
    Json ConfigParameter(config_t *config, const char *section, const char *name, const char *type,
                         const char *description, Json values = Json::array(), bool enabled = true,
                         double min = 0, double max = 0)
    {
      Json value;
      if (type == std::string(Bool))
        value = config_get_bool(config, section, name);
      else if (type == std::string("OBS_PROPERTY_INT"))
        value = config_get_int(config, section, name);
      else if (type == std::string(Uint) || type == std::string("OBS_PROPERTY_BITMASK"))
        value = config_get_uint(config, section, name);
      else
        value = ConfigText(config, section, name);
      return Parameter(name, type, description, value, type == std::string(List) ? StringList : "", values, enabled, min, max);
    }
    Json Advanced(const Context &context)
    {
      auto *basic = Required(context.basic);
      auto *global = Required(context.global);
      InitializeDefaults(basic);
      if (!context.streamsInactive)
        throw Failure("settings_dependency_unavailable", "Stream activity hook is required");
      bridge_startup::InitializeGlobalDefaults(global);
      config_set_default_string(basic, "Audio", "MonitoringDeviceName", "Default");
      auto groups = Json::array();
      const auto add = [&](const char *group, config_t *config, const char *section, const Json &definitions, bool enabled = true)
      {
        auto parameters = Json::array();
        for (const auto &d : definitions)
        {
          const auto name = d.at(0).get<std::string>(), type = d.at(1).get<std::string>();
          parameters.push_back(ConfigParameter(config, section, name.c_str(), type.c_str(), d.at(2).get<std::string>().c_str(),
                                               d.size() > 3 ? d.at(3) : Json::array(), enabled, d.size() > 4 ? d.at(4).get<double>() : 0,
                                               d.size() > 5 ? d.at(5).get<double>() : 0));
        }
        groups.push_back(Group(group, parameters));
      };
      add("General", global, "General", Json::array({{"ProcessPriority", List, "Process Priority", Json::array({{{"High", "High"}}, {{"Above Normal", "AboveNormal"}}, {{"Normal", "Normal"}}, {{"Below Normal", "BelowNormal"}}, {{"Idle", "Idle"}}})}}));
      add("Video", basic, "Video", Json::array({{"ColorFormat", List, "Color Format", Json::array({{{"NV12 (8-bit, 4:2:0, 2 planes)", "NV12"}}, {{"I420 (8-bit, 4:2:0, 3 planes)", "I420"}}, {{"I444 (8-bit, 4:4:4, 3 planes)", "I444"}}, {{"P010 (10-bit, 4:2:0, 2 planes)", "P010"}}, {{"I010 (10-bit, 4:2:0, 3 planes)", "I010"}}, {{"P216 (16-bit, 4:2:2, 2 planes)", "P216"}}, {{"P416 (16-bit, 4:4:4, 2 planes)", "P416"}}, {{"BGRA (8-bit)", "RGB"}}})}, {"ColorSpace", List, "YUV Color Space", Json::array({{{"sRGB", "sRGB"}}, {{"Rec. 709", "709"}}, {{"Rec. 601", "601"}}, {{"Rec. 2100 (PQ)", "2100PQ"}}, {{"Rec. 2100 (HLG)", "2100HLG"}}})}, {"ColorRange", List, "YUV Color Range", Json::array({{{"Limited", "Partial"}}, {{"Full", "Full"}}})}, {"SdrWhiteLevel", "OBS_PROPERTY_INT", "SDR White Level", Json::array(), 80, 480}, {"HdrNominalPeakLevel", "OBS_PROPERTY_INT", "HDR Nominal Peak Level", Json::array(), 400, 10000}}), context.streamsInactive());
      auto devices = Options({"Default"});
      obs_enum_audio_monitoring_devices([](void *data, const char *name, const char *)
                                        {
    static_cast<Json*>(data)->push_back({{name, name}}); return true; }, &devices);
      add("Audio", basic, "Audio", Json::array({{"MonitoringDeviceName", List, "Audio Monitoring Device", devices}, {"DisableAudioDucking", Bool, "Disable Windows audio ducking"}}));
      add("Audio", global, "Audio", Json::array({{"LowLatencyAudioBuffering", Bool, "Low Latency Audio Buffering Mode (For Decklink/NDI outputs), requires a restart"}}));
      add("Recording", basic, "Output", Json::array({{"FilenameFormatting", "OBS_PROPERTY_EDIT_TEXT", "Filename Formatting"}, {"OverwriteIfExists", Bool, "Overwrite if file exists"}}));
      add("Replay Buffer", basic, "SimpleOutput", Json::array({{"RecRBPrefix", "OBS_PROPERTY_EDIT_TEXT", "Replay Buffer Filename Prefix"}, {"RecRBSuffix", "OBS_PROPERTY_EDIT_TEXT", "Replay Buffer Filename Suffix"}}));
      add("Stream Delay", basic, "Output", Json::array({{"DelayEnable", Bool, "Enable"}, {"DelaySec", "OBS_PROPERTY_INT", "Duration (seconds)", Json::array(), 0, 1800}, {"DelayPreserve", Bool, "Preserved cutoff point (increase delay) when reconnecting"}}));
      add("Automatically Reconnect", basic, "Output", Json::array({{"Reconnect", Bool, "Enable"}, {"RetryDelay", "OBS_PROPERTY_INT", "Retry Delay (seconds)", Json::array(), 0, 30}, {"MaxRetries", "OBS_PROPERTY_INT", "Maximum Retries", Json::array(), 0, 10000}}));
      Properties properties(obs_get_output_properties("rtmp_output"), obs_properties_destroy);
      auto ips = Options({"default"});
      if (properties)
        if (auto *property = obs_properties_get(properties.get(), "bind_ip"))
        {
          ips = Json::array();
          for (size_t i = 0; i < obs_property_list_item_count(property); ++i)
            ips.push_back({{obs_property_list_item_name(property, i), obs_property_list_item_string(property, i)}});
        }
      add("Network", basic, "Output", Json::array({{"BindIP", List, "Bind to IP", ips}, {"DynamicBitrate", Bool, "Dynamically change bitrate when dropping frames while streaming"}, {"NewSocketLoopEnable", Bool, "Enable new networking code"}, {"LowLatencyEnable", Bool, "Low latency mode"}}));
      add("Sources", global, "General", Json::array({{"BrowserHWAccel", Bool, "Enable Browser Source Hardware Acceleration (requires a restart)"}}));
#if NAIR_OBS_UPSTREAM
      add("Media Files", global, "General", Json::array({{"fileCaching", Bool, "Media file caching (unsupported by stock OBS 33)"}}));
      groups.back()["parameters"][0]["currentValue"] = false;
      groups.back()["parameters"][0]["enabled"] = false;
#else
      add("Media Files", global, "General", Json::array({{"fileCaching", Bool, "Enable media file caching"}}));
#endif
      return groups;
    }
    void SaveAdvanced(const Context &context, const Json &groups)
    {
      if (!context.updateSourceCache || !context.advancedVideoChanged)
        throw Failure("settings_dependency_unavailable", "Advanced settings require video and cache hooks");
      auto schema = Advanced(context);
      ValidateAgainst(groups, schema);
#if NAIR_OBS_UPSTREAM
      for (const auto &group : groups)
        for (const auto &parameter : group.at("parameters"))
          if (Text(parameter.at("name")) == "fileCaching" && parameter.at("currentValue").get<bool>())
            throw Failure("unsupported_feature", "Stock OBS 33 does not support media file caching");
#endif
      const auto priority = Text(groups.at(0).at("parameters").at(0).at("currentValue"));
      const auto priorityClass = bridge_startup::ProcessPriorityClass(priority);
      RequireIdle(context);
      const char *sections[] = {"General", "Video", "Audio", "Audio", "Output", "SimpleOutput", "Output", "Output", "Output", "General", "General"};
      for (size_t i = 0; i < groups.size(); ++i)
      {
        const bool global = i == 0 || i == 3 || i >= 9;
        WriteConfig(global ? context.global : context.basic, sections[i], groups[i].at("parameters"));
      }
      for (const auto &p : groups[1]["parameters"])
      {
        const auto name = Text(p.at("name"));
        if (name == "ColorFormat" || name == "ColorSpace" || name == "ColorRange")
          config_set_string(context.basic, "AdvVideo", name.c_str(), Text(p.at("currentValue")).c_str());
      }
      const auto deviceName = ConfigText(context.basic, "Audio", "MonitoringDeviceName");
      std::vector<std::pair<std::string, std::string>> devices;
      obs_enum_audio_monitoring_devices([](void *data, const char *name, const char *id)
                                        {
    static_cast<std::vector<std::pair<std::string, std::string>>*>(data)->emplace_back(name, id); return true; }, &devices);
      std::string actualName = "Default", id = "default";
      for (const auto &device : devices)
        if (device.first == deviceName)
        {
          actualName = device.first;
          id = device.second;
          break;
        }
      config_set_string(context.basic, "Audio", "MonitoringDeviceName", actualName.c_str());
      config_set_string(context.basic, "Audio", "MonitoringDeviceId", id.c_str());
      Flush(context.basic);
      Flush(context.global);
      bridge_startup::ApplyProcessPriority(priorityClass);
      context.advancedVideoChanged();
      obs_set_audio_monitoring_device(actualName.c_str(), id.c_str());
      // Fixed OSN only applies true on save; clearing the flag takes effect after restart.
      if (config_get_bool(context.basic, "Audio", "DisableAudioDucking") && !ApplyAudioDucking(true))
        throw Failure("settings_apply_failed", "Cannot disable Windows audio ducking");
      context.updateSourceCache();
    }
    void OutputDefaults(config_t *config)
    {
      InitializeDefaults(config);
      config_set_default_string(config, "Output", "Mode", "Simple");
      for (const auto *section : {"SimpleOutput", "AdvOut"})
      {
        config_set_default_bool(config, section, "RecRB", section == std::string("SimpleOutput"));
        config_set_default_int(config, section, "RecRBTime", 20);
        config_set_default_int(config, section, "RecRBSize", 512);
        config_set_default_bool(config, section, "replayBufferUseStreamOutput", true);
      }
      const std::pair<const char *, const char *> simpleStrings[] = {{"RecFormat", "mp4"}, {"StreamEncoder", "x264"}, {"Preset", "veryfast"}, {"RecQuality", "Stream"}, {"RecEncoder", "x264"}, {"RecAEncoder", "aac"}, {"RecRBPrefix", "Replay"}};
      for (const auto &pair : simpleStrings)
        config_set_default_string(config, "SimpleOutput", pair.first, pair.second);
      config_set_default_int(config, "SimpleOutput", "VBitrate", 4500);
      config_set_default_string(config, "SimpleOutput", "ABitrate", "160");
      config_set_default_bool(config, "SimpleOutput", "UseAdvanced", false);
      config_set_default_bool(config, "SimpleOutput", "EnforceBitrate", true);
      config_set_default_int(config, "SimpleOutput", "NVENCBFrames", 2);
      const std::pair<const char *, const char *> advancedStrings[] = {{"Encoder", "obs_x264"}, {"RecEncoder", "none"}, {"RecType", "Standard"}, {"RecFormat", "mp4"}, {"RecAEncoder", "aac"}, {"RecSplitFileType", "Time"}};
      for (const auto &pair : advancedStrings)
        config_set_default_string(config, "AdvOut", pair.first, pair.second);
      config_set_default_bool(config, "AdvOut", "ApplyServiceSettings", true);
      config_set_default_string(config, "AdvOut", "TrackIndex", "1");
      config_set_default_string(config, "AdvOut", "VodTrackIndex", "2");
      config_set_default_string(config, "AdvOut", "RescaleRes", "1280x720");
      config_set_default_string(config, "AdvOut", "RecRescaleRes", "1280x720");
      config_set_default_string(config, "SimpleOutput", "QSVPreset", "balanced");
      config_set_default_string(config, "SimpleOutput", "AMDPreset", "balanced");
      // Stock OBS defaults also create user values. Do not shadow a legacy preset
      // before Outputs has had a chance to migrate it for the registered plugin.
      if (config_has_user_value(config, "SimpleOutput", "NVENCPreset2") ||
          !config_has_user_value(config, "SimpleOutput", "NVENCPreset"))
        config_set_default_string(config, "SimpleOutput", "NVENCPreset2", "p5");
      config_set_default_int(config, "AdvOut", "RecTracks", 1);
      config_set_default_int(config, "AdvOut", "RecSplitFileTime", 15);
      config_set_default_int(config, "AdvOut", "RecSplitFileSize", 2048);
      config_set_default_bool(config, "AdvOut", "RecSplitFileResetTimestamps", true);
      for (int i = 1; i <= 6; ++i)
        config_set_default_string(config, "AdvOut", ("Track" + std::to_string(i) + "Bitrate").c_str(), "160");
    }
    Json EncoderOptions(const std::string &selected, bool audio, bool simple = false, bool recording = false)
    {
      auto result = Json::array();
      const char *id;
      if (recording && !simple && !audio)
        result.push_back({{"(Use stream encoder)", "none"}});
      const auto savedId = simple && !audio ? bridge_encoder::VideoCandidates(selected, false).front() : selected;
      const char *savedLabel = nullptr;
      bool selectedListed = false;
      for (size_t i = 0; obs_enum_encoder_types(i, &id); ++i)
      {
        if (obs_get_encoder_type(id) != (audio ? OBS_ENCODER_AUDIO : OBS_ENCODER_VIDEO))
          continue;
        const auto *label = obs_encoder_get_display_name(id);
        if (savedId == id)
          savedLabel = label ? label : id;
        const auto caps = obs_get_encoder_caps(id);
        if (caps & OBS_ENCODER_CAP_DEPRECATED ||
            ((!simple || audio) && (caps & OBS_ENCODER_CAP_INTERNAL)))
          continue;
        std::string value = id;
        if (simple)
        {
          if (audio)
          {
            const auto *codec = obs_get_encoder_codec(id);
            if (!codec || std::string(codec) != "aac")
              continue;
            value = "aac";
            if (!result.empty())
              continue;
          }
          else if (value == "obs_x264")
            value = "x264";
          else if (value == "obs_qsv11_v2")
            value = "qsv";
          else if (value == "ffmpeg_nvenc")
            value = "nvenc";
          else if (value == "h264_texture_amf")
            value = "amd";
          else
            continue;
        }
        if (simple && !audio && savedId == id &&
            (value == "x264" || value == "qsv" || value == "amd"))
          value = selected;
        selectedListed |= value == selected;
        result.push_back({{label ? label : id, value}});
      }
      // Like OBS, retain the current choice even when it is hidden from new selections.
      if (savedLabel && !selectedListed)
      {
        std::string label = savedLabel;
        if (std::any_of(result.begin(), result.end(), [&](const auto &option) { return option.contains(label); }))
          label += " (" + selected + ")";
        result.insert(result.begin(), Json{{label, selected}});
      }
      if (result.empty())
        throw Failure("settings_dependency_unavailable", "No compatible encoder is registered");
      return result;
    }
    Json AudioBitrates()
    {
      Properties properties(obs_get_encoder_properties("ffmpeg_aac"), obs_properties_destroy);
      if (properties)
        if (auto *bitrate = obs_properties_get(properties.get(), "bitrate"))
        {
          if (obs_property_get_type(bitrate) == OBS_PROPERTY_LIST)
          {
            auto values = Json::array();
            for (size_t i = 0; i < obs_property_list_item_count(bitrate); ++i)
            {
              const auto value = obs_property_list_item_int(bitrate, i);
              values.push_back({{std::to_string(value), std::to_string(value)}});
            }
            if (!values.empty())
              return values;
          }
        }
      // The AAC encoder's numeric bitrate property does not expose a discrete list.
      return Options({"64", "96", "128", "160", "192", "224", "256", "288", "320"});
    }
    Json OutputResolutions(config_t *config)
    {
      const auto width = config_get_uint(config, "Video", "BaseCX"), height = config_get_uint(config, "Video", "BaseCY");
      auto options = Json::array();
      for (double factor : {1.0, 1.25, 1.0 / 0.75, 1.5, 1.0 / 0.6, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0})
      {
        const auto value = Res(static_cast<uint64_t>(width / factor) & 0xFFFFFFFE, static_cast<uint64_t>(height / factor) & 0xFFFFFFFE);
        options.push_back({{value, value}});
      }
      return options;
    }
    Json EncoderParameters(const Context &context, const std::string &id, bool recording, bool enabled)
    {
      if (!context.getEncoderSettings)
        throw Failure("settings_dependency_unavailable", "Encoder document getter is required");
      Data data(obs_encoder_defaults(id.c_str()), obs_data_release);
      if (!data)
        throw Failure("unsupported_property", "Encoder defaults are unavailable");
      auto stored = DataFrom(context.getEncoderSettings(recording));
      obs_data_apply(data.get(), stored.get());
      Properties properties(obs_get_encoder_properties(id.c_str()), obs_properties_destroy);
      auto result = PropertyParameters(properties.get(), data.get(), enabled);
      Data serviceLimits(obs_data_create(), obs_data_release);
      if (!recording && config_get_bool(context.basic, "AdvOut", "ApplyServiceSettings"))
      {
        obs_data_set_int(serviceLimits.get(), "bitrate", INT_MAX);
        obs_service_apply_encoder_settings(Service(context, 0), serviceLimits.get(), nullptr);
      }
      for (auto &parameter : result)
        if (parameter["name"] == "bitrate")
        {
          parameter["maxVal"] = INT_MAX;
          const auto limit = obs_data_get_int(serviceLimits.get(), "bitrate");
          if (limit > 0 && limit < INT_MAX)
            parameter["maxVal"] = limit;
        }
      if (recording)
        for (auto &parameter : result)
          parameter["name"] = "Rec" + parameter["name"].get<std::string>();
      return result;
    }
    Json Output(const Context &context)
    {
      auto *config = Required(context.basic);
      OutputDefaults(config);
      if (!context.videoSettingsEnabled)
        throw Failure("settings_dependency_unavailable", "Output activity hook is required");
      const bool enabled = context.videoSettingsEnabled();
      const auto mode = ConfigText(config, "Output", "Mode");
      const bool advanced = mode == "Advanced";
      auto groups = Json::array({Group("Untitled", Json::array({ConfigParameter(config, "Output", "Mode", List, "Output Mode", Options({"Simple", "Advanced"}), enabled)}))});
      const char *section = advanced ? "AdvOut" : "SimpleOutput";
      auto streaming = Json::array(), recording = Json::array();
      const auto add = [&](Json &parameters, const char *name, const char *type, const char *description, Json options = Json::array(), double min = 0, double max = 0)
      {
        parameters.push_back(ConfigParameter(config, section, name, type, description, options, enabled, min, max));
      };
      const auto formats = Options({"mp4", "flv", "mov", "mkv", "mpegts"});
      const auto bitrates = AudioBitrates();
      if (!advanced)
      {
        add(streaming, "VBitrate", "OBS_PROPERTY_INT", "Video Bitrate", Json::array(), 0, 1000000);
        add(streaming, "StreamEncoder", List, "Encoder", EncoderOptions(ConfigText(config, section, "StreamEncoder"), false, true));
        add(streaming, "ABitrate", List, "Audio Bitrate", bitrates);
        add(streaming, "UseAdvanced", Bool, "Enable Advanced Encoder Settings");
        if (config_get_bool(config, section, "UseAdvanced"))
        {
          add(streaming, "EnforceBitrate", Bool, "Enforce streaming service bitrate limits");
          const auto encoder = ConfigText(config, section, "StreamEncoder");
          if (encoder == "qsv" || encoder == "obs_qsv11" || encoder == "obs_qsv11_v2")
            add(streaming, "QSVPreset", List, "Encoder Preset (higher = less CPU)", Options({"speed", "balanced", "quality"}));
          else if (encoder == "amd" || encoder == "h264_texture_amf")
            add(streaming, "AMDPreset", List, "Encoder Preset (higher = less CPU)", Options({"speed", "balanced", "quality"}));
          else if (encoder == "nvenc" || encoder == "jim_nvenc" || encoder == "ffmpeg_nvenc")
          {
            const bool legacy = ConfigText(config, section, "NVENCPreset2").empty() && config_has_user_value(config, section, "NVENCPreset");
            if (legacy)
            {
              // OBS 30 hides the legacy plugin property, but still accepts these
              // values. Keep the saved field truthful, including tune/multipass
              // semantics that cannot be represented by a preset2 value alone.
              add(streaming, "NVENCPreset", List, "Encoder Preset (higher = less CPU)",
                  Options({"mq", "hq", "hp", "default", "ll", "llhq", "llhp"}));
            }
            const auto id = bridge_encoder::VideoCandidates(encoder, false).front();
            Properties properties(obs_get_encoder_properties(id.c_str()), obs_properties_destroy);
            auto *preset = properties ? obs_properties_get(properties.get(), "preset2") : nullptr;
            if (!preset || obs_property_get_type(preset) != OBS_PROPERTY_LIST || obs_property_list_format(preset) != OBS_COMBO_FORMAT_STRING)
              throw Failure("settings_dependency_unavailable", "NVENC preset properties are unavailable");
            auto choices = legacy ? Json::array({{{"Use legacy preset", ""}}}) : Json::array();
            for (size_t i = 0; i < obs_property_list_item_count(preset); ++i)
              if (!obs_property_list_item_disabled(preset, i))
                choices.push_back({{obs_property_list_item_name(preset, i), obs_property_list_item_string(preset, i)}});
            streaming.push_back(Parameter("NVENCPreset2", List, "Encoder Preset (higher = less CPU)",
                                          legacy ? "" : ConfigText(config, section, "NVENCPreset2"), StringList, choices, enabled));
            add(streaming, "NVENCBFrames", "OBS_PROPERTY_INT", "B-frames", Json::array(), 0, 4);
          }
          else
          {
            add(streaming, "Preset", List, "Encoder Preset (higher = less CPU)", Options({"ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower"}));
            add(streaming, "x264Settings", "OBS_PROPERTY_EDIT_TEXT", "Custom Encoder Settings");
          }
        }
        add(recording, "FilePath", "OBS_PROPERTY_PATH", "Recording Path");
        add(recording, "FileNameWithoutSpace", Bool, "Generate File Name without Space");
        add(recording, "RecQuality", List, "Recording Quality", Json::array({{{"Same as stream", "Stream"}}, {{"High Quality, Medium File Size", "Small"}}, {{"Indistinguishable Quality, Large File Size", "HQ"}}, {{"Lossless Quality, Tremendously Large File Size", "Lossless"}}}));
        add(recording, "RecFormat", List, "Recording Format", formats);
        const auto quality = ConfigText(config, section, "RecQuality");
        if (quality == "Small" || quality == "HQ")
          add(recording, "RecEncoder", List, "Encoder", EncoderOptions(ConfigText(config, section, "RecEncoder"), false, true, true));
        add(recording, "RecAEncoder", List, "Audio Encoder", EncoderOptions(ConfigText(config, section, "RecAEncoder"), true, true, true));
        add(recording, "MuxerCustom", "OBS_PROPERTY_EDIT_TEXT", "Custom Muxer Settings");
      }
      else
      {
        auto tracks = Json::array();
        for (int i = 1; i <= 6; ++i)
          tracks.push_back({{std::to_string(i), std::to_string(i)}});
        add(streaming, "TrackIndex", List, "Audio Track", tracks);
        Data serviceSettings(obs_service_get_settings(Service(context, 0)), obs_data_release);
        if (std::string(obs_data_get_string(serviceSettings.get(), "service")) == "Twitch")
        {
          add(streaming, "VodTrackEnabled", Bool, "Twitch VOD Track");
          if (config_get_bool(config, section, "VodTrackEnabled"))
            add(streaming, "VodTrackIndex", List, "Twitch VOD Track", tracks);
        }
        add(streaming, "Encoder", List, "Encoder", EncoderOptions(ConfigText(config, section, "Encoder"), false));
        add(streaming, "ApplyServiceSettings", Bool, "Enforce streaming service encoder settings");
        add(streaming, "Rescale", Bool, "Rescale Output");
        streaming.back()["visible"] = ConfigText(config, section, "Encoder") != "jim_nvenc";
        if (config_get_bool(config, section, "Rescale"))
        {
          add(streaming, "RescaleRes", Resolution, "Output Resolution", OutputResolutions(config));
          streaming.back()["subType"] = StringList;
          streaming.back()["visible"] = ConfigText(config, section, "Encoder") != "jim_nvenc";
        }
        auto encoder = EncoderParameters(context, ConfigText(config, section, "Encoder"), false, enabled);
        streaming.insert(streaming.end(), encoder.begin(), encoder.end());
        add(recording, "RecType", List, "Type", Options({"Standard"}));
        if (ConfigText(config, section, "RecType") != "Standard")
          throw Failure("unsupported_property", "Fixed OSN exposes only Standard recording settings");
        add(recording, "RecFilePath", "OBS_PROPERTY_PATH", "Recording Path");
        add(recording, "RecFileNameWithoutSpace", Bool, "Generate File Name without Space");
        add(recording, "RecFormat", List, "Recording Format", formats);
        const bool multitrack = ConfigText(config, section, "RecFormat") != "flv";
        add(recording, "RecTracks", "OBS_PROPERTY_BITMASK", multitrack ? "Audio Track" : "Audio Track (Format FLV does not support multiple audio tracks per recording)");
        recording.back()["enabled"] = multitrack;
        add(recording, "RecEncoder", List, "Encoder", EncoderOptions(ConfigText(config, section, "RecEncoder"), false, false, true));
        add(recording, "RecAEncoder", List, "Audio Encoder", EncoderOptions(ConfigText(config, section, "RecAEncoder"), true));
        add(recording, "RecRescale", Bool, "Rescale Output");
        if (config_get_bool(config, section, "RecRescale"))
        {
          add(recording, "RecRescaleRes", Resolution, "Output Resolution", OutputResolutions(config));
          recording.back()["subType"] = StringList;
        }
        add(recording, "RecMuxerCustom", "OBS_PROPERTY_EDIT_TEXT", "Custom Muxer Settings");
        add(recording, "RecSplitFile", Bool, "Automatic File Splitting");
        const auto splitStart = recording.size();
        add(recording, "RecSplitFileType", List, "", Json::array({{{"Split by Time", "Time"}}, {{"Split by Size", "Size"}}, {{"Only split manually", "Manual"}}}));
        const auto split = ConfigText(config, section, "RecSplitFileType");
        if (split == "Time")
          add(recording, "RecSplitFileTime", Uint, "Split Time (min)", Json::array(), 1, 525600);
        if (split == "Size")
          add(recording, "RecSplitFileSize", Uint, "Split Size (MB)", Json::array(), 20, 1073741824);
        add(recording, "RecSplitFileResetTimestamps", Bool, "Reset timestamps at the beginning of each split file");
        for (size_t i = splitStart; i < recording.size(); ++i)
          recording[i]["visible"] = config_get_bool(config, section, "RecSplitFile");
        const auto recordingId = ConfigText(config, section, "RecEncoder");
        if (recordingId != "none")
        {
          auto parameters = EncoderParameters(context, recordingId, true, enabled);
          recording.insert(recording.end(), parameters.begin(), parameters.end());
        }
      }
      groups.push_back(Group("Streaming", streaming));
      groups.push_back(Group("Recording", recording));
      if (advanced)
        for (int i = 1; i <= 6; ++i)
        {
          auto parameters = Json::array();
          const auto prefix = "Track" + std::to_string(i);
          add(parameters, (prefix + "Bitrate").c_str(), List, "Audio Bitrate", bitrates);
          add(parameters, (prefix + "Name").c_str(), "OBS_PROPERTY_EDIT_TEXT", "Name");
          groups.push_back(Group(("Audio - Track " + std::to_string(i)).c_str(), parameters));
        }
      auto replay = Json::array();
      add(replay, "RecRB", Bool, "Enable Replay Buffer");
      if (config_get_bool(config, section, "RecRB"))
        add(replay, "RecRBTime", "OBS_PROPERTY_INT", "Maximum Replay Time (Seconds)", Json::array(), 0, 21599);
      if (bridge_obs::MultipleRendering())
        add(replay, "replayBufferUseStreamOutput", Bool, "Use stream output");
      groups.push_back(Group("Replay Buffer", replay));
      return groups;
    }
    void SaveOutput(const Context &context, const Json &groups)
    {
      RequireIdle(context);
      auto *config = Required(context.basic);
      if (!context.outputsChanged)
        throw Failure("settings_dependency_unavailable", "Output invalidation hook is required");
      if (groups.empty() || groups[0].at("nameSubCategory") != "Untitled" || groups[0].at("parameters").size() != 1)
        throw Failure("invalid_argument", "Missing Output mode");
      const auto &modeParameter = groups[0]["parameters"][0];
      if (modeParameter.at("name") != "Mode" || modeParameter.at("type") != List || modeParameter.at("subType") != StringList)
        throw Failure("invalid_argument", "Unexpected Output mode parameter");
      const auto mode = Text(modeParameter.at("currentValue"));
      if (mode != "Simple" && mode != "Advanced")
        throw Failure("invalid_argument", "Unknown Output mode");
      if (mode != ConfigText(config, "Output", "Mode"))
      {
        config_set_string(config, "Output", "Mode", mode.c_str());
        Flush(config);
        context.outputsChanged();
        return;
      }
      auto schema = Output(context);
      ValidateAgainst(groups, schema);
      const bool advanced = mode == "Advanced";
      const char *section = advanced ? "AdvOut" : "SimpleOutput";
      if (!advanced)
        for (const auto &group : groups)
          for (const auto &parameter : group.at("parameters"))
            if (parameter.at("name") == "NVENCBFrames")
            {
              const auto value = parameter.at("currentValue").get<int64_t>();
              if (value < 0 || value > 4)
                throw Failure("invalid_argument", "NVENC B-frames must be between 0 and 4");
            }
      Json stream = Json::object(), record = Json::object();
      if (advanced)
      {
        if (!context.setEncoderSettings || context.configDirectory.empty())
          throw Failure("settings_dependency_unavailable", "Encoder setter and settings directory are required");
        stream = context.getEncoderSettings(false);
        record = context.getEncoderSettings(true);
      }
      std::vector<Json> configGroups;
      for (size_t i = 1; i < groups.size(); ++i)
      {
        auto configParameters = Json::array();
        size_t pluginStart = groups[i]["parameters"].size();
        bool encoderChanged = false;
        if (advanced && (i == 1 || i == 2))
        {
          const char *key = i == 1 ? "Encoder" : "RecEncoder";
          const auto previous = ConfigText(config, section, key);
          if (previous != "none")
            pluginStart -= EncoderParameters(context, previous, i == 2, true).size();
          for (const auto &parameter : groups[i]["parameters"])
            if (parameter["name"] == key)
            {
              const auto next = Text(parameter.at("currentValue"));
              encoderChanged = next != previous;
              if (encoderChanged)
              {
                if (next == "none" && i == 2)
                  record = Json::object();
                else
                {
                  Data defaults(obs_encoder_defaults(next.c_str()), obs_data_release);
                  if (!defaults || obs_get_encoder_type(next.c_str()) != OBS_ENCODER_VIDEO)
                    throw Failure("unsupported_property", "Unknown video encoder");
                  (i == 1 ? stream : record) = Document(defaults.get());
                }
              }
            }
        }
        for (size_t j = 0; j < groups[i]["parameters"].size(); ++j)
        {
          const auto &parameter = groups[i]["parameters"][j];
          const auto name = Text(parameter.at("name"));
          // Merely saving a legacy form must not create a modern shadow value.
          // An explicit nonempty modern selection is persisted and takes priority.
          if (!advanced && name == "NVENCPreset2" && Text(parameter.at("currentValue")).empty() &&
              config_has_user_value(config, section, "NVENCPreset"))
            continue;
          if (j >= pluginStart)
          {
            if (!encoderChanged)
              (i == 1 ? stream : record)[i == 2 ? name.substr(3) : name] = parameter.at("currentValue");
          }
          else
            configParameters.push_back(parameter);
        }
        configGroups.push_back(std::move(configParameters));
      }
      for (const auto &parameters : configGroups)
        WriteConfig(config, section, parameters);
      if (advanced)
      {
        config_set_bool(config, section, "UseRescale", config_get_bool(config, section, "Rescale"));
        config_set_bool(config, section, "RecUseRescale", config_get_bool(config, section, "RecRescale"));
        if (ConfigText(config, section, "RecFormat") == "flv")
          config_set_uint(config, section, "RecTracks", 1);
        if (config_get_bool(config, "Output", "DynamicBitrate") && ConfigText(config, section, "Encoder") == "jim_nvenc")
          stream["lookahead"] = false;
        context.setEncoderSettings(stream, record);
        PersistDocument(context, "streamEncoder.json", stream);
        PersistDocument(context, "recordEncoder.json", record);
      }
      if (config_get_bool(config, section, "replayBufferUseStreamOutput"))
        bridge_obs::SetReplayMode(bridge_obs::OBS_STREAMING_REPLAY_BUFFER_RENDERING);
      else
        bridge_obs::SetReplayMode(bridge_obs::OBS_RECORDING_REPLAY_BUFFER_RENDERING);
      Flush(config);
      context.outputsChanged();
    }
    std::string Utf8(const wchar_t *text)
    {
      if (!text)
        return "";
      const auto length = static_cast<int>(wcslen(text));
      const auto size = WideCharToMultiByte(CP_UTF8, 0, text, length, nullptr, 0, nullptr, nullptr);
      std::string result(size, '\0');
      if (size)
        WideCharToMultiByte(CP_UTF8, 0, text, length, &result[0], size, nullptr, nullptr);
      return result;
    }
    Json VideoDevices()
    {
      const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
      if (FAILED(init) && init != RPC_E_CHANGED_MODE)
        throw Failure("device_enumeration_failed", "Cannot initialize COM");
      struct ComScope
      {
        bool initialized;
        ~ComScope()
        {
          if (initialized)
            CoUninitialize();
        }
      } scope{SUCCEEDED(init)};
      using Microsoft::WRL::ComPtr;
      ComPtr<ICreateDevEnum> enumerator;
      if (FAILED(CoCreateInstance(CLSID_SystemDeviceEnum, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&enumerator))))
        throw Failure("device_enumeration_failed", "Cannot create DirectShow enumerator");
      ComPtr<IEnumMoniker> monikers;
      const auto hr = enumerator->CreateClassEnumerator(CLSID_VideoInputDeviceCategory, &monikers, 0);
      auto devices = Json::array();
      if (hr == S_FALSE)
        return devices;
      if (FAILED(hr))
        throw Failure("device_enumeration_failed", "Cannot enumerate video devices");
      ComPtr<IMoniker> moniker;
      HRESULT next;
      while ((next = monikers->Next(1, &moniker, nullptr)) == S_OK)
      {
        ComPtr<IPropertyBag> bag;
        if (SUCCEEDED(moniker->BindToStorage(nullptr, nullptr, IID_PPV_ARGS(&bag))))
        {
          VARIANT name, path;
          VariantInit(&name);
          VariantInit(&path);
          if (SUCCEEDED(bag->Read(L"FriendlyName", &name, nullptr)) && name.vt == VT_BSTR)
          {
            const auto description = Utf8(name.bstrVal);
            auto id = description + ":"; // Fixed OSN's dshow identity is FriendlyName:DevicePath.
            if (SUCCEEDED(bag->Read(L"DevicePath", &path, nullptr)) && path.vt == VT_BSTR)
              id += Utf8(path.bstrVal);
            devices.push_back({{"description", description}, {"id", id}});
          }
          VariantClear(&path);
          VariantClear(&name);
        }
        moniker.Reset();
      }
      if (FAILED(next))
        throw Failure("device_enumeration_failed", "Video device enumeration failed");
      return devices;
    }
  }
  void InitializeDefaults(config_t *basic)
  {
    Required(basic);
    wchar_t directory[MAX_PATH] = {};
    if (FAILED(SHGetFolderPathW(nullptr, CSIDL_MYVIDEO, nullptr, SHGFP_TYPE_CURRENT, directory)))
      throw Failure("settings_dependency_unavailable", "Windows Videos directory is unavailable");
    const int length = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, directory, -1, nullptr, 0, nullptr, nullptr);
    if (length <= 1)
      throw Failure("settings_dependency_unavailable", "Windows Videos directory is invalid");
    std::string path(static_cast<size_t>(length), '\0');
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, directory, -1, path.data(), length, nullptr, nullptr))
      throw Failure("settings_dependency_unavailable", "Cannot encode Windows Videos directory");
    path.pop_back();
    config_set_default_string(basic, "SimpleOutput", "FilePath", path.c_str());
    config_set_default_string(basic, "AdvOut", "RecFilePath", path.c_str());
    config_set_default_string(basic, "AdvOut", "FFFilePath", path.c_str());
    config_set_default_bool(basic, "Audio", "DisableAudioDucking", true);
  }
  Json DefaultServiceDocument()
  {
    return {{"type", "rtmp_common"}, {"settings", {{"streamType", "rtmp_common"}, {"service", "Twitch"}, {"show_all", false}, {"server", "auto"}, {"key", ""}}}};
  }
  bool ApplyAudioDucking(bool disable)
  {
    const HRESULT initialized = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(initialized) && initialized != RPC_E_CHANGED_MODE)
      return false;
    struct ComScope
    {
      bool owned;
      ~ComScope()
      {
        if (owned)
          CoUninitialize();
      }
    } com{SUCCEEDED(initialized)};
    if (disable)
    {
      HKEY key = nullptr;
      if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Multimedia\\Audio", 0, nullptr,
                          REG_OPTION_NON_VOLATILE, KEY_READ | KEY_WRITE, nullptr, &key, nullptr) != ERROR_SUCCESS)
        return false;
      const DWORD preference = 3;
      const auto status = RegSetValueExW(key, L"UserDuckingPreference", 0, REG_DWORD,
                                         reinterpret_cast<const BYTE *>(&preference), sizeof(preference));
      RegCloseKey(key);
      if (status != ERROR_SUCCESS)
        return false;
    }
    Microsoft::WRL::ComPtr<IMMDeviceEnumerator> enumerator;
    Microsoft::WRL::ComPtr<IMMDevice> device;
    Microsoft::WRL::ComPtr<IAudioSessionManager2> manager;
    Microsoft::WRL::ComPtr<IAudioSessionControl> control;
    Microsoft::WRL::ComPtr<IAudioSessionControl2> control2;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&enumerator))))
      return false;
    if (FAILED(enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device)))
      return false;
    if (FAILED(device->Activate(__uuidof(IAudioSessionManager2), CLSCTX_INPROC_SERVER, nullptr,
                                reinterpret_cast<void **>(manager.GetAddressOf()))))
      return false;
    if (FAILED(manager->GetAudioSessionControl(nullptr, 0, &control)))
      return false;
    if (FAILED(control.As(&control2)))
      return false;
    return SUCCEEDED(control2->SetDuckingPreference(disable));
  }
  Json Operation(const std::string &operation, const Json &args, const Context &context)
  {
    try
    {
      if (!args.is_array())
        throw Failure("invalid_argument", "Settings arguments must be an array");
      if (operation == "settings.videoDevices")
      {
        if (!args.empty())
          throw Failure("invalid_argument", "Unexpected device arguments");
        return VideoDevices();
      }
      if (operation != "settings.get" && operation != "settings.save")
        throw Failure("unsupported_operation", "Settings operation is not implemented");
      if (args.size() != (operation == "settings.get" ? 1 : 2))
        throw Failure("invalid_argument", "Unexpected settings arguments");
      const auto category = Text(args.at(0));
      if (operation == "settings.get")
      {
        bool known = false;
        for (const auto *name : Categories)
          if (category == name)
            known = true;
        if (!known)
          return Json::array();
        if (category == "Hotkeys")
          return Json::object();
        Json data;
        if (category == "General")
          data = General(context.global);
        else if (category == "Audio")
          data = Audio(context.basic);
        else if (category == "Video")
          data = Video(context);
        else if (category == "Stream" || category == "StreamSecond")
          data = Stream(context, category == "Stream" ? 0 : 1);
        else if (category == "Output")
          data = Output(context);
        else if (category == "Advanced")
          data = Advanced(context);
        else
          throw Failure("unsupported_category", "Unsupported settings category");
        return {{"data", std::move(data)}, {"type", category == "Output" && ConfigText(context.basic, "Output", "Mode") == "Advanced" ? 1 : 0}};
      }
      const auto &groups = args.at(1);
      ValidateGroups(groups);
      if (category == "General")
        SaveGeneral(context.global, groups);
      else if (category == "Audio")
        SaveAudio(context.basic, groups);
      else if (category == "Video")
        SaveVideo(context.basic, groups);
      else if (category == "Stream" || category == "StreamSecond")
        SaveStream(context, category == "Stream" ? 0 : 1, groups);
      else if (category == "Output")
        SaveOutput(context, groups);
      else if (category == "Advanced")
        SaveAdvanced(context, groups);
      else
        throw Failure("unsupported_category", "Saving this category is not implemented");
      return nullptr;
    }
    catch (const Json::exception &)
    {
      throw Failure("invalid_argument", "Malformed OBS settings data");
    }
  }
}

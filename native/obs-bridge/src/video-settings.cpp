#include "obs-adapter.hpp"
#include "video-settings.hpp"
#include "backend-error.hpp"

#include <windows.h>
#include <iterator>
#include <string>

namespace bridge_video
{
  using Json = nlohmann::json;
  using bridge_backend::Error;
  std::vector<std::pair<uint32_t, uint32_t>> DisplayResolutions()
  {
    std::vector<std::pair<uint32_t, uint32_t>> result;
    EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR monitor, HDC, LPRECT, LPARAM data) -> BOOL
                        {
    MONITORINFO info{sizeof(MONITORINFO)};
    if (GetMonitorInfoW(monitor, &info)) {
      auto& resolutions = *reinterpret_cast<std::vector<std::pair<uint32_t, uint32_t>>*>(data);
      const auto width = info.rcMonitor.right - info.rcMonitor.left;
      const auto height = info.rcMonitor.bottom - info.rcMonitor.top;
      if (width > 0 && height > 0) resolutions.emplace_back(width, height);
    }
    return TRUE; }, reinterpret_cast<LPARAM>(&result));
    return result;
  }

  Json VideoInfo(const bridge_obs::VideoInfo &info)
  {
    return {{"fpsNum", info.fps_num}, {"fpsDen", info.fps_den}, {"fpsType", info.fps_type}, {"baseWidth", info.base_width}, {"baseHeight", info.base_height}, {"outputWidth", info.output_width}, {"outputHeight", info.output_height}, {"outputFormat", info.output_format}, {"colorspace", info.colorspace}, {"range", info.range}, {"scaleType", info.scale_type}};
  }
  bridge_obs::VideoInfo UpdatedVideo(bridge_obs::VideoInfo info, const Json &settings)
  {
    info.fps_num = settings.at("fpsNum").get<uint32_t>();
    info.fps_den = settings.at("fpsDen").get<uint32_t>();
    info.fps_type = settings.at("fpsType").get<uint32_t>();
    info.base_width = settings.at("baseWidth").get<uint32_t>();
    info.base_height = settings.at("baseHeight").get<uint32_t>();
    info.output_width = settings.at("outputWidth").get<uint32_t>();
    info.output_height = settings.at("outputHeight").get<uint32_t>();
    info.output_format = static_cast<video_format>(settings.at("outputFormat").get<int>());
    info.colorspace = static_cast<video_colorspace>(settings.at("colorspace").get<int>());
    info.range = static_cast<video_range_type>(settings.at("range").get<int>());
    info.scale_type = static_cast<obs_scale_type>(settings.at("scaleType").get<int>());
    if (!info.fps_num || !info.fps_den || info.base_width < 2 || info.base_height < 2 ||
        info.output_width < 2 || info.output_height < 2 || info.base_width > 16384 ||
        info.base_height > 16384 || info.output_width > 16384 || info.output_height > 16384)
      throw Error("invalid_argument", "Invalid video dimensions or frame rate");
    if (info.output_format <= VIDEO_FORMAT_NONE || info.output_format > VIDEO_FORMAT_R10L ||
        info.colorspace < VIDEO_CS_DEFAULT || info.colorspace > VIDEO_CS_2100_HLG ||
        info.range < VIDEO_RANGE_DEFAULT || info.range > VIDEO_RANGE_FULL ||
        info.scale_type < OBS_SCALE_DISABLE || info.scale_type > OBS_SCALE_AREA)
      throw Error("invalid_argument", "Invalid video format or color configuration");
    return info;
  }

  void DefaultVideoResolution(bridge_obs::VideoInfo *canvas)
  {
    std::pair<uint32_t, uint32_t> dimensions{};
    EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR monitor, HDC, LPRECT, LPARAM data) -> BOOL
                        {
    MONITORINFO info{sizeof(MONITORINFO)};
    if (GetMonitorInfoW(monitor, &info)) {
      const auto width = static_cast<uint32_t>(info.rcMonitor.right - info.rcMonitor.left);
      const auto height = static_cast<uint32_t>(info.rcMonitor.bottom - info.rcMonitor.top);
      auto& best = *reinterpret_cast<std::pair<uint32_t, uint32_t>*>(data);
      const auto area = static_cast<uint64_t>(width) * height;
      if (area <= 1920ULL * 1080 && area > static_cast<uint64_t>(best.first) * best.second)
        best = {width, height};
    }
    return TRUE; }, reinterpret_cast<LPARAM>(&dimensions));
    canvas->base_width = dimensions.first ? dimensions.first : 1920;
    canvas->base_height = dimensions.second ? dimensions.second : 1080;
    const double factors[] = {1.0, 1.25, 4.0 / 3, 1.5, 5.0 / 3, 1.75, 2, 2.25, 2.5, 2.75, 3};
    for (const auto factor : factors)
    {
      canvas->output_width = static_cast<uint32_t>(canvas->base_width / factor);
      canvas->output_height = static_cast<uint32_t>(canvas->base_height / factor);
      if (canvas->output_width <= 1280 || canvas->output_height <= 720)
        break;
    }
    if (!canvas->output_width || !canvas->output_height)
    {
      canvas->output_width = 1280;
      canvas->output_height = 720;
    }
  }

  static const char *VideoFormatName(uint32_t format)
  {
    if (format == VIDEO_FORMAT_BGRA)
      return "RGB"; // Match the OBS config token for BGRA.
    if ((format > VIDEO_FORMAT_NONE && format <= VIDEO_FORMAT_P010) ||
        format == VIDEO_FORMAT_P216 || format == VIDEO_FORMAT_P416)
      return get_video_format_name(static_cast<video_format>(format));
    return "I420";
  }
  uint32_t ConfigFormat(config_t *config, const char *section)
  {
    const std::string value = config_get_string(config, section, "ColorFormat");
    if (value == "BGRA")
      return VIDEO_FORMAT_BGRA;
    if (value == "P216")
      return VIDEO_FORMAT_P216;
    if (value == "P416")
      return VIDEO_FORMAT_P416;
    for (uint32_t i = 1; i <= VIDEO_FORMAT_P010; ++i)
      if (value == VideoFormatName(i))
        return i;
    return VIDEO_FORMAT_I420;
  }
  static const char *ColorspaceName(uint32_t colorspace)
  {
    static const char *names[] = {"709", "601", "709", "sRGB", "2100PQ", "2100HLG"};
    return colorspace < std::size(names) ? names[colorspace] : "709";
  }
  uint32_t ConfigColorspace(config_t *config, const char *section)
  {
    const std::string value = config_get_string(config, section, "ColorSpace");
    for (uint32_t i = 1; i <= VIDEO_CS_2100_HLG; ++i)
      if (value == ColorspaceName(i))
        return i;
    return VIDEO_CS_DEFAULT;
  }
  uint32_t ConfigRange(config_t *config, const char *section)
  {
    const std::string value = config_get_string(config, section, "ColorRange");
    if (value == "Full")
      return VIDEO_RANGE_FULL;
    return value == "Partial" ? VIDEO_RANGE_PARTIAL : VIDEO_RANGE_DEFAULT;
  }
  static const char *ScaleName(uint32_t scale)
  {
    return scale == OBS_SCALE_BICUBIC ? "bicubic" : scale == OBS_SCALE_LANCZOS ? "lanczos"
                                                                               : "bilinear";
  }
  Json LegacyVideo(config_t *config)
  {
    const auto type = config_get_uint(config, "Video", "FPSType");
    uint64_t num = 30, den = 1;
    if (type == 0)
    {
      const std::string value = config_get_string(config, "Video", "FPSCommon");
      if (value == "24 NTSC")
      {
        num = 24000;
        den = 1001;
      }
      else if (value == "29.97")
      {
        num = 30000;
        den = 1001;
      }
      else if (value == "59.94")
      {
        num = 60000;
        den = 1001;
      }
      else if (value == "10" || value == "20" || value == "25" || value == "48" || value == "60")
        num = std::stoul(value);
    }
    else if (type == 1)
      num = config_get_uint(config, "Video", "FPSInt");
    else if (type == 2)
    {
      num = config_get_uint(config, "Video", "FPSNum");
      den = config_get_uint(config, "Video", "FPSDen");
    }
    const std::string scale = config_get_string(config, "Video", "ScaleType");
    return {{"fpsNum", num}, {"fpsDen", den}, {"fpsType", type}, {"baseWidth", config_get_uint(config, "Video", "BaseCX")}, {"baseHeight", config_get_uint(config, "Video", "BaseCY")}, {"outputWidth", config_get_uint(config, "Video", "OutputCX")}, {"outputHeight", config_get_uint(config, "Video", "OutputCY")}, {"outputFormat", ConfigFormat(config, "Video")}, {"colorspace", ConfigColorspace(config, "Video")}, {"range", ConfigRange(config, "Video")}, {"scaleType", scale == "bicubic" ? OBS_SCALE_BICUBIC : scale == "lanczos" ? OBS_SCALE_LANCZOS
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              : OBS_SCALE_BILINEAR}};
  }
  void SetLegacyVideo(config_t *config, const Json &value)
  {
    const auto num = value.at("fpsNum").get<uint32_t>();
    auto den = value.at("fpsDen").get<uint32_t>();
    if (!den)
      den = 1;
    const auto type = value.at("fpsType").get<uint32_t>();
    for (const auto &entry : {std::pair{"baseWidth", "BaseCX"}, {"baseHeight", "BaseCY"}, {"outputWidth", "OutputCX"}, {"outputHeight", "OutputCY"}})
      config_set_uint(config, "Video", entry.second, value.at(entry.first).get<uint32_t>());
    config_set_uint(config, "Video", "FPSType", type);
    config_set_uint(config, "Video", "FPSNum", num);
    config_set_uint(config, "Video", "FPSDen", type == 2 ? den : value.at("fpsDen").get<uint32_t>());
    if (type == 1)
      config_set_uint(config, "Video", "FPSInt", num);
    if (type == 0)
    {
      const auto fps = num / den == 23 ? 24 : num / den;
      const auto prefix = std::to_string(fps).substr(0, 2);
      for (const auto *common : {"10", "20", "24 NTSC", "29.97", "30", "48", "59.94", "60"})
      {
        if (prefix == std::string(common).substr(0, 2))
        {
          config_set_string(config, "Video", "FPSCommon", common);
          break;
        }
      }
    }
    config_set_string(config, "Video", "ColorFormat", VideoFormatName(value.at("outputFormat").get<uint32_t>()));
    config_set_string(config, "Video", "ColorSpace", ColorspaceName(value.at("colorspace").get<uint32_t>()));
    config_set_string(config, "Video", "ColorRange", value.at("range").get<uint32_t>() == VIDEO_RANGE_FULL ? "Full" : "Partial");
    config_set_string(config, "Video", "ScaleType", ScaleName(value.at("scaleType").get<uint32_t>()));
    SetLastError(ERROR_SUCCESS);
    const int status = config_save_safe(config, "tmp", nullptr);
    // The supplier may run cleanup after the failing API: this is an observed
    // last-error value, not a guarantee of the underlying replacement error.
    const DWORD observedError = GetLastError();
    if (status != CONFIG_SUCCESS)
      throw Error("settings_save_failed", ("Cannot persist OBS video settings config (status=" +
                                           std::to_string(status) + ", last_error_observed=" + std::to_string(observedError) + ")")
                                              .c_str());
  }

}

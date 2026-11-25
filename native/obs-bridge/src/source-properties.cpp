#include "source-properties.hpp"
#include "backend-error.hpp"

#include <cmath>
#include <memory>
#include <utility>

namespace bridge_source_properties
{
  using Json = nlohmann::json;
  using bridge_backend::Error;
  using bridge_backend::String;
  static Json PropertyNumber(double value)
  {
    if (!std::isfinite(value))
      throw Error("invalid_property", "Property contains a nonfinite number");
    return value;
  }
  static Json ListValue(obs_property_t *property, obs_data_t *settings, const char *name,
                        size_t index, bool item)
  {
    switch (obs_property_list_format(property))
    {
    case OBS_COMBO_FORMAT_INT:
      return item ? obs_property_list_item_int(property, index) : static_cast<int>(obs_data_get_int(settings, name));
    case OBS_COMBO_FORMAT_FLOAT:
      return PropertyNumber(item ? obs_property_list_item_float(property, index) : obs_data_get_double(settings, name));
    case OBS_COMBO_FORMAT_BOOL:
      return item ? obs_property_list_item_bool(property, index) : obs_data_get_bool(settings, name);
    case OBS_COMBO_FORMAT_STRING:
      return String(item ? obs_property_list_item_string(property, index) : obs_data_get_string(settings, name));
    default:
      throw Error("invalid_property", "Unsupported list format");
    }
  }
  void Properties(obs_properties_t *properties, obs_data_t *settings, Json &result)
  {
    for (auto *property = obs_properties_first(properties); property; obs_property_next(&property))
    {
      const auto type = obs_property_get_type(property);
      if (type == OBS_PROPERTY_GROUP)
      {
        const bool checkable = obs_property_group_type(property) == OBS_GROUP_CHECKABLE;
        if (checkable)
        {
          result.push_back({{"name", String(obs_property_name(property))},
                            {"description", String(obs_property_description(property))},
                            {"longDescription", String(obs_property_long_description(property))},
                            {"enabled", obs_property_enabled(property)},
                            {"visible", obs_property_visible(property)},
                            {"type", OBS_PROPERTY_BOOL},
                            {"value", obs_data_get_bool(settings, obs_property_name(property))},
                            {"details", Json::object()}});
        }
        const auto firstChild = result.size();
        Properties(obs_property_group_content(property), settings, result);
        for (size_t index = firstChild; index < result.size(); ++index)
        {
          result[index]["visible"] = result[index]["visible"].get<bool>() && obs_property_visible(property);
          result[index]["enabled"] = result[index]["enabled"].get<bool>() && obs_property_enabled(property) && (!checkable || obs_data_get_bool(settings, obs_property_name(property)));
        }
        continue;
      }
      const auto *name = obs_property_name(property);
      Json detail = Json::object();
      Json entry{{"name", String(name)}, {"description", String(obs_property_description(property))}, {"longDescription", String(obs_property_long_description(property))}, {"enabled", obs_property_enabled(property)}, {"visible", obs_property_visible(property)}, {"type", type == OBS_PROPERTY_COLOR_ALPHA ? OBS_PROPERTY_COLOR : type}, {"details", detail}};
      switch (type)
      {
      case OBS_PROPERTY_BOOL:
        entry["value"] = obs_data_get_bool(settings, name);
        break;
      case OBS_PROPERTY_INT:
        entry["value"] = static_cast<int>(obs_data_get_int(settings, name));
        detail = {{"type", obs_property_int_type(property)}, {"min", obs_property_int_min(property)}, {"max", obs_property_int_max(property)}, {"step", obs_property_int_step(property)}};
        break;
      case OBS_PROPERTY_FLOAT:
        entry["value"] = PropertyNumber(obs_data_get_double(settings, name));
        detail = {{"type", obs_property_float_type(property)}, {"min", PropertyNumber(obs_property_float_min(property))}, {"max", PropertyNumber(obs_property_float_max(property))}, {"step", PropertyNumber(obs_property_float_step(property))}};
        break;
      case OBS_PROPERTY_TEXT:
        entry["value"] = String(obs_data_get_string(settings, name));
        detail = {{"type", obs_property_text_type(property)}, {"infoType", obs_property_text_info_type(property)}};
        break;
      case OBS_PROPERTY_PATH:
        entry["value"] = String(obs_data_get_string(settings, name));
        detail = {{"type", obs_property_path_type(property)}, {"filter", String(obs_property_path_filter(property))}, {"defaultPath", String(obs_property_path_default_path(property))}};
        break;
      case OBS_PROPERTY_LIST:
      {
        Json values = Json::array();
        for (size_t index = 0; index < obs_property_list_item_count(property); ++index)
          values.push_back({{"name", String(obs_property_list_item_name(property, index))},
                            {"enabled", !obs_property_list_item_disabled(property, index)},
                            {"value", ListValue(property, settings, name, index, true)}});
        entry["value"] = ListValue(property, settings, name, 0, false);
        detail = {{"type", obs_property_list_type(property)}, {"format", obs_property_list_format(property)}, {"items", values}};
        break;
      }
      case OBS_PROPERTY_COLOR:
      case OBS_PROPERTY_COLOR_ALPHA:
        entry["value"] = static_cast<int>(obs_data_get_int(settings, name));
        break;
      case OBS_PROPERTY_FONT:
      {
        std::unique_ptr<obs_data_t, decltype(&obs_data_release)> font(obs_data_get_obj(settings, name), obs_data_release);
        entry["value"] = {{"face", String(obs_data_get_string(font.get(), "face"))},
                          {"style", String(obs_data_get_string(font.get(), "style"))},
                          {"path", String(obs_data_get_string(font.get(), "path"))},
                          {"size", static_cast<int>(obs_data_get_int(font.get(), "size"))},
                          {"flags", static_cast<uint32_t>(obs_data_get_int(font.get(), "flags"))}};
        break;
      }
      case OBS_PROPERTY_EDITABLE_LIST:
      {
        std::unique_ptr<obs_data_array_t, decltype(&obs_data_array_release)> array(obs_data_get_array(settings, name), obs_data_array_release);
        Json values = Json::array();
        for (size_t index = 0; index < obs_data_array_count(array.get()); ++index)
        {
          std::unique_ptr<obs_data_t, decltype(&obs_data_release)> item(obs_data_array_item(array.get(), index), obs_data_release);
          values.push_back({{"value", String(obs_data_get_string(item.get(), "value"))}});
        }
        entry["value"] = values;
        detail = {{"type", obs_property_editable_list_type(property)}, {"filter", String(obs_property_editable_list_filter(property))}, {"defaultPath", String(obs_property_editable_list_default_path(property))}};
        break;
      }
      case OBS_PROPERTY_FRAME_RATE:
      {
        const auto fpsText = [](media_frames_per_second fps)
        {
          return Json{{"numerator", fps.numerator}, {"denominator", fps.denominator}}.dump();
        };
        media_frames_per_second fps{};
        obs_data_get_frames_per_second(settings, name, &fps, nullptr);
        entry["type"] = OBS_PROPERTY_LIST;
        entry["value"] = fpsText(fps);
        Json values = Json::array();
        for (size_t index = 0; index < obs_property_frame_rate_fps_ranges_count(property); ++index)
        {
          const auto maximum = obs_property_frame_rate_fps_range_max(property, index);
          values.push_back({{"name", std::to_string(maximum.denominator ? maximum.numerator / maximum.denominator : 0)},
                            {"enabled", true},
                            {"value", fpsText(maximum)}});
        }
        detail = {{"type", OBS_COMBO_TYPE_LIST}, {"format", OBS_COMBO_FORMAT_STRING}, {"items", values}};
        break;
      }
      case OBS_PROPERTY_INVALID:
      case OBS_PROPERTY_BUTTON:
#if !NAIR_OBS_UPSTREAM
      case OBS_PROPERTY_CAPTURE:
#endif
        break;
      default:
        throw Error("invalid_property", "Unsupported property type");
      }
      entry["details"] = std::move(detail);
      result.push_back(std::move(entry));
    }
  }
}

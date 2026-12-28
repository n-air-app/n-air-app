#pragma once

#include "backend-error.hpp"
#include <windows.h>
#include <filesystem>
#include <map>
#include <string>

namespace bridge_obs {
// Video-source updates are deferred; retain registrations until OBS has destroyed all sources.
class PrivateFonts {
  std::map<std::filesystem::path, int> files;

public:
  PrivateFonts() = default;
  PrivateFonts(const PrivateFonts &) = delete;
  PrivateFonts &operator=(const PrivateFonts &) = delete;
  ~PrivateFonts() { Clear(); }
  bool Prepare(const std::string &type, const nlohmann::json &settings) {
    const auto value = settings.find("custom_font");
    if (value == settings.end() || value->is_null() || *value == "")
      return false;
    if (!value->is_string())
      throw bridge_backend::Error("invalid_argument", "custom_font must be a string or null");
    if (type != "text_gdiplus" && type != "text_gdiplus_v2" && type != "text_gdiplus_v3")
      throw bridge_backend::Error("unsupported_feature", "custom_font is supported only for GDI+ text sources");
    const auto path = std::filesystem::u8path(value->get<std::string>());
    if (path.native().find(L'\0') != std::wstring::npos)
      throw bridge_backend::Error("invalid_argument", "custom_font contains a null character");
    std::error_code error;
    if (!std::filesystem::is_regular_file(path, error)) {
      // Legacy collections store a library filename before the app downloads and updates it.
      if (!path.has_parent_path() && !path.has_root_path())
        return false;
      throw bridge_backend::Error("font_load_failed", "Custom font file does not exist or cannot be read");
    }
    const auto canonical = std::filesystem::canonical(path, error);
    if (error)
      throw bridge_backend::Error("font_load_failed", "Cannot resolve custom font file");
    if (files.count(canonical))
      return true;
    const int count = AddFontResourceExW(canonical.c_str(), FR_PRIVATE, nullptr);
    if (!count)
      throw bridge_backend::Error("font_load_failed", "Windows cannot load custom font file");
    try {
      files.emplace(canonical, count);
    } catch (...) {
      RemoveFontResourceExW(canonical.c_str(), FR_PRIVATE, nullptr);
      throw;
    }
    return true;
  }
  void Clear() noexcept {
    for (const auto &file : files)
      RemoveFontResourceExW(file.first.c_str(), FR_PRIVATE, nullptr);
    files.clear();
  }
};
}

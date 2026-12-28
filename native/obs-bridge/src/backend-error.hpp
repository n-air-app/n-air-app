#pragma once

#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>
#include <utility>

namespace bridge_backend {
using Json = nlohmann::json;
struct Error : std::runtime_error {
  std::string code;
  Error(std::string code, const char *message) : std::runtime_error(message), code(std::move(code)) {}
};
inline std::string String(const char *value) { return value ? value : ""; }
inline std::string Text(const Json &value) {
  if (!value.is_string())
    throw Error("invalid_argument", "Expected a string");
  auto text = value.get<std::string>();
  if (text.find('\0') != std::string::npos)
    throw Error("invalid_argument", "NUL is not allowed");
  return text;
}
}

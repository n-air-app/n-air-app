#pragma once

#include <obs.h>
#include <string_view>

namespace bridge_output
{
  struct SignalResult
  {
    int code;
    const char *error;
  };

  inline SignalResult SignalStatus(std::string_view signal, int code, const char *lastError)
  {
    if (signal == "stop" && code == OBS_OUTPUT_SUCCESS)
      return {code, ""};

    if (lastError && *lastError)
    {
      // Plugin errors can contain server URLs or credentials.
      return {code == OBS_OUTPUT_SUCCESS ? OBS_OUTPUT_ERROR : code, "Output failed"};
    }
    return {code, ""};
  }
}

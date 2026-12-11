#include "output-signal.hpp"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>
#include <string_view>

int main()
{
  constexpr auto pluginError = "rtmp://example.invalid/live/synthetic-key";
  const auto stopped = bridge_output::SignalStatus("stop", OBS_OUTPUT_SUCCESS, pluginError);
  assert(stopped.code == OBS_OUTPUT_SUCCESS && std::string_view(stopped.error).empty());

  const auto failed = bridge_output::SignalStatus("stop", OBS_OUTPUT_DISCONNECTED, pluginError);
  assert(failed.code == OBS_OUTPUT_DISCONNECTED && std::string_view(failed.error) == "Output failed");

  const auto replay = bridge_output::SignalStatus("writing_error", OBS_OUTPUT_SUCCESS, pluginError);
  assert(replay.code == OBS_OUTPUT_ERROR && std::string_view(replay.error) == "Output failed");
}

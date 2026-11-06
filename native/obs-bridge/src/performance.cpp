#include "performance.hpp"
#include <cmath>
#include <sstream>
#include <stdexcept>

namespace
{
  constexpr double MiB = 1024.0 * 1024.0;
  std::string DiskSpace(config_t *basic)
  {
    const auto text = [basic](const char *section, const char *key)
    {
      const auto *value = config_get_string(basic, section, key);
      return value ? std::string(value) : std::string();
    };
    const bool advanced = text("Output", "Mode") == "Advanced";
    const auto path = advanced
                          ? text("AdvOut", text("AdvOut", "RecType") == "FFmpeg" ? "FFFilePath" : "RecFilePath")
                          : text("SimpleOutput", "FilePath");
    const uint64_t bytes = path.empty() ? 0 : os_get_free_disk_space(path.c_str());
    constexpr uint64_t GiB = 1024ULL * 1024ULL * 1024ULL;
    constexpr uint64_t TiB = GiB * 1024ULL;
    std::ostringstream result;
    if (bytes > TiB)
      result << static_cast<double>(bytes) / TiB << " TB";
    else if (bytes > GiB)
      result << static_cast<double>(bytes) / GiB << " GB";
    else
      result << static_cast<double>(bytes) / MiB << " MB";
    return result.str();
  }
}

PerformanceStatistics::PerformanceStatistics() : cpu_(os_cpu_usage_info_start())
{
  if (!cpu_)
    throw std::runtime_error("Cannot initialize process CPU statistics");
}
PerformanceStatistics::~PerformanceStatistics() { os_cpu_usage_info_destroy(cpu_); }

Outputs::Json PerformanceStatistics::Sample(const Outputs &outputs, config_t *basic)
{
  if (!basic)
    throw Outputs::Failure("settings_not_initialized", "Performance configuration is unavailable");
  const auto counters = outputs.GetPerformanceCounters();
  const auto now = os_gettime_ns();
  std::array<double, 3> bandwidth{}, data{};
  for (size_t index = 0; index < counters.size(); ++index)
  {
    const auto &counter = counters[index];
    auto &previous = previous_[index];
    if (!counter.active)
    {
      previous = {};
      continue;
    }
    // A newly created output can reuse an address and reset its byte counter.
    if (previous.generation != counter.generation)
      previous = {counter.generation, 0, counter.startedAt};
    if (counter.bytes < previous.bytes)
      previous.bytes = 0;
    if (now > previous.time)
      bandwidth[index] = static_cast<double>(counter.bytes - previous.bytes) * 8.0 / (static_cast<double>(now - previous.time) / 1000000000.0) / 1000.0;
    data[index] = static_cast<double>(counter.bytes) / MiB;
    previous = {counter.generation, counter.bytes, now};
  }
  const auto &main = counters[0];
  // Windows libobs divides FILETIME deltas without checking a zero interval.
  // Back-to-back requests can therefore produce NaN; retain the last valid sample.
  const double measuredCpu = os_cpu_usage_info_query(cpu_);
  if (std::isfinite(measuredCpu) && measuredCpu >= 0.0)
    lastCpu_ = std::trunc(measuredCpu * 10.0) / 10.0;
  return {{"CPU", lastCpu_},
          {"numberDroppedFrames", main.droppedFrames},
          {"percentageDroppedFrames", main.totalFrames ? static_cast<double>(main.droppedFrames) / main.totalFrames * 100.0 : 0.0},
          {"streamingBandwidth", bandwidth[0]},
          {"streamingDataOutput", data[0]},
          {"recordingBandwidth", bandwidth[2]},
          {"recordingDataOutput", data[2]},
          {"frameRate", obs_get_active_fps()},
          {"averageTimeToRenderFrame", static_cast<double>(obs_get_average_frame_time_ns()) / 1000000.0},
          {"memoryUsage", static_cast<double>(os_get_proc_resident_size()) / MiB},
          {"diskSpaceAvailable", DiskSpace(basic)},
          {"streamingBandwidthSecond", bandwidth[1]},
          {"streamingDataOutputSecond", data[1]}};
}

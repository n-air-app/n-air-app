#pragma once

#include "outputs.hpp"
#include <util/platform.h>

// Request-thread lifetime, created after obs_startup and destroyed before obs_shutdown.
class PerformanceStatistics
{
public:
  PerformanceStatistics();
  ~PerformanceStatistics();
  PerformanceStatistics(const PerformanceStatistics &) = delete;
  PerformanceStatistics &operator=(const PerformanceStatistics &) = delete;
  Outputs::Json Sample(const Outputs &outputs, config_t *basic);

private:
  struct SampleState
  {
    uint64_t generation = 0;
    uint64_t bytes = 0;
    uint64_t time = 0;
  };
  os_cpu_usage_info_t *cpu_ = nullptr;
  double lastCpu_ = 0.0;
  std::array<SampleState, 3> previous_{};
};

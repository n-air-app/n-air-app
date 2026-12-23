#pragma once

#include <nlohmann/json.hpp>
#include <atomic>
#include <cstdint>
#include <functional>

namespace bridge_protocol {
bool WriteFrame(uint32_t sequence, const nlohmann::json &value, const std::atomic<bool> *cancelled = nullptr);
int Run(const std::function<nlohmann::json(const nlohmann::json &)> &request,
        const std::function<void()> &pump = {});
}

#pragma once

#include "settings.hpp"
#include <windows.h>
#include <memory>

// Internal startup/save helpers, not part of the bridge protocol.
namespace bridge_startup
{
    inline void InitializeGlobalDefaults(config_t *global)
    {
        if (!global)
            throw bridge_settings::Failure("config_unavailable", "Global settings config is required");
        config_set_default_string(global, "General", "ProcessPriority", "Normal");
        config_set_default_bool(global, "General", "BrowserHWAccel", true);
    }

    inline DWORD ProcessPriorityClass(const std::string &priority)
    {
        if (priority == "High")
            return HIGH_PRIORITY_CLASS;
        if (priority == "AboveNormal")
            return ABOVE_NORMAL_PRIORITY_CLASS;
        if (priority == "Normal")
            return NORMAL_PRIORITY_CLASS;
        if (priority == "BelowNormal")
            return BELOW_NORMAL_PRIORITY_CLASS;
        if (priority == "Idle")
            return IDLE_PRIORITY_CLASS;
        throw bridge_settings::Failure("invalid_argument", "Unknown process priority");
    }

    inline void ApplyProcessPriority(DWORD priorityClass)
    {
        if (!SetPriorityClass(GetCurrentProcess(), priorityClass))
            throw bridge_settings::Failure("settings_apply_failed", "Cannot set process priority");
    }

    // Requires obs_startup, and must precede obs_init_module: obs-browser reads this
    // process-wide flag during module initialization. Saving only takes effect on restart.
    inline void ApplyBrowserHardwareAcceleration(config_t *global)
    {
        std::unique_ptr<obs_data_t, decltype(&obs_data_release)> settings(obs_data_create(), obs_data_release);
        if (!settings)
            throw bridge_settings::Failure("settings_apply_failed", "Cannot create browser startup settings");
        obs_data_set_bool(settings.get(), "BrowserHWAccel", config_get_bool(global, "General", "BrowserHWAccel"));
        obs_apply_private_data(settings.get());
    }
}
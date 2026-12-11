#include "startup-settings.hpp"
#include <filesystem>
#include <fstream>
#include <iostream>

namespace
{
    void Check(bool condition, const char *message)
    {
        if (!condition)
            throw std::runtime_error(message);
    }
    struct IsolatedProfile
    {
        std::filesystem::path directory = std::filesystem::temp_directory_path() /
                                          ("nair-startup-settings-" + std::to_string(GetCurrentProcessId()) + "-" + std::to_string(GetTickCount64()));
        IsolatedProfile() { Check(std::filesystem::create_directory(directory), "Cannot create isolated profile"); }
        ~IsolatedProfile()
        {
            std::error_code error;
            std::filesystem::remove_all(directory, error);
        }
    };
    struct PriorityGuard
    {
        DWORD original = GetPriorityClass(GetCurrentProcess());
        ~PriorityGuard() { SetPriorityClass(GetCurrentProcess(), original); }
    };
    struct ObsGuard
    {
        ~ObsGuard() { obs_shutdown(); }
    };
}

// Standalone libobs test: no modules, video/audio reset, sources or public debug API.
int main()
{
    try
    {
        IsolatedProfile profile;
        PriorityGuard priority;
        Check(priority.original != 0, "Cannot read process priority");
        const auto directory = profile.directory.generic_u8string();
        Check(obs_startup("en-US", directory.c_str(), nullptr), "Cannot initialize libobs");
        ObsGuard obs;
        const auto file = (profile.directory / "global.ini").generic_u8string();
        const auto open = [&file]()
        {
            config_t *config = nullptr;
            Check(config_open(&config, file.c_str(), CONFIG_OPEN_ALWAYS) == CONFIG_SUCCESS, "Cannot open isolated global.ini");
            return std::unique_ptr<config_t, decltype(&config_close)>(config, config_close);
        };
        {
            auto global = open();
            bridge_startup::InitializeGlobalDefaults(global.get());
            Check(config_get_bool(global.get(), "General", "BrowserHWAccel"), "Browser acceleration must default true");
            Check(std::string(config_get_string(global.get(), "General", "ProcessPriority")) == "Normal", "Priority must default Normal");
            // OBS 30 config_set_default_* also seeds a missing user value.
            Check(config_has_default_value(global.get(), "General", "BrowserHWAccel"), "Missing browser default");
            Check(config_has_default_value(global.get(), "General", "ProcessPriority"), "Missing priority default");
            bridge_startup::ApplyBrowserHardwareAcceleration(global.get());
            std::unique_ptr<obs_data_t, decltype(&obs_data_release)> data(obs_get_private_data(), obs_data_release);
            Check(obs_data_has_user_value(data.get(), "BrowserHWAccel"), "Missing browser private data");
            Check(obs_data_get_bool(data.get(), "BrowserHWAccel"), "Browser private data must default true");
            obs_data_set_string(data.get(), "startup-test-sentinel", "retained");
        }
        for (bool enabled : {false, true})
        {
            {
                std::ofstream output(profile.directory / "global.ini");
                output << "[General]\nBrowserHWAccel=" << (enabled ? "true" : "false") << "\nProcessPriority=BelowNormal\n";
                Check(bool(output), "Cannot seed isolated settings");
            }
            auto global = open();
            bridge_startup::InitializeGlobalDefaults(global.get());
            Check(config_get_bool(global.get(), "General", "BrowserHWAccel") == enabled, "Explicit browser value overwritten");
            Check(std::string(config_get_string(global.get(), "General", "ProcessPriority")) == "BelowNormal", "Saved priority overwritten");
            bridge_startup::ApplyBrowserHardwareAcceleration(global.get());
            std::unique_ptr<obs_data_t, decltype(&obs_data_release)> data(obs_get_private_data(), obs_data_release);
            Check(obs_data_has_user_value(data.get(), "BrowserHWAccel"), "Explicit browser private value missing");
            Check(obs_data_get_bool(data.get(), "BrowserHWAccel") == enabled, "Explicit browser private value not applied");
            Check(std::string(obs_data_get_string(data.get(), "startup-test-sentinel")) == "retained", "Unrelated private data overwritten");
            bridge_startup::ApplyProcessPriority(bridge_startup::ProcessPriorityClass(config_get_string(global.get(), "General", "ProcessPriority")));
            Check(GetPriorityClass(GetCurrentProcess()) == BELOW_NORMAL_PRIORITY_CLASS, "Saved priority not applied");
        }
        const std::pair<const char *, DWORD> allowed[] = {{"High", HIGH_PRIORITY_CLASS}, {"AboveNormal", ABOVE_NORMAL_PRIORITY_CLASS}, {"Normal", NORMAL_PRIORITY_CLASS}, {"BelowNormal", BELOW_NORMAL_PRIORITY_CLASS}, {"Idle", IDLE_PRIORITY_CLASS}};
        for (const auto &value : allowed)
            Check(bridge_startup::ProcessPriorityClass(value.first) == value.second, "Incorrect allowed priority mapping");
        for (const auto *invalid : {"Realtime", "normal", "", "Above Normal"})
        {
            bool rejected = false;
            try
            {
                bridge_startup::ProcessPriorityClass(invalid);
            }
            catch (const bridge_settings::Failure &failure)
            {
                rejected = failure.code == "invalid_argument";
            }
            Check(rejected, "Unknown priority accepted");
        }
        bridge_startup::ApplyProcessPriority(bridge_startup::ProcessPriorityClass("Normal"));
        Check(GetPriorityClass(GetCurrentProcess()) == NORMAL_PRIORITY_CLASS, "Normal priority not applied");
        return 0;
    }
    catch (const std::exception &error)
    {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
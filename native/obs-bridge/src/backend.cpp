#include "obs-adapter.hpp"
#if NAIR_OBS_UPSTREAM
#include "private-fonts.hpp"
#endif
#include "replay-output.hpp"
#include "runtime-layout.hpp"
#include "qt-host.hpp"
#if NAIR_OBS_QT_HOST
#include "obs-ui-tasks.hpp"
#endif
#include <windows.h>
#include <obs.h>
#include "audio-meters.hpp"
#include "audio-faders.hpp"
#include "backend-error.hpp"
#include "backend-protocol.hpp"
#include "source-properties.hpp"
#include "video-settings.hpp"
#include "settings.hpp"
#include "source-cache.hpp"
#include "displays.hpp"
#include "outputs.hpp"
#include "substream.hpp"
#include "loudness.hpp"
#include "performance.hpp"
#include "source-events.hpp"
#include "event-queue.hpp"
#include "backend-event-failure.hpp"
#include "crash-handler.hpp"
#include <util/base.h>
#include <util/config-file.h>
#include <nlohmann/json.hpp>
#include <cstdint>
#include <condition_variable>
#include <mutex>
#include <cstdio>
#include <filesystem>
#include <map>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>
#include <set>

namespace
{
  using Json = nlohmann::json;
  using bridge_backend::Error;
  using bridge_backend::String;
  using bridge_backend::Text;
  // libobs parses paths and shader includes using '/' even on Windows.
  std::string Utf8(const std::filesystem::path &path) { return path.generic_u8string(); }
  class Backend
  {
    bridge_qt::Host qtHost;
#if NAIR_OBS_QT_HOST
    std::optional<bridge_qt::ObsUiTasks> obsUiTasks;
#endif
    bool initialized = false;
    bool stopped = false;
    std::string moduleDirectory;
    uint64_t nextId = 0;
    std::string session;
    uint64_t lastSequence = 0;
    struct SourceEntry
    {
      obs_weak_source_t *weak;
      obs_source_t *owned;
    };
    using SourceRef = std::unique_ptr<obs_source_t, decltype(&obs_source_release)>;
    std::map<std::string, SourceEntry> sources;
    std::map<obs_weak_source_t *, std::string> ids;
    std::map<std::string, obs_sceneitem_t *> items;
    std::map<obs_sceneitem_t *, std::string> itemIds;
    uint64_t nextItemId = 0;
    uint64_t nextVideoId = 0;
    std::map<std::string, bridge_obs::VideoInfo *> videos;
    bridge_audio::Faders faders;
    std::unique_ptr<AudioMeters> meters;
    std::unique_ptr<Displays> displays;
    std::unique_ptr<EventQueue> events;
    std::unique_ptr<Outputs> outputs;
    std::unique_ptr<Substream> substream;
    bridge_backend::Loudness loudness;
    std::unique_ptr<PerformanceStatistics> performance;
    std::unique_ptr<SourceEvents> sourceEvents;
    std::unique_ptr<bridge_source_cache::SourceCache> sourceCache;

    std::unique_ptr<config_t, decltype(&config_close)> basicConfig{nullptr, config_close};
    std::unique_ptr<config_t, decltype(&config_close)> globalConfig{nullptr, config_close};
    std::string configDirectory;
#if NAIR_OBS_UPSTREAM
    bridge_obs::PrivateFonts privateFonts;
    std::map<obs_weak_source_t *, std::string> sourceFonts;
    struct RuntimeDllDirectory
    {
      DLL_DIRECTORY_COOKIE cookie = nullptr;
      ~RuntimeDllDirectory()
      {
        if (cookie)
          RemoveDllDirectory(cookie);
      }
    } runtimeDllDirectory;
#endif

    void InitializeContextDefaults(config_t *basic, config_t *global)
    {
      bridge_settings::InitializeDefaults(basic);
      bridge_obs::VideoInfo defaults{};
      bridge_video::DefaultVideoResolution(&defaults);
      config_set_default_uint(basic, "Video", "BaseCX", defaults.base_width);
      config_set_default_uint(basic, "Video", "BaseCY", defaults.base_height);
      config_set_default_uint(basic, "Video", "OutputCX", defaults.output_width);
      config_set_default_uint(basic, "Video", "OutputCY", defaults.output_height);
      config_set_default_uint(basic, "Video", "FPSType", 0);
      config_set_default_uint(basic, "Video", "FPSInt", 30);
      config_set_default_uint(basic, "Video", "FPSNum", 30);
      config_set_default_uint(basic, "Video", "FPSDen", 1);
      config_set_default_string(basic, "Video", "FPSCommon", "30");
      config_set_default_uint(basic, "Video", "SdrWhiteLevel", 300);
      config_set_default_uint(basic, "Video", "HdrNominalPeakLevel", 1000);
      config_set_default_uint(basic, "Audio", "SampleRate", 44100);
      config_set_default_string(basic, "Audio", "ChannelSetup", "Stereo");
      config_set_default_bool(global, "BasicWindow", "SnappingEnabled", true);
      config_set_default_uint(global, "BasicWindow", "SnapDistance", 10);
      config_set_default_bool(global, "BasicWindow", "ScreenSnapping", true);
      config_set_default_bool(global, "BasicWindow", "SourceSnapping", true);
      config_set_default_bool(global, "BasicWindow", "CenterSnapping", false);
      config_set_default_bool(global, "General", "fileCaching", true);
      for (const auto *section : {"Video", "AdvVideo"})
      {
        config_set_default_string(basic, section, "ColorFormat", "NV12");
        config_set_default_string(basic, section, "ColorSpace", "709");
        config_set_default_string(basic, section, "ColorRange", "Partial");
        config_set_default_string(basic, section, "ScaleType", "bicubic");
      }
    }

    void ReloadContextConfigs()
    {
      std::unique_ptr<config_t, decltype(&config_close)> basic{nullptr, config_close};
      std::unique_ptr<config_t, decltype(&config_close)> global{nullptr, config_close};
      config_t *opened = nullptr;
      const auto directory = std::filesystem::u8path(configDirectory);
      if (config_open(&opened, Utf8(directory / "basic.ini").c_str(), CONFIG_OPEN_EXISTING) != CONFIG_SUCCESS)
        throw Error("config_failed", "Cannot reload basic.ini");
      basic.reset(opened);
      opened = nullptr;
      if (config_open(&opened, Utf8(directory / "global.ini").c_str(), CONFIG_OPEN_ALWAYS) != CONFIG_SUCCESS)
        throw Error("config_failed", "Cannot reload global.ini");
      global.reset(opened);
      InitializeContextDefaults(basic.get(), global.get());
      basicConfig.swap(basic);
      globalConfig.swap(global);
      outputs->SetConfigs(basicConfig.get(), globalConfig.get());
    }

    obs_audio_info2 ConfigAudio()
    {
      obs_audio_info2 audio{};
      audio.samples_per_sec = static_cast<uint32_t>(config_get_uint(basicConfig.get(), "Audio", "SampleRate"));
      const std::string channels = config_get_string(basicConfig.get(), "Audio", "ChannelSetup");
      audio.speakers = channels == "Mono" ? SPEAKERS_MONO : channels == "2.1" ? SPEAKERS_2POINT1
                                                        : channels == "4.0"   ? SPEAKERS_4POINT0
                                                        : channels == "4.1"   ? SPEAKERS_4POINT1
                                                        : channels == "5.1"   ? SPEAKERS_5POINT1
                                                        : channels == "7.1"   ? SPEAKERS_7POINT1
                                                                              : SPEAKERS_STEREO;
      if (config_get_bool(globalConfig.get(), "Audio", "LowLatencyAudioBuffering"))
      {
        audio.max_buffering_ms = 20;
        audio.fixed_buffering = true;
      }
      return audio;
    }

    void ResetConfiguredVideo()
    {
      bridge_obs::VideoInfo info{};
      info.graphics_module = "libobs-d3d11.dll";
      info.gpu_conversion = true;
      int result = OBS_VIDEO_INVALID_PARAM;
      try
      {
        info = bridge_video::UpdatedVideo(info, bridge_video::LegacyVideo(basicConfig.get()));
        result = bridge_obs::ResetVideo(&info);
      }
      catch (const Error &error)
      {
        if (error.code != "invalid_argument")
          throw;
      }
      if (result == OBS_VIDEO_FAIL || result == OBS_VIDEO_INVALID_PARAM)
      {
        bridge_video::DefaultVideoResolution(&info);
        info.fps_num = 30;
        info.fps_den = 1;
        info.fps_type = 0;
        info.output_format = VIDEO_FORMAT_NV12;
        info.colorspace = VIDEO_CS_709;
        info.range = VIDEO_RANGE_PARTIAL;
        info.scale_type = OBS_SCALE_BICUBIC;
        result = bridge_obs::ResetVideo(&info);
        if (result == OBS_VIDEO_SUCCESS)
          bridge_video::SetLegacyVideo(basicConfig.get(), bridge_video::VideoInfo(info));
      }
      if (result != OBS_VIDEO_SUCCESS)
        throw Error("video_init_failed", "Cannot initialize video context");
      obs_set_video_levels(static_cast<float>(config_get_uint(basicConfig.get(), "Video", "SdrWhiteLevel")),
                           static_cast<float>(config_get_uint(basicConfig.get(), "Video", "HdrNominalPeakLevel")));
    }

    static bool AllOutputsInactive()
    {
      bool inactive = true;
      obs_enum_outputs([](void *data, obs_output_t *output) -> bool
                       {
      if (obs_output_active(output)) *static_cast<bool*>(data) = false;
      return *static_cast<bool*>(data); }, &inactive);
      return inactive;
    }

    void ApplyAdvancedVideo()
    {
      if (outputs->IsActive() || substream->IsActive() || !AllOutputsInactive())
        throw Error("output_active", "Cannot apply advanced video settings while an output is active");
      bridge_obs::VideoInfo first{};
      if (!bridge_obs::GetVideoInfo(&first))
        throw Error("not_initialized", "Video is not initialized");
      substream->Shutdown();
      outputs->InvalidatePreparedOutputs();
      for (const auto &entry : videos)
      {
        entry.second->output_format = static_cast<video_format>(bridge_video::ConfigFormat(basicConfig.get(), "AdvVideo"));
        entry.second->colorspace = static_cast<video_colorspace>(bridge_video::ConfigColorspace(basicConfig.get(), "AdvVideo"));
        entry.second->range = static_cast<video_range_type>(bridge_video::ConfigRange(basicConfig.get(), "AdvVideo"));
      }
      first.output_format = static_cast<video_format>(bridge_video::ConfigFormat(basicConfig.get(), "AdvVideo"));
      first.colorspace = static_cast<video_colorspace>(bridge_video::ConfigColorspace(basicConfig.get(), "AdvVideo"));
      first.range = static_cast<video_range_type>(bridge_video::ConfigRange(basicConfig.get(), "AdvVideo"));
      if (bridge_obs::ResetVideo(&first) != OBS_VIDEO_SUCCESS)
        throw Error("settings_apply_failed", "Cannot reset advanced video settings");
      obs_set_video_levels(static_cast<float>(config_get_uint(basicConfig.get(), "Video", "SdrWhiteLevel")),
                           static_cast<float>(config_get_uint(basicConfig.get(), "Video", "HdrNominalPeakLevel")));
      obs_set_audio_monitoring_device(config_get_string(basicConfig.get(), "Audio", "MonitoringDeviceName"),
                                      config_get_string(basicConfig.get(), "Audio", "MonitoringDeviceId"));
    }
    Json VideoOperation(const std::string &operation, const Json &args)
    {
      if (operation == "video.create")
      {
        auto *canvas = bridge_obs::CreateVideo();
        if (!canvas)
          throw Error("video_create_failed", "Cannot create video canvas");
#if !NAIR_OBS_UPSTREAM
        bridge_video::DefaultVideoResolution(canvas);
#endif
        const auto id = std::to_string(++nextVideoId);
        videos.emplace(id, canvas);
        return {{"kind", "video"}, {"id", id}};
      }
      if ((operation == "video.get" || operation == "video.set") && Text(args.at(1)) == "legacySettings")
      {
        if (operation == "video.get")
          return bridge_video::LegacyVideo(basicConfig.get());
        bridge_video::SetLegacyVideo(basicConfig.get(), args.at(2));
        return nullptr;
      }
      const auto found = videos.find(Text(args.at(0)));
      if (found == videos.end())
      {
        if (operation == "video.destroy" || operation == "video.set")
          return nullptr;
        throw Error("invalid_reference", "Video canvas no longer exists");
      }
      auto *canvas = found->second;
      if (operation == "video.destroy")
      {
        if (substream->IsActive())
          throw Error("output_active", "Cannot remove video during substream output");
        substream->Shutdown();
        outputs->ForgetVideo(canvas);
        std::vector<obs_sceneitem_t *> linkedItems;
        for (const auto &entry : items)
        {
          if (bridge_obs::ItemCanvas(entry.second) == canvas)
          {
            linkedItems.push_back(entry.second);
            bridge_obs::SetItemCanvas(entry.second, nullptr);
          }
        }
        displays->DetachCanvas(canvas);
        if (bridge_obs::RemoveVideo(canvas) == OBS_VIDEO_SUCCESS)
          videos.erase(found);
        else
        {
          displays->RestoreCanvas(canvas);
          for (auto item : linkedItems)
            bridge_obs::SetItemCanvas(item, canvas);
        }
        return nullptr;
      }
      const auto property = Text(args.at(1));
      if (operation == "video.get")
      {
        if (property == "video")
          return bridge_video::VideoInfo(*canvas);
        if (property == "skippedFrames" || property == "encodedFrames")
        {
          auto *mix = bridge_obs::VideoMix(canvas, bridge_obs::GetRenderingMode());
          auto *video = mix ? bridge_obs::MixVideo(mix) : nullptr;
          if (!video)
            throw Error("not_initialized", "Video output is not initialized");
          return property == "skippedFrames" ? video_output_get_skipped_frames(video) : video_output_get_total_frames(video);
        }
      }
      else if (operation == "video.set" && property == "video")
      {
        if (substream->IsActive())
          throw Error("output_active", "Cannot reset video during substream output");
        substream->Shutdown();
        outputs->ForgetVideo(canvas);
        auto settings = args.at(2);
        if (settings.at("fpsNum").get<uint32_t>() == 0)
          settings["fpsNum"] = 1;
        if (settings.at("fpsDen").get<uint32_t>() == 0)
          settings["fpsDen"] = 1;
        settings["outputWidth"] = settings.at("outputWidth").get<uint32_t>() & ~3U;
        settings["outputHeight"] = settings.at("outputHeight").get<uint32_t>() & ~1U;
        settings["outputFormat"] = bridge_video::ConfigFormat(basicConfig.get(), "AdvVideo");
        settings["colorspace"] = bridge_video::ConfigColorspace(basicConfig.get(), "AdvVideo");
        settings["range"] = bridge_video::ConfigRange(basicConfig.get(), "AdvVideo");
        try
        {
          auto updated = bridge_video::UpdatedVideo(*canvas, settings);
          updated.graphics_module = "libobs-d3d11.dll";
          updated.adapter = 0;
          updated.gpu_conversion = true;
          if (bridge_obs::SetVideo(canvas, &updated) == OBS_VIDEO_SUCCESS)
            obs_set_video_levels(static_cast<float>(config_get_uint(basicConfig.get(), "Video", "SdrWhiteLevel")),
                                 static_cast<float>(config_get_uint(basicConfig.get(), "Video", "HdrNominalPeakLevel")));
        }
        catch (const Error &error)
        {
          if (error.code != "invalid_argument")
            throw;
        }
        return nullptr;
      }
      throw Error("unsupported_property", "Video property is not implemented");
    }

    Json ItemDescriptor(obs_sceneitem_t *item)
    {
      if (!item)
        throw Error("item_create_failed", "Cannot create scene item");
      auto found = itemIds.find(item);
      if (found == itemIds.end())
      {
        auto id = std::to_string(++nextItemId);
        obs_sceneitem_addref(item);
        items.emplace(id, item);
        found = itemIds.emplace(item, id).first;
      }
      return {{"id", found->second}, {"kind", "sceneItem"}};
    }
    obs_sceneitem_t *Item(const Json &id)
    {
      const auto found = items.find(Text(id));
      if (found == items.end())
        throw Error("invalid_reference", "Scene item reference is not valid");
      return found->second;
    }
    obs_scene_t *Scene(obs_source_t *source)
    {
      auto scene = obs_scene_from_source(source);
      if (!scene)
        throw Error("invalid_reference", "Source is not a scene");
      return scene;
    }
    Json SceneOperation(const std::string &operation, const Json &args)
    {
      if (operation == "scene.create")
      {
        auto scene = obs_scene_create(Text(args.at(0)).c_str());
        if (!scene)
          throw Error("scene_create_failed", "Cannot create scene");
        return Register(obs_scene_get_source(scene));
      }
      if (operation == "scene.fromName")
      {
        SourceRef source(obs_get_source_by_name(Text(args.at(0)).c_str()), obs_source_release);
        return source && obs_scene_from_source(source.get()) ? Describe(source.get()) : Json(nullptr);
      }
      if (operation == "scene.list")
      {
        Json result = Json::array();
        for (const auto &entry : sources)
        {
          SourceRef source(obs_weak_source_get_source(entry.second.weak), obs_source_release);
          if (source && obs_scene_from_source(source.get()))
            result.push_back(Describe(source.get()));
        }
        return result;
      }
      auto source = Source(args.at(0));
      auto scene = Scene(source.get());
      if (operation == "scene.duplicate")
      {
        if (args.size() != 3 || !args.at(1).is_string() || Text(args.at(1)).empty() ||
            !args.at(2).is_number_integer() || args.at(2) < 0 || args.at(2) > 3)
          throw Error("invalid_argument", "Expected a scene name and valid duplication mode");
        SourceRef duplicate(nullptr, obs_source_release);
        auto *copy = obs_scene_duplicate(scene, Text(args.at(1)).c_str(),
                                         static_cast<obs_scene_duplicate_type>(args.at(2).get<int>()));
        if (!copy)
          throw Error("scene_create_failed", "Cannot duplicate scene");
        duplicate.reset(obs_scene_get_source(copy));
        auto result = Register(duplicate.get());
        duplicate.release();
        return result;
      }
      if (operation == "scene.add")
      {
        auto input = Source(args.at(1));
        auto *canvas = args.size() > 3 ? Canvas(args.at(3)) : nullptr;
        vec2 scale{}, position{};
        obs_sceneitem_crop crop{};
        float rotation = 0;
        bool visible = true, streamVisible = true, recordingVisible = true;
        uint32_t scaleFilter = 0, blendingMode = 0, blendingMethod = 0;
        if (args.size() > 2)
        {
          const auto &transform = args.at(2);
          vec2_set(&scale, transform.at("scaleX").get<float>(), transform.at("scaleY").get<float>());
          vec2_set(&position, transform.at("x").get<float>(), transform.at("y").get<float>());
          rotation = transform.at("rotation").get<float>();
          visible = transform.at("visible").get<bool>();
          streamVisible = transform.at("streamVisible").get<bool>();
          recordingVisible = transform.at("recordingVisible").get<bool>();
          const auto &value = transform.at("crop");
          crop = {value.at("left").get<int>(), value.at("top").get<int>(),
                  value.at("right").get<int>(), value.at("bottom").get<int>()};
          scaleFilter = transform.at("scaleFilter").get<uint32_t>();
          blendingMode = transform.at("blendingMode").get<uint32_t>();
          blendingMethod = transform.at("blendingMethod").get<uint32_t>();
        }
        bridge_obs::ValidateVisibility(streamVisible, recordingVisible);
        bridge_obs::ValidateSceneCanvas(scene, canvas);
        auto *item = obs_scene_add(scene, input.get());
        if (!item)
          return nullptr;
        if (args.size() > 2)
        {
          obs_sceneitem_set_scale(item, &scale);
          obs_sceneitem_set_pos(item, &position);
          obs_sceneitem_set_rot(item, rotation);
          obs_sceneitem_set_crop(item, &crop);
          obs_sceneitem_set_visible(item, visible);
          bridge_obs::SetStreamVisible(item, streamVisible);
          bridge_obs::SetRecordingVisible(item, recordingVisible);
          obs_sceneitem_set_scale_filter(item, static_cast<obs_scale_type>(scaleFilter));
          obs_sceneitem_set_blending_mode(item, static_cast<obs_blending_type>(blendingMode));
          obs_sceneitem_set_blending_method(item, static_cast<obs_blending_method>(blendingMethod));
        }
        if (canvas)
          bridge_obs::SetItemCanvas(item, canvas);
        return ItemDescriptor(item);
      }
      if (operation == "scene.release")
      {
        for (auto handle = items.begin(); handle != items.end();)
        {
          // Drop only bridge item handles. Transitions/displays may still own the
          // scene: removing its items here would erase the outgoing frame.
          auto *item = handle->second;
          if (obs_sceneitem_get_scene(item) == scene)
          {
            itemIds.erase(item);
            handle = items.erase(handle);
            obs_sceneitem_release(item);
          }
          else
            ++handle;
        }
        auto &entry = sources.at(Text(args.at(0)));
        obs_source_release(entry.owned);
        entry.owned = nullptr;
        return nullptr;
      }
      if (operation == "scene.moveItem")
      {
        std::vector<obs_sceneitem_t *> children;
        obs_scene_enum_items(scene, [](obs_scene_t *, obs_sceneitem_t *item, void *data)
                             {
        static_cast<std::vector<obs_sceneitem_t*>*>(data)->push_back(item);
        return true; }, &children);
        const auto oldIndex = args.at(1).get<size_t>();
        const auto newIndex = args.at(2).get<int>();
        if (oldIndex >= children.size() || newIndex < 0 || static_cast<size_t>(newIndex) >= children.size())
          throw Error("invalid_argument", "Scene item index is out of range");
        const auto count = static_cast<int>(children.size());
        obs_sceneitem_set_order_position(children[children.size() - 1 - oldIndex], count - 1 - newIndex);
        return nullptr;
      }
      if (operation == "scene.orderItems")
      {
        auto order = args.at(1).get<std::vector<int64_t>>();
        std::set<int64_t> current;
        obs_scene_enum_items(scene, [](obs_scene_t *, obs_sceneitem_t *item, void *data)
                             {
        static_cast<std::set<int64_t>*>(data)->insert(obs_sceneitem_get_id(item));
        return true; }, &current);
        if (order.size() != current.size() || std::set<int64_t>(order.begin(), order.end()) != current)
          throw Error("invalid_argument", "Order must contain every scene item ID exactly once");
        bridge_obs::OrderItems(scene, order.data(), static_cast<int>(order.size()));
        return nullptr;
      }
      if (operation == "scene.findItem")
      {
        const auto &key = args.at(1);
        obs_sceneitem_t *item = nullptr;
        if (key.is_string())
          item = obs_scene_find_source(scene, Text(key).c_str());
        else if (key.is_number_integer())
          item = obs_scene_find_sceneitem_by_id(scene, key.get<int64_t>());
        else
          throw Error("invalid_argument", "Expected a source name or scene item ID");
        if (!item)
          throw Error("not_found", "Source not found in scene");
        return ItemDescriptor(item);
      }
      if (operation == "scene.items")
      {
        std::vector<obs_sceneitem_t *> children;
        obs_scene_enum_items(scene, [](obs_scene_t *, obs_sceneitem_t *item, void *data)
                             {
        static_cast<std::vector<obs_sceneitem_t*>*>(data)->push_back(item);
        return true; }, &children);
        Json result = Json::array();
        for (auto item : children)
          result.push_back(ItemDescriptor(item));
        return result;
      }
      throw Error("unsupported_operation", "Scene operation is not implemented");
    }
    void SetTransform(obs_sceneitem_t *item, const Json &value)
    {
      obs_transform_info info{};
      bridge_obs::GetItemInfo(item, &info);
      vec2_set(&info.pos, value.at("pos").at("x").get<float>(), value.at("pos").at("y").get<float>());
      info.rot = value.at("rot").get<float>();
      vec2_set(&info.scale, value.at("scale").at("x").get<float>(), value.at("scale").at("y").get<float>());
      info.alignment = value.at("alignment").get<uint32_t>();
      info.bounds_type = static_cast<obs_bounds_type>(value.at("boundsType").get<int>());
      info.bounds_alignment = value.at("boundsAlignment").get<uint32_t>();
      vec2_set(&info.bounds, value.at("bounds").at("x").get<float>(), value.at("bounds").at("y").get<float>());
      bridge_obs::SetItemInfo(item, &info);
    }
    bridge_obs::VideoInfo *Canvas(const Json &value)
    {
      if (value.is_null())
        throw Error("invalid_argument", "Video canvas must be a reference");
      const auto found = videos.find(Text(value));
      if (found == videos.end())
        throw Error("invalid_reference", "Video canvas no longer exists");
      return found->second;
    }
    Json CanvasDescriptor(bridge_obs::VideoInfo *canvas)
    {
      if (!canvas)
        throw Error("invalid_reference", "Scene item has no video canvas");
      for (const auto &entry : videos)
        if (entry.second == canvas)
          return {{"kind", "video"}, {"id", entry.first}};
      throw Error("invalid_reference", "Scene item canvas is not owned by this backend");
    }
    Json ItemOperation(const std::string &operation, const Json &args)
    {
      auto item = Item(args.at(0));
      if (operation == "item.remove")
      {
        obs_sceneitem_remove(item);
        itemIds.erase(item);
        items.erase(Text(args.at(0)));
        obs_sceneitem_release(item);
        return nullptr;
      }
      if (operation == "item.move")
      {
        const auto &movement = args.at(1);
        if (movement.is_number_integer())
          obs_sceneitem_set_order_position(item, movement.get<int>());
        else
        {
          const auto direction = Text(movement);
          if (direction == "up")
            obs_sceneitem_set_order(item, OBS_ORDER_MOVE_UP);
          else if (direction == "down")
            obs_sceneitem_set_order(item, OBS_ORDER_MOVE_DOWN);
          else if (direction == "top")
            obs_sceneitem_set_order(item, OBS_ORDER_MOVE_TOP);
          else if (direction == "bottom")
            obs_sceneitem_set_order(item, OBS_ORDER_MOVE_BOTTOM);
          else
            throw Error("invalid_argument", "Unknown scene item movement");
        }
        return nullptr;
      }
      const auto property = Text(args.at(1));
      if (operation == "item.get")
      {
        if (property == "id")
          return obs_sceneitem_get_id(item);
        if (property == "source")
          return Describe(obs_sceneitem_get_source(item));
        if (property == "scene")
        {
          auto scene = obs_sceneitem_get_scene(item);
          return scene ? Describe(obs_scene_get_source(scene)) : Json(nullptr);
        }
        if (property == "blendingMethod")
          return obs_sceneitem_get_blending_method(item);
        if (property == "blendingMode")
          return obs_sceneitem_get_blending_mode(item);
        if (property == "transformInfo")
        {
          obs_transform_info info{};
          bridge_obs::GetItemInfo(item, &info);
          return {{"pos", {{"x", info.pos.x}, {"y", info.pos.y}}}, {"rot", info.rot}, {"scale", {{"x", info.scale.x}, {"y", info.scale.y}}}, {"alignment", info.alignment}, {"boundsType", info.bounds_type}, {"boundsAlignment", info.bounds_alignment}, {"bounds", {{"x", info.bounds.x}, {"y", info.bounds.y}}}};
        }
        if (property == "video")
          return CanvasDescriptor(bridge_obs::ItemCanvas(item));
        if (property == "streamVisible")
          return bridge_obs::StreamVisible(item);
        if (property == "recordingVisible")
          return bridge_obs::RecordingVisible(item);
        if (property == "visible")
          return obs_sceneitem_visible(item);
        if (property == "selected")
          return obs_sceneitem_selected(item);
        if (property == "locked")
          return obs_sceneitem_locked(item);
        if (property == "rotation")
          return obs_sceneitem_get_rot(item);
        if (property == "alignment")
          return obs_sceneitem_get_alignment(item);
        if (property == "boundsType")
          return obs_sceneitem_get_bounds_type(item);
        if (property == "boundsAlignment")
          return obs_sceneitem_get_bounds_alignment(item);
        if (property == "scaleFilter")
          return obs_sceneitem_get_scale_filter(item);
        if (property == "crop")
        {
          obs_sceneitem_crop crop;
          obs_sceneitem_get_crop(item, &crop);
          return {{"left", crop.left}, {"top", crop.top}, {"right", crop.right}, {"bottom", crop.bottom}};
        }
        if (property == "bounds")
        {
          vec2 value;
          obs_sceneitem_get_bounds(item, &value);
          return {{"x", value.x}, {"y", value.y}};
        }
        if (property == "position" || property == "scale")
        {
          vec2 value;
          if (property == "position")
            obs_sceneitem_get_pos(item, &value);
          else
            obs_sceneitem_get_scale(item, &value);
          return {{"x", value.x}, {"y", value.y}};
        }
      }
      if (operation == "item.set")
      {
        const auto &value = args.at(2);
        if (property == "video")
          bridge_obs::SetItemCanvas(item, Canvas(value));
        else if (property == "streamVisible")
          bridge_obs::SetStreamVisible(item, value.get<bool>());
        else if (property == "recordingVisible")
          bridge_obs::SetRecordingVisible(item, value.get<bool>());
        else if (property == "visible")
          obs_sceneitem_set_visible(item, value.get<bool>());
        else if (property == "selected")
          obs_sceneitem_select(item, value.get<bool>());
        else if (property == "locked")
          obs_sceneitem_set_locked(item, value.get<bool>());
        else if (property == "rotation")
          obs_sceneitem_set_rot(item, value.get<float>());
        else if (property == "blendingMethod")
          obs_sceneitem_set_blending_method(item, static_cast<obs_blending_method>(value.get<int>()));
        else if (property == "blendingMode")
          obs_sceneitem_set_blending_mode(item, static_cast<obs_blending_type>(value.get<int>()));
        else if (property == "transformInfo")
          SetTransform(item, value);
        else if (property == "alignment")
          obs_sceneitem_set_alignment(item, value.get<uint32_t>());
        else if (property == "boundsType")
          obs_sceneitem_set_bounds_type(item, static_cast<obs_bounds_type>(value.get<int>()));
        else if (property == "boundsAlignment")
          obs_sceneitem_set_bounds_alignment(item, value.get<uint32_t>());
        else if (property == "scaleFilter")
          obs_sceneitem_set_scale_filter(item, static_cast<obs_scale_type>(value.get<int>()));
        else if (property == "crop")
        {
          obs_sceneitem_crop crop{value.at("left").get<int>(), value.at("top").get<int>(),
                                  value.at("right").get<int>(), value.at("bottom").get<int>()};
          obs_sceneitem_set_crop(item, &crop);
        }
        else if (property == "bounds")
        {
          vec2 vector;
          vec2_set(&vector, value.at("x").get<float>(), value.at("y").get<float>());
          obs_sceneitem_set_bounds(item, &vector);
        }
        else if (property == "position" || property == "scale")
        {
          vec2 vector;
          vec2_set(&vector, value.at("x").get<float>(), value.at("y").get<float>());
          if (property == "position")
            obs_sceneitem_set_pos(item, &vector);
          else
            obs_sceneitem_set_scale(item, &vector);
        }
        else
          throw Error("unsupported_property", "Scene item property is not implemented");
        return nullptr;
      }
      throw Error("unsupported_property", "Scene item property is not implemented");
    }

    SourceRef Source(const Json &id)
    {
      const auto entry = sources.find(Text(id));
      if (entry == sources.end())
        throw Error("invalid_reference", "Source reference is not valid");
      SourceRef result(obs_weak_source_get_source(entry->second.weak), obs_source_release);
      if (!result)
        throw Error("invalid_reference", "Source reference is not valid");
      return result;
    }
    Json Describe(obs_source_t *source)
    {
      if (!source)
        return nullptr;
      sourceEvents->Register(source);
      auto weak = obs_source_get_weak_source(source);
      const auto found = ids.find(weak);
      obs_weak_source_release(weak);
      if (found == ids.end())
        // libobs duplication creates child sources and filters internally.
        // Their parent owns them; the registry must not add a creation reference.
        return Register(source, false);
      const auto type = obs_source_get_type(source);
      return {{"id", found->second}, {"kind", type == OBS_SOURCE_TYPE_SCENE ? "scene" : type == OBS_SOURCE_TYPE_FILTER   ? "filter"
                                                                                    : type == OBS_SOURCE_TYPE_TRANSITION ? "transition"
                                                                                                                         : "input"}};
    }
    Json Register(obs_source_t *source, bool owned = true)
    {
      if (!source)
        throw Error("source_create_failed", "Cannot create source");
      const auto id = std::to_string(++nextId);
      auto weak = obs_source_get_weak_source(source);
      try
      {
        // Ownership transfers only after every registration step succeeds.
        sources.emplace(id, SourceEntry{weak, nullptr});
        ids.emplace(weak, id);
#if NAIR_OBS_UPSTREAM
        std::unique_ptr<obs_data_t, decltype(&obs_data_release)> settings(obs_source_get_settings(source), obs_data_release);
        const auto serialized = obs_data_get_json(settings.get());
        const auto json = serialized ? Json::parse(serialized) : Json::object();
        sourceFonts[weak] = privateFonts.Prepare(obs_source_get_id(source), json)
                                ? json.at("custom_font").get<std::string>()
                                : "";
#endif
        auto result = Describe(source);
        sourceCache->Register(source);
        sources.at(id).owned = owned ? source : nullptr;
        return result;
      }
      catch (...)
      {
#if NAIR_OBS_UPSTREAM
        sourceFonts.erase(weak);
#endif
        ids.erase(weak);
        sources.erase(id);
        obs_weak_source_release(weak);
        throw;
      }
    }
    struct Data
    {
      obs_data_t *value;
      explicit Data(const Json &json) : value(nullptr)
      {
        if (!json.is_object())
          throw Error("invalid_argument", "Settings must be an object");
        bridge_obs::ValidateSourceSettings(json);
        value = obs_data_create_from_json(json.dump().c_str());
        if (!value)
          throw Error("invalid_argument", "Invalid settings");
      }
      ~Data() { obs_data_release(value); }
    };
#if NAIR_OBS_UPSTREAM
    static void MigrateMonitorSettings(const char *type, obs_data_t *settings)
    {
      if (std::string(type) != "monitor_capture" ||
          obs_data_has_user_value(settings, "monitor_id") ||
          !obs_data_has_user_value(settings, "monitor"))
        return;
      // Match the old GDI enumeration, not the potentially filtered property list.
      struct Selection
      {
        int64_t desired;
        int64_t index = 0;
        char id[128] = {};
      } selection{obs_data_get_int(settings, "monitor")};
      if (selection.desired >= 0)
      {
        EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR monitor, HDC, LPRECT, LPARAM data) -> BOOL
                            {
        auto& selection = *reinterpret_cast<Selection*>(data);
        if (selection.index++ != selection.desired) return TRUE;
        MONITORINFOEXA info{};
        info.cbSize = sizeof(info);
        if (GetMonitorInfoA(monitor, reinterpret_cast<MONITORINFO*>(&info))) {
          DISPLAY_DEVICEA device{};
          device.cb = sizeof(device);
          const auto* id = EnumDisplayDevicesA(info.szDevice, 0, &device, EDD_GET_DEVICE_INTERFACE_NAME)
            ? device.DeviceID : info.szDevice;
          strcpy_s(selection.id, id);
        }
        return FALSE; }, reinterpret_cast<LPARAM>(&selection));
      }
      // Fail closed for unavailable/invalid old indices; do not capture another screen.
      obs_data_set_string(settings, "monitor_id", selection.id[0] ? selection.id : "DUMMY");
    }
#endif
    void UpdateSource(obs_source_t *source, obs_data_t *settings)
    {
#if NAIR_OBS_UPSTREAM
      // Partial updates without a modern ID can still explicitly select a legacy index.
      MigrateMonitorSettings(obs_source_get_id(source), settings);
      std::unique_ptr<obs_data_t, decltype(&obs_data_release)> current(obs_source_get_settings(source), obs_data_release);
      const char *currentJson = obs_data_get_json(current.get());
      std::unique_ptr<obs_data_t, decltype(&obs_data_release)> merged(
          obs_data_create_from_json(currentJson ? currentJson : "{}"), obs_data_release);
      obs_data_apply(merged.get(), settings);
      const auto serialized = obs_data_get_json(merged.get());
      const auto json = serialized ? Json::parse(serialized) : Json::object();
      const bool available = privateFonts.Prepare(obs_source_get_id(source), json);
      const std::string file = available ? json.at("custom_font").get<std::string>() : "";
      auto *weak = obs_source_get_weak_source(source);
      const bool changed = sourceFonts[weak] != file;
      obs_weak_source_release(weak);
      if (changed && (obs_source_get_id(source) == std::string("text_gdiplus") ||
                      obs_source_get_id(source) == std::string("text_gdiplus_v2") ||
                      obs_source_get_id(source) == std::string("text_gdiplus_v3")))
      {
        obs_video_info video{};
        if (obs_get_video_info(&video))
        {
          // Stock text only recreates its GDI font when font attributes change.
          // Wait for the temporary update's video tick before restoring the requested size.
          std::unique_ptr<obs_data_t, decltype(&obs_data_release)> temporary(
              obs_data_create_from_json(json.dump().c_str()), obs_data_release);
          std::unique_ptr<obs_data_t, decltype(&obs_data_release)> font(obs_data_get_obj(temporary.get(), "font"), obs_data_release);
          if (font)
          {
            const auto size = obs_data_get_int(font.get(), "size");
            obs_data_set_int(font.get(), "size", size == 1 ? 2 : size - 1);
            obs_data_set_obj(temporary.get(), "font", font.get());
            struct UpdateCompletion
            {
              std::mutex mutex;
              std::condition_variable condition;
              bool completed = false;
            } completion;
            auto callback = [](void *data, calldata_t *)
            {
              auto &state = *static_cast<UpdateCompletion *>(data);
              std::lock_guard<std::mutex> lock(state.mutex);
              state.completed = true;
              state.condition.notify_one();
            };
            auto *signals = obs_source_get_signal_handler(source);
            signal_handler_connect(signals, "update", callback, &completion);
            obs_source_update(source, temporary.get());
            bool completed;
            {
              std::unique_lock<std::mutex> lock(completion.mutex);
              completed = completion.condition.wait_for(lock, std::chrono::seconds(5),
                                                        [&completion]
                                                        { return completion.completed; });
            }
            signal_handler_disconnect(signals, "update", callback, &completion);
            if (!completed)
            {
              obs_source_update(source, merged.get());
              throw Error("font_update_failed", "Text source did not apply the custom font refresh");
            }
          }
        }
        obs_source_update(source, merged.get());
        sourceFonts[weak] = file;
        return;
      }
      sourceFonts[weak] = file;
#endif
      obs_source_update(source, settings);
    }
    Json PropertyOperation(obs_source_t *source, const std::string &operation, const Json &args)
    {
      std::unique_ptr<obs_properties_t, decltype(&obs_properties_destroy)> properties(obs_source_properties(source), obs_properties_destroy);
      if (operation == "source.properties")
      {
        if (!properties)
          return nullptr;
        std::unique_ptr<obs_data_t, decltype(&obs_data_release)> settings(obs_source_get_settings(source), obs_data_release);
        Json result = Json::array();
        bridge_source_properties::Properties(properties.get(), settings.get(), result);
        return result;
      }
      auto *property = obs_properties_get(properties.get(), Text(args.at(1)).c_str());
      if (!property)
        throw Error("invalid_property", "Property does not exist");
      if (operation == "source.propertyClicked")
        return obs_property_button_clicked(property, source);
      std::unique_ptr<obs_data_t, decltype(&obs_data_release)> settings(nullptr, obs_data_release);
      if (!args.at(2).is_null())
      {
        if (!args.at(2).is_object())
          throw Error("invalid_argument", "Settings must be an object or null");
        bridge_obs::ValidateSourceSettings(args.at(2));
        settings.reset(obs_data_create_from_json(args.at(2).dump().c_str()));
        if (!settings)
          throw Error("invalid_argument", "Invalid property settings");
      }
      return obs_property_modified(property, settings.get());
    }
    void Stop()
    {
      if (!initialized)
        return;
#if NAIR_OBS_QT_HOST
      obsUiTasks.reset();
#endif
      const auto shutdownDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(45);
      sourceEvents.reset();
      performance.reset();
      if (substream)
        substream->Shutdown(shutdownDeadline);
      loudness.Stop();
      substream.reset();
      if (outputs)
        outputs->Stop(shutdownDeadline);
      outputs.reset();
      if (displays)
        displays->Stop();
      displays.reset();
      meters.reset();
      sourceCache.reset();
      events.reset();
      faders.Clear();
      // Output views retain sources until after module unload in this SDK's obs_shutdown.
      for (uint32_t channel = 0; channel < MAX_CHANNELS; ++channel)
        obs_set_output_source(channel, nullptr);
      for (const auto &entry : items)
        obs_sceneitem_release(entry.second);
      items.clear();
      itemIds.clear();
      for (const auto &entry : sources)
      {
        obs_source_release(entry.second.owned);
        obs_weak_source_release(entry.second.weak);
      }
      sources.clear();
      ids.clear();
      bridge_obs::ReleaseVideos();
      videos.clear();
      if (basicConfig && config_get_bool(basicConfig.get(), "Audio", "DisableAudioDucking") &&
          !bridge_settings::ApplyAudioDucking(false))
        blog(LOG_WARNING, "Cannot restore Windows audio session ducking before shutdown");
#if NAIR_OBS_QT_HOST
      // vst_destroy runs on OBS's destruction queue and posts Qt close/delete.
      // Drain BEFORE obs_shutdown unloads obs-vst and tears down audio.
      obs_wait_for_destroy_queue();
      // Startup failure can leave no audio/video; that API returns false then.
      obs_queue_task(OBS_TASK_DESTROY, [](void *) {}, nullptr, true);
      bridge_qt::Pump();
#endif
      obs_shutdown();
#if NAIR_OBS_UPSTREAM
      sourceFonts.clear();
      privateFonts.Clear();
#endif
      basicConfig.reset();
      globalConfig.reset();
      initialized = false;
      stopped = true;
    }
    Json Start(const Json &args)
    {
      if (initialized)
        throw Error("already_initialized", "OBS is already initialized");
      // Runtime plugins retain process-global state after unload; restart in a fresh process.
      if (stopped)
        throw Error("restart_required", "Create a new backend process after shutdown");
      const auto locale = Text(args.at(0));
      const auto config = Text(args.at(1));
      configDirectory = config;
      const auto runtime = std::filesystem::u8path(Text(args.at(2)));
      if (!moduleDirectory.empty())
      {
        std::error_code error;
        if (!std::filesystem::equivalent(std::filesystem::u8path(moduleDirectory), runtime, error))
          throw Error("invalid_runtime", "Module directory does not match the verified runtime");
      }
      const auto layout = bridge_obs::LocateRuntime(runtime);
      if (!std::filesystem::is_directory(layout.data))
        throw Error("invalid_runtime", "Runtime does not contain libobs data");
      qtHost.Initialize(runtime);
#if NAIR_OBS_UPSTREAM
      // OBS 33's safe module loader ignores PATH. Core module dependencies live in bin/64bit.
      if (!runtimeDllDirectory.cookie)
        runtimeDllDirectory.cookie = AddDllDirectory(std::filesystem::absolute(runtime).c_str());
      if (!runtimeDllDirectory.cookie)
        throw Error("invalid_runtime", "Cannot register OBS runtime DLL dependency directory");
#endif
      if (!obs_startup(locale.c_str(), config.c_str(), nullptr))
        throw Error("init_failed", "Cannot initialize OBS");
      initialized = true;
#if NAIR_OBS_QT_HOST
      obsUiTasks.emplace();
#endif
      displays = std::make_unique<Displays>(Utf8(runtime / "resources"));
      config_t *basic = nullptr;
      const auto basicPath = Utf8(std::filesystem::u8path(config) / "basic.ini");
      if (config_open(&basic, basicPath.c_str(), CONFIG_OPEN_ALWAYS) != CONFIG_SUCCESS)
      {
        Stop();
        throw Error("config_failed", "Cannot open basic.ini");
      }
      basicConfig.reset(basic);
      try
      {
        bridge_settings::InitializeDefaults(basic);
      }
      catch (const bridge_settings::Failure &failure)
      {
        Stop();
        throw Error(failure.code, failure.what());
      }
      config_t *global = nullptr;
      const auto globalPath = Utf8(std::filesystem::u8path(config) / "global.ini");
      if (config_open(&global, globalPath.c_str(), CONFIG_OPEN_ALWAYS) != CONFIG_SUCCESS)
      {
        Stop();
        throw Error("config_failed", "Cannot open global.ini");
      }
      globalConfig.reset(global);
      InitializeContextDefaults(basic, global);
      try
      {
        bridge_settings::ApplyStartupSettings(global);
      }
      catch (const bridge_settings::Failure &failure)
      {
        Stop();
        throw Error(failure.code, failure.what());
      }
      if (config_get_uint(basic, "Audio", "SampleRate") == 0)
        config_set_uint(basic, "Audio", "SampleRate", 44100);
      const auto data = Utf8(layout.data) + '/';
      obs_add_data_path(data.c_str());
#if NAIR_OBS_UPSTREAM
      // win-capture selects DXGI/WGC only when D3D11 exists at module registration.
      // Do not allocate a bridge canvas here; the renderer still owns that handle.
      try
      {
        ResetConfiguredVideo();
      }
      catch (...)
      {
        Stop();
        throw;
      }
#endif
      // Load only the selected runtime, not libobs's built-in search paths.
      if (std::filesystem::is_directory(layout.modules))
      {
        for (const auto &entry : std::filesystem::directory_iterator(layout.modules))
        {
          const auto modulePath = bridge_obs::ModuleBinary(entry.path());
          if (modulePath.extension() != ".dll" || !std::filesystem::is_regular_file(modulePath))
            continue;
          if (_wcsicmp(modulePath.filename().c_str(), L"nair-substream.dll") == 0)
            continue;
          if (!bridge_obs::HeadlessModule(modulePath))
          {
            blog(LOG_INFO, "Skipping OBS frontend-only module: %s", Utf8(modulePath).c_str());
            continue;
          }
          obs_module_t *module = nullptr;
          const auto binary = Utf8(modulePath);
          const auto directory = Utf8(bridge_obs::ModuleData(layout, modulePath));
          if (obs_open_module(&module, binary.c_str(), directory.c_str()) == MODULE_SUCCESS)
            obs_init_module(module);
        }
      }
      obs_post_load_modules();
#if NAIR_OBS_UPSTREAM
      bridge_replay::Register();
#endif
      auto audio = ConfigAudio();
      if (!obs_reset_audio2(&audio))
      {
        Stop();
        throw Error("audio_init_failed", "Cannot initialize audio context");
      }
      events = std::make_unique<EventQueue>([](const Json &event, const std::atomic<bool> &cancelled)
                                            { return bridge_protocol::WriteFrame(0, event, &cancelled); }, bridge_backend::TerminateEventFailure);
      auto publish = [this](const Json &event)
      { return events->Enqueue(event); };
      sourceEvents = std::make_unique<SourceEvents>(session, publish);
      performance = std::make_unique<PerformanceStatistics>();
      meters = std::make_unique<AudioMeters>(session, publish);
      outputs = std::make_unique<Outputs>(session, publish);
      substream = std::make_unique<Substream>();
      outputs->SetConfigs(basicConfig.get(), globalConfig.get());
      config_set_default_bool(global, "General", "fileCaching", true);
      sourceCache = std::make_unique<bridge_source_cache::SourceCache>();
#if NAIR_OBS_UPSTREAM
      sourceCache->Reevaluate(false);
      blog(LOG_WARNING, "OBS 30 experimental adapter: single main canvas only; independent visibility and budget-managed media caching are unsupported; source previews use AUX showing without main-output activation; replay and private GDI+ fonts use bridge compatibility support");
      blog(LOG_WARNING, "OBS 30 media playback uses the stock uncached plugin (saved cache preference unchanged)");
#else
      sourceCache->Reevaluate(config_get_bool(global, "General", "fileCaching"));
#endif
      const auto loadDocument = [&config](const char *name)
      {
        const auto file = Utf8(std::filesystem::u8path(config) / name);
        std::unique_ptr<obs_data_t, decltype(&obs_data_release)> data(
            obs_data_create_from_json_file_safe(file.c_str(), "bak"), obs_data_release);
        if (!data)
          return Json::object();
        const auto *json = obs_data_get_json(data.get());
        return Json::parse(json ? json : "{}");
      };
      try
      {
        const auto service = loadDocument("service.json");
        const auto secondaryService = loadDocument("service1.json");
        if (!service.empty())
          outputs->SetService(0, service);
        else
          Dispatch("settings.get", Json::array({"Stream"}));
        if (!secondaryService.empty())
          outputs->SetService(1, secondaryService);
        else
          Dispatch("settings.get", Json::array({"StreamSecond"}));
        outputs->SetEncoderSettings(loadDocument("streamEncoder.json"), loadDocument("recordEncoder.json"));
      }
      catch (const Outputs::Failure &failure)
      {
        Stop();
        throw Error(failure.code, failure.what());
      }
      catch (...)
      {
        Stop();
        throw;
      }
      if (config_get_bool(basic, "Audio", "DisableAudioDucking") &&
          !bridge_settings::ApplyAudioDucking(true))
        blog(LOG_WARNING, "Cannot disable Windows audio ducking at startup");
      return 0;
    }
    Json Get(obs_source_t *source, const std::string &property)
    {
      if (property == "name")
        return obs_source_get_name(source);
      if (property == "id")
        return obs_source_get_id(source);
      if (property == "type")
        return obs_source_get_type(source);
      if (property == "status")
        return 1;
      if (property == "width")
        return obs_source_get_width(source);
      if (property == "height")
        return obs_source_get_height(source);
      if (property == "outputFlags")
        return obs_source_get_output_flags(source);
      if (property == "flags")
        return obs_source_get_flags(source);
      if (property == "volume")
        return obs_source_get_volume(source);
      if (property == "muted")
        return obs_source_muted(source);
      if (property == "enabled")
        return obs_source_enabled(source);
      if (property == "syncOffset")
      {
        const auto offset = obs_source_get_sync_offset(source);
        return {{"sec", offset / 1000000000}, {"nsec", offset % 1000000000}};
      }
      if (property == "configurable")
        return obs_source_configurable(source);
      if (property == "deinterlaceMode")
        return obs_source_get_deinterlace_mode(source);
      if (property == "deinterlaceFieldOrder")
        return obs_source_get_deinterlace_field_order(source);
      if (property == "audioMixers")
        return obs_source_get_audio_mixers(source);
      if (property == "monitoringType")
        return obs_source_get_monitoring_type(source);
      if (property == "showing")
        return obs_source_showing(source);
      if (property == "active")
        return obs_source_active(source);
      if (property == "settings" || property == "slowUncachedSettings")
      {
        std::unique_ptr<obs_data_t, decltype(&obs_data_release)> settings(obs_source_get_settings(source), obs_data_release);
        const auto json = obs_data_get_json(settings.get());
        return Json::parse(json ? json : "{}");
      }
      throw Error("unsupported_property", "Source property is not implemented");
    }
    Json Set(obs_source_t *source, const std::string &property, const Json &value)
    {
      if (property == "name")
        obs_source_set_name(source, Text(value).c_str());
      else if (property == "flags")
        obs_source_set_flags(source, value.get<uint32_t>());
      else if (property == "volume")
        obs_source_set_volume(source, value.get<float>());
      else if (property == "muted")
        obs_source_set_muted(source, value.get<bool>());
      else if (property == "enabled")
        obs_source_set_enabled(source, value.get<bool>());
      else if (property == "syncOffset")
      {
        const auto sec = value.at("sec").get<int64_t>(), nsec = value.at("nsec").get<int64_t>();
        if (sec < -9223372036LL || sec > 9223372036LL || nsec <= -1000000000LL || nsec >= 1000000000LL)
          throw Error("invalid_argument", "Sync offset is out of range");
        const auto base = sec * 1000000000LL;
        if ((nsec > 0 && base > INT64_MAX - nsec) || (nsec < 0 && base < INT64_MIN - nsec))
          throw Error("invalid_argument", "Sync offset is out of range");
        obs_source_set_sync_offset(source, base + nsec);
      }
      else if (property == "deinterlaceMode")
        obs_source_set_deinterlace_mode(source, static_cast<obs_deinterlace_mode>(value.get<int>()));
      else if (property == "deinterlaceFieldOrder")
        obs_source_set_deinterlace_field_order(source, static_cast<obs_deinterlace_field_order>(value.get<int>()));
      else if (property == "audioMixers")
        obs_source_set_audio_mixers(source, value.get<uint32_t>());
      else if (property == "monitoringType")
        obs_source_set_monitoring_type(source, static_cast<obs_monitoring_type>(value.get<int>()));
      else
        throw Error("unsupported_property", "Source property is not implemented");
      return nullptr;
    }
    Json Dispatch(const std::string &operation, const Json &args)
    {
      if (operation == "backend.setWorkingDirectory")
      {
        if (initialized)
          throw Error("already_initialized", "Cannot change module directory after initialization");
        if (stopped)
          throw Error("restart_required", "Create a new backend process after shutdown");
        const auto directory = Text(args.at(0));
        std::error_code error;
        if (directory.empty() || !std::filesystem::is_directory(std::filesystem::u8path(directory), error))
          throw Error("invalid_runtime", "Module directory does not exist");
        moduleDirectory = directory;
        return nullptr;
      }
      if (operation == "backend.init")
        return Start(args);
      if (operation == "backend.destroy")
      {
        Stop();
        return nullptr;
      }
      if (!initialized)
        throw Error("not_initialized", "OBS is not initialized");
      if (operation == "performance.statistics")
      {
        if (!args.is_array() || !args.empty())
          throw Error("invalid_argument", "Invalid performance arguments");
        return performance->Sample(*outputs, basicConfig.get());
      }
      if (operation == "performance.snapshot")
      {
        if (!args.is_array() || args.size() > 1 ||
            (!args.empty() && (!args.at(0).is_string() || args.at(0).get<std::string>().empty())))
          throw Error("invalid_argument", "Invalid performance snapshot arguments");
        video_t *video = nullptr;
        if (!args.empty())
        {
          const auto found = videos.find(Text(args.at(0)));
          if (found == videos.end())
            throw Error("invalid_reference", "Video canvas no longer exists");
          auto *mix = bridge_obs::VideoMix(found->second, bridge_obs::GetRenderingMode());
          video = mix ? bridge_obs::MixVideo(mix) : nullptr;
          if (!video)
            throw Error("not_initialized", "Video output is not initialized");
        }
        bridge_obs::VideoInfo info{};
        if (!bridge_obs::GetVideoInfo(&info))
          throw Error("not_initialized", "Video is not initialized");
        return {{"statistics", performance->Sample(*outputs, basicConfig.get())},
                {"lagged", obs_get_lagged_frames()},
                {"rendered", obs_get_total_frames()},
                {"skipped", video ? video_output_get_skipped_frames(video) : 0},
                {"encoded", video ? video_output_get_total_frames(video) : 0}};
      }
      if (operation == "source.subscribe")
      {
        if (args.size() != 1)
          throw Error("invalid_argument", "Expected source callback generation");
        sourceEvents->Subscribe(Text(args.at(0)));
        return true;
      }
      if (operation == "source.unsubscribe")
      {
        sourceEvents->Unsubscribe();
        return nullptr;
      }
      if (operation == "backend.contextInfo")
      {
        bridge_obs::VideoInfo video{};
        obs_audio_info audio{};
        if (!bridge_obs::GetVideoInfo(&video) || !obs_get_audio_info(&audio))
          throw Error("not_initialized", "Video or audio context is not initialized");
        return {{"video", bridge_video::VideoInfo(video)}, {"audio", {{"samplesPerSec", audio.samples_per_sec}, {"speakers", audio.speakers}}}};
      }
      if (operation == "backend.resetAudioContext" || operation == "backend.resetVideoContext")
      {
        if (outputs->IsActive() || substream->IsActive() || !AllOutputsInactive())
          throw Error("output_active", "Cannot reset contexts while an output is active");
        substream->Shutdown();
        outputs->InvalidatePreparedOutputs();
        ReloadContextConfigs();
        if (operation == "backend.resetAudioContext")
        {
          auto audio = ConfigAudio();
          if (!loudness.ResetAudio(audio))
            throw Error("audio_init_failed", "Cannot reset audio context");
        }
        else
        {
          ResetConfiguredVideo();
        }
        return nullptr;
      }
      if (operation == "backend.resetVideo")
      {
        if (outputs->IsActive() || substream->IsActive() || !AllOutputsInactive())
          throw Error("output_active", "Cannot reset video while an output is active");
        substream->Shutdown();
        const auto &settings = args.at(0);
        bridge_obs::VideoInfo info{};
        const auto module = Text(settings.at("graphicsModule"));
        if (module != "libobs-d3d11" && module != "libobs-opengl")
          throw Error("invalid_argument", "Unsupported graphics module");
        info.graphics_module = module == "libobs-d3d11" ? "libobs-d3d11.dll" : "libobs-opengl.dll";
        info.fps_num = settings.at("fpsNum").get<uint32_t>();
        info.fps_den = settings.at("fpsDen").get<uint32_t>();
        info.base_width = settings.at("baseWidth").get<uint32_t>();
        info.base_height = settings.at("baseHeight").get<uint32_t>();
        info.output_width = settings.at("outputWidth").get<uint32_t>();
        info.output_height = settings.at("outputHeight").get<uint32_t>();
        if (!info.fps_num || !info.fps_den || !info.base_width || !info.base_height ||
            !info.output_width || !info.output_height || info.base_width > 16384 ||
            info.base_height > 16384 || info.output_width > 16384 || info.output_height > 16384)
          throw Error("invalid_argument", "Invalid video dimensions or frame rate");
        info.output_format = VIDEO_FORMAT_NV12;
        info.gpu_conversion = true;
        info.colorspace = VIDEO_CS_709;
        info.range = VIDEO_RANGE_PARTIAL;
        info.scale_type = OBS_SCALE_BICUBIC;
        return bridge_obs::ResetVideo(&info);
      }
      if (operation == "backend.resetAudio")
      {
        if (outputs->IsActive() || substream->IsActive() || !AllOutputsInactive())
          throw Error("output_active", "Cannot reset audio while an output is active");
        substream->Shutdown();
        const auto rate = args.at(0).at("samplesPerSec").get<uint32_t>();
        const auto speakers = args.at(0).at("speakers").get<int>();
        if (rate < 8000 || rate > 192000 || speakers < SPEAKERS_MONO ||
            speakers > SPEAKERS_7POINT1 || speakers == 7)
          throw Error("invalid_argument", "Invalid audio configuration");
        obs_audio_info2 info{};
        info.samples_per_sec = rate;
        info.speakers = static_cast<speaker_layout>(speakers);
        return loudness.ResetAudio(info);
      }
      if (operation.rfind("loudness.", 0) == 0)
        return loudness.Operation(operation, args);
      if (operation.rfind("substream.", 0) == 0)
        return substream->Operation(operation, args);
      if (operation.rfind("output.", 0) == 0)
      {
        try
        {
          auto *canvas = operation == "output.setVideo" ? Canvas(args.at(0)) : nullptr;
          return outputs->Operation(operation, args, canvas);
        }
        catch (const Outputs::Failure &failure)
        {
          throw Error(failure.code, failure.what());
        }
      }
      if (operation.rfind("display.", 0) == 0)
      {
        try
        {
          bridge_obs::VideoInfo *canvas = nullptr;
          if (operation == "display.create" || operation == "display.createSourcePreview")
          {
            if (args.size() != 5)
              throw Error("invalid_argument", "Expected five display arguments");
            if (!args.at(4).is_null())
              canvas = Canvas(args.at(4));
          }
          return displays->Operation(operation, args, canvas);
        }
        catch (const Displays::Failure &failure)
        {
          throw Error(failure.code, failure.what());
        }
      }
      if (operation.rfind("settings.", 0) == 0)
      {
        bridge_settings::Context context;
        context.basic = basicConfig.get();
        context.global = globalConfig.get();
        context.videoSettingsEnabled = [this]()
        { return !outputs->IsActive() && !substream->IsActive() && AllOutputsInactive(); };
        context.streamsInactive = [this]()
        { return outputs->StreamsInactive() && !substream->IsActive(); };
        context.outputsChanged = [this]()
        { outputs->InvalidatePreparedOutputs(); };
        context.updateSourceCache = [this]()
        {
#if NAIR_OBS_UPSTREAM
          sourceCache->Reevaluate(false);
#else
          sourceCache->Reevaluate(config_get_bool(globalConfig.get(), "General", "fileCaching"));
#endif
        };
        context.displayResolutions = []()
        { return bridge_video::DisplayResolutions(); };
        context.advancedVideoChanged = [this]()
        { ApplyAdvancedVideo(); };
        context.configDirectory = configDirectory;
        context.getService = [this](int index)
        { return outputs->GetService(index); };
        context.setService = [this](int index, const Json &document)
        { outputs->SetService(index, document); };
        context.getEncoderSettings = [this](bool recording)
        { return outputs->GetEncoderSettings(recording); };
        context.setEncoderSettings = [this](const Json &stream, const Json &record)
        {
          outputs->SetEncoderSettings(stream, record);
        };
        try
        {
          return bridge_settings::Operation(operation, args, context);
        }
        catch (const bridge_settings::Failure &failure)
        {
          throw Error(failure.code, failure.what());
        }
      }
      if (operation.rfind("video.", 0) == 0)
        return VideoOperation(operation, args);
      if (operation.rfind("fader.", 0) == 0)
        return faders.Operation(operation, args, [this](const Json &id)
                                { return Source(id); });
      if (operation.rfind("volmeter.", 0) == 0)
      {
        if (operation == "volmeter.attach")
        {
          auto source = Source(args.at(1));
          return meters->Operation(operation, args, source.get());
        }
        return meters->Operation(operation, args);
      }
      if (operation.rfind("scene.", 0) == 0)
        return SceneOperation(operation, args);
      if (operation.rfind("item.", 0) == 0)
        return ItemOperation(operation, args);
      if (operation == "global.getOutputFlagsFromId")
        return obs_get_source_output_flags(Text(args.at(0)).c_str());
      if (operation == "global.get")
      {
        const auto property = Text(args.at(0));
        if (property == "locale")
          return String(obs_get_locale());
        if (property == "laggedFrames" || property == "totalFrames")
        {
          bridge_obs::VideoInfo info{};
          if (!bridge_obs::GetVideoInfo(&info))
            throw Error("not_initialized", "Video is not initialized");
          return property == "laggedFrames" ? obs_get_lagged_frames() : obs_get_total_frames();
        }
        throw Error("unsupported_property", "Global property is not implemented");
      }
      if (operation == "global.set")
      {
        if (Text(args.at(0)) != "locale")
          throw Error("unsupported_property", "Global property is not implemented");
        obs_set_locale(Text(args.at(1)).c_str());
        return nullptr;
      }
      if (operation == "global.getOutputSource" || operation == "global.setOutputSource")
      {
        if (!args.at(0).is_number_integer() || args.at(0).get<double>() < 0 ||
            args.at(0).get<double>() >= MAX_CHANNELS)
          throw Error("out_of_bounds", "Invalid output channel");
        const auto channel = args.at(0).get<uint32_t>();
        if (operation == "global.getOutputSource")
        {
          SourceRef source(obs_get_output_source(channel), obs_source_release);
          return Describe(source.get());
        }
        auto source = args.at(1).is_null() ? SourceRef(nullptr, obs_source_release) : Source(args.at(1));
        obs_set_output_source(channel, source.get());
        SourceRef current(obs_get_output_source(channel), obs_source_release);
        if (current.get() != source.get())
          throw Error("output_source_failed", "Failed to set output source");
        return nullptr;
      }
      if (operation == "transition.types")
      {
        Json result = Json::array();
        const char *type = nullptr;
        for (size_t index = 0; obs_enum_transition_types(index, &type); ++index)
          result.push_back(type);
        return result;
      }
      if (operation == "transition.create" || operation == "transition.createPrivate")
      {
        const auto type = Text(args.at(0)), name = Text(args.at(1));
        const char *registered = nullptr;
        bool found = false;
        for (size_t index = 0; obs_enum_transition_types(index, &registered); ++index)
        {
          if (type == registered)
          {
            found = true;
            break;
          }
        }
        if (!found)
          throw Error("invalid_source_type", "Transition type is not registered");
        bridge_obs::VideoInfo video{};
        if (!bridge_obs::GetVideoInfo(&video))
          throw Error("not_initialized", "Initialize video before creating a transition");
        Data settings(args.at(2));
        if (operation == "transition.createPrivate")
          return Register(obs_source_create_private(type.c_str(), name.c_str(), settings.value));
        Data hotkeys(args.size() > 3 ? args.at(3) : Json::object());
        return Register(obs_source_create(type.c_str(), name.c_str(), settings.value, hotkeys.value));
      }
      if (operation == "transition.fromName")
      {
        SourceRef source(obs_get_source_by_name(Text(args.at(0)).c_str()), obs_source_release);
        if (source && obs_source_get_type(source.get()) != OBS_SOURCE_TYPE_TRANSITION)
          return nullptr;
        return Describe(source.get());
      }
      if (operation.rfind("transition.", 0) == 0)
      {
        auto transition = Source(args.at(0));
        if (obs_source_get_type(transition.get()) != OBS_SOURCE_TYPE_TRANSITION)
          throw Error("invalid_argument", "Source is not a transition");
        if (operation == "transition.getActiveSource")
        {
          SourceRef active(obs_transition_get_active_source(transition.get()), obs_source_release);
          return Describe(active.get());
        }
        if (operation == "transition.clear")
        {
          obs_transition_clear(transition.get());
          return nullptr;
        }
        if (operation == "transition.set")
        {
          auto target = Source(args.at(1));
          if (target.get() == transition.get())
            throw Error("invalid_argument", "A transition cannot target itself");
          obs_transition_set(transition.get(), target.get());
          return nullptr;
        }
        if (operation == "transition.start")
        {
          if (!args.at(1).is_number_integer() || args.at(1).get<double>() < 0 ||
              args.at(1).get<double>() > 4294967295.0)
            throw Error("invalid_argument", "Transition duration must be uint32");
          auto target = Source(args.at(2));
          if (target.get() == transition.get())
            throw Error("invalid_argument", "A transition cannot target itself");
          return obs_transition_start(transition.get(), OBS_TRANSITION_MODE_AUTO, args.at(1).get<uint32_t>(), target.get());
        }
        throw Error("unsupported_operation", "Transition operation is not implemented");
      }
      if (operation == "source.create" || operation == "source.createPrivate" || operation == "filter.create")
      {
        const auto type = Text(args.at(0)), name = Text(args.at(1));
        const auto enumerate = operation == "filter.create" ? obs_enum_filter_types : obs_enum_input_types;
        const char *registered = nullptr;
        bool found = false;
        for (size_t i = 0; enumerate(i, &registered); ++i)
        {
          if (type == registered)
          {
            found = true;
            break;
          }
        }
        if (!found)
          throw Error("invalid_source_type", "Input type is not registered");
        if (operation == "filter.create")
        {
          const auto flags = obs_get_source_output_flags(type.c_str());
          obs_audio_info audio{};
          if ((flags & OBS_SOURCE_AUDIO) && !obs_get_audio_info(&audio))
            throw Error("not_initialized", "Initialize audio before creating an audio filter");
          bridge_obs::VideoInfo video{};
          if ((flags & OBS_SOURCE_VIDEO) && !bridge_obs::GetVideoInfo(&video))
            throw Error("not_initialized", "Initialize video before creating a video filter");
        }
        Data settings(args.at(2));
#if NAIR_OBS_UPSTREAM
        MigrateMonitorSettings(type.c_str(), settings.value);
        privateFonts.Prepare(type, args.at(2));
#endif
        if (operation == "source.createPrivate")
          return Register(obs_source_create_private(type.c_str(), name.c_str(), settings.value));
        Data hotkeys(args.size() > 3 ? args.at(3) : Json::object());
        return Register(obs_source_create(type.c_str(), name.c_str(), settings.value, hotkeys.value));
      }
      if (operation == "source.fromName")
      {
        SourceRef source(obs_get_source_by_name(Text(args.at(0)).c_str()), obs_source_release);
        return Describe(source.get());
      }
      if (operation == "source.types" || operation == "filter.types")
      {
        Json result = Json::array();
        const auto enumerate = operation == "filter.types" ? obs_enum_filter_types : obs_enum_input_types;
        const char *id = nullptr;
        for (size_t i = 0; enumerate(i, &id); ++i)
          result.push_back(id);
        return result;
      }
      auto reference = Source(args.at(0));
      auto source = reference.get();
      if (operation == "source.filters")
      {
        std::vector<obs_source_t *> filters;
        obs_source_enum_filters(source, [](obs_source_t *, obs_source_t *filter, void *data)
                                { static_cast<std::vector<obs_source_t *> *>(data)->push_back(filter); }, &filters);
        Json result = Json::array();
        for (auto filter : filters)
          result.push_back(Describe(filter));
        return result;
      }
      if (operation == "source.findFilter")
      {
        SourceRef filter(obs_source_get_filter_by_name(source, Text(args.at(1)).c_str()), obs_source_release);
        return Describe(filter.get());
      }
      if (operation == "source.addFilter" || operation == "source.removeFilter" || operation == "source.setFilterOrder")
      {
        auto filter = Source(args.at(1));
        if (obs_source_get_type(filter.get()) != OBS_SOURCE_TYPE_FILTER)
          throw Error("invalid_argument", "Source is not a filter");
        if (operation == "source.addFilter")
        {
          if (auto *parent = obs_filter_get_parent(filter.get()); parent && parent != source)
            throw Error("invalid_argument", "Filter already belongs to another source");
          obs_source_filter_add(source, filter.get());
          if (obs_filter_get_parent(filter.get()) != source)
            throw Error("incompatible_filter", "Source rejected the filter");
        }
        else if (operation == "source.removeFilter")
          obs_source_filter_remove(source, filter.get());
        else
        {
          const auto movement = args.at(2).get<int>();
          if (movement < OBS_ORDER_MOVE_UP || movement > OBS_ORDER_MOVE_BOTTOM)
            throw Error("invalid_argument", "Invalid filter order movement");
          obs_source_filter_set_order(source, filter.get(), static_cast<obs_order_movement>(movement));
        }
        return nullptr;
      }
      if (operation == "source.interact")
      {
        if (obs_source_get_type(source) != OBS_SOURCE_TYPE_INPUT)
          throw Error("invalid_argument", "Interaction requires an input source");
        const auto action = Text(args.at(1));
        auto integer = [](const Json &value, double min, double max) -> int64_t
        {
          if (!value.is_number_integer() || value.get<double>() < min || value.get<double>() > max)
            throw Error("invalid_argument", "Interaction integer is out of range");
          return value.get<int64_t>();
        };
        auto u32 = [&](const Json &value)
        { return static_cast<uint32_t>(integer(value, 0, UINT32_MAX)); };
        auto i32 = [&](const Json &value)
        { return static_cast<int32_t>(integer(value, INT32_MIN, INT32_MAX)); };
        if (action == "load")
          obs_source_load(source);
        else if (action == "focus")
          obs_source_send_focus(source, args.at(2).get<bool>());
        else if (action == "keyClick")
        {
          const auto &value = args.at(2);
          auto text = Text(value.at("text"));
          obs_key_event event{};
          event.modifiers = u32(value.at("modifiers"));
          event.text = text.data();
          event.native_modifiers = u32(value.at("nativeModifiers"));
          event.native_scancode = u32(value.at("nativeScancode"));
          event.native_vkey = u32(value.at("nativeVkey"));
          obs_source_send_key_click(source, &event, args.at(3).get<bool>());
        }
        else if (action == "mouseClick" || action == "mouseMove" || action == "mouseWheel")
        {
          const auto &value = args.at(2);
          obs_mouse_event event{};
          event.modifiers = u32(value.at("modifiers"));
          event.x = i32(value.at("x"));
          event.y = i32(value.at("y"));
          if (action == "mouseClick")
          {
            const auto button = u32(args.at(3));
            if (button > 2)
              throw Error("invalid_argument", "Unknown mouse button");
            obs_source_send_mouse_click(source, &event, static_cast<int32_t>(button), args.at(4).get<bool>(), u32(args.at(5)));
          }
          else if (action == "mouseMove")
            obs_source_send_mouse_move(source, &event, args.at(3).get<bool>());
          else
            obs_source_send_mouse_wheel(source, &event, i32(args.at(3)), i32(args.at(4)));
        }
        else
          throw Error("invalid_argument", "Unknown interaction action");
        return nullptr;
      }
      if (operation == "source.mediaGet")
      {
        const auto property = Text(args.at(1));
        if (property == "duration")
          return obs_source_media_get_duration(source);
        if (property == "time")
          return obs_source_media_get_time(source);
        if (property == "state")
          return obs_source_media_get_state(source);
        throw Error("invalid_argument", "Unknown media property");
      }
      if (operation == "source.mediaSetTime")
      {
        if (!args.at(1).is_number_integer())
          throw Error("invalid_argument", "Media time must be an integer");
        const auto numericTime = args.at(1).get<double>();
        if (numericTime < -9007199254740991.0 || numericTime > 9007199254740991.0)
          throw Error("invalid_argument", "Media time is outside the safe integer range");
        const auto time = args.at(1).get<int64_t>();
        obs_source_media_set_time(source, time);
        return obs_source_media_get_time(source);
      }
      if (operation == "source.mediaControl")
      {
        const auto action = Text(args.at(1));
        if (action == "play")
          obs_source_media_play_pause(source, false);
        else if (action == "pause")
          obs_source_media_play_pause(source, true);
        else if (action == "restart")
          obs_source_media_restart(source);
        else if (action == "stop")
          obs_source_media_stop(source);
        else
          throw Error("invalid_argument", "Unknown media action");
        return nullptr;
      }
      if (operation == "source.properties" || operation == "source.propertyModified" || operation == "source.propertyClicked")
        return PropertyOperation(source, operation, args);
      if (operation == "source.get")
        return Get(source, Text(args.at(1)));
      if (operation == "source.set")
        return Set(source, Text(args.at(1)), args.at(2));
      if (operation == "source.update")
      {
        Data data(args.at(1));
        UpdateSource(source, data.value);
        sourceCache->NotifyChanged(source);
        return nullptr;
      }
      if (operation == "source.save")
      {
        obs_source_save(source);
        return nullptr;
      }
      if (operation == "source.release" && obs_scene_from_source(source))
        return SceneOperation("scene.release", args);
      if (operation == "source.release" || operation == "source.remove")
      {
        auto &entry = sources.at(Text(args.at(0)));
        if (operation == "source.remove" || obs_source_get_type(source) != OBS_SOURCE_TYPE_TRANSITION)
        {
          sourceCache->Unregister(source);
          obs_source_remove(source);
        }
        // Release the creation reference, not references held by scenes or transitions.
        obs_source_release(entry.owned);
        entry.owned = nullptr;
        return nullptr;
      }
      throw Error("unsupported_operation", "Backend operation is not implemented");
    }

  public:
    ~Backend() { Stop(); }
    Json Request(const Json &request)
    {
      if (!request.is_object() || request.value("version", 0) != 1 || !request.contains("session") ||
          !request.contains("sequence") || !request.at("sequence").is_number_unsigned())
        throw Error("invalid_protocol", "Invalid request envelope");
      const auto identity = Text(request.at("session"));
      const auto sequence = request.at("sequence").get<uint64_t>();
      if (identity.empty() || (!session.empty() && session != identity) || sequence != lastSequence + 1)
        throw Error("invalid_protocol", "Invalid session or sequence");
      session = identity;
      lastSequence = sequence;
      Json reply{{"version", 1}, {"session", session}, {"sequence", sequence}};
      try
      {
        if (!request.at("args").is_array())
          throw Error("invalid_argument", "Arguments must be an array");
        const auto operation = Text(request.at("operation"));
        const bool cleanup = operation == "backend.destroy" || operation == "output.stop" || operation == "substream.stop" ||
                             operation == "source.remove" || operation == "source.release" || operation == "scene.release" || operation == "video.destroy" ||
                             operation == "display.destroy" || operation == "fader.destroy" || operation == "volmeter.destroy";
        if (events && !cleanup)
        {
          const auto failure = events->GetFailure();
          if (failure == EventQueue::Failure::Overflow)
            throw Error("event_queue_overflow", "OBS event delivery overflowed; recreate the backend session");
          if (failure == EventQueue::Failure::Publisher)
            throw Error("event_delivery_failed", "OBS event delivery failed; recreate the backend session");
        }
        if (sourceCache && !cleanup)
          sourceCache->CheckFailure();
        reply["value"] = Dispatch(operation, request.at("args"));
        reply["ok"] = true;
      }
      catch (const Error &error)
      {
        reply["ok"] = false;
        reply["error"] = {{"code", error.code}, {"message", error.what()}};
      }
      catch (const Outputs::Failure &error)
      {
        reply["ok"] = false;
        reply["error"] = {{"code", error.code}, {"message", error.what()}};
      }
      catch (const bridge_source_cache::Failure &error)
      {
        reply["ok"] = false;
        reply["error"] = {{"code", error.code}, {"message", error.what()}};
      }
      catch (const AudioMeters::Failure &error)
      {
        reply["ok"] = false;
        reply["error"] = {{"code", error.code}, {"message", error.what()}};
      }
      catch (const Json::exception &)
      {
        reply["ok"] = false;
        reply["error"] = {{"code", "invalid_argument"}, {"message", "Invalid operation arguments"}};
      }
      return reply;
    }
  };
}
namespace
{
  class RealtimeWorkQueue
  {
    using Lifecycle = HRESULT(WINAPI *)();
    HMODULE module = nullptr;
    Lifecycle shutdown = nullptr;

  public:
    RealtimeWorkQueue()
    {
      module = LoadLibraryExW(L"RTWorkQ.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
      if (!module)
        throw std::runtime_error("Cannot load Windows realtime work queue");
      const auto startup = reinterpret_cast<Lifecycle>(GetProcAddress(module, "RtwqStartup"));
      shutdown = reinterpret_cast<Lifecycle>(GetProcAddress(module, "RtwqShutdown"));
      if (!startup || !shutdown || FAILED(startup()))
      {
        FreeLibrary(module);
        module = nullptr;
        throw std::runtime_error("Cannot initialize Windows realtime work queue");
      }
    }
    ~RealtimeWorkQueue()
    {
      if (FAILED(shutdown()))
        std::fprintf(stderr, "Cannot shut down Windows realtime work queue\n");
      FreeLibrary(module);
    }
    RealtimeWorkQueue(const RealtimeWorkQueue &) = delete;
    RealtimeWorkQueue &operator=(const RealtimeWorkQueue &) = delete;
  };
}
// Same as OBS Studio's obs64.exe (UI/obs-app.cpp): ask hybrid-GPU drivers
// (NVIDIA Optimus / AMD PowerXpress) to run this process on the discrete GPU.
// The drivers read these exports from the process executable, so they must be
// defined in obs_backend.exe itself. Without them DXGI enumerates the iGPU as
// adapter 0, and libobs plus the stock NVENC texture encoder (which opens its
// own D3D11 device on adapter 0) end up on a GPU that cannot encode.
extern "C" __declspec(dllexport) DWORD NvOptimusEnablement = 1;
extern "C" __declspec(dllexport) int AmdPowerXpressRequestHighPerformance = 1;
int main()
{
  bridge_crash::Install();
  // libobs's default bcrash handler exits with code 0; never hide a backend fatal error.
  base_set_crash_handler(bridge_crash::LibobsFatal, nullptr);
  base_set_log_handler([](int, const char *format, va_list args, void *)
                       {
    std::vfprintf(stderr, format, args);
    std::fputc('\n', stderr); }, nullptr);
  try
  {
    // WASAPI callbacks require the host lifecycle used by OBS's Windows executable.
    RealtimeWorkQueue workQueue;
    Backend backend;
    return bridge_protocol::Run([&backend](const Json &request)
                                { return backend.Request(request); }
#if NAIR_OBS_QT_HOST
                                ,
                                bridge_qt::Pump
#endif
    );
  }
  catch (const std::exception &error)
  {
    std::fprintf(stderr, "%s\n", error.what());
    return 1;
  }
}

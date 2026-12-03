#define NAIR_OBS_UPSTREAM 1
#include "obs-adapter.hpp"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>
#include <initializer_list>

namespace
{
  int resets = 0, renders = 0;
  bool active = false;
  obs_video_info video{};
  obs_scene_t *scene = reinterpret_cast<obs_scene_t *>(2);
  obs_source_t *source = reinterpret_cast<obs_source_t *>(3);
  std::vector<obs_sceneitem_t *> ordered;
  video_t *mainOutput = reinterpret_cast<video_t *>(5);
  obs_encoder_t *videoEncoder = reinterpret_cast<obs_encoder_t *>(6);
  int encoderVideoSets = 0;
  template <class F>
  void Unsupported(F operation)
  {
    try
    {
      operation();
    }
    catch (const bridge_backend::Error &error)
    {
      assert(error.code == "unsupported_feature");
      return;
    }
    assert(false && "operation must reject unsupported semantics");
  }
}

extern "C"
{
  bool obs_video_active(void) { return active; }
  video_t *obs_get_video(void) { return mainOutput; }
  obs_encoder_type obs_encoder_get_type(const obs_encoder_t *value)
  {
    return value == videoEncoder ? OBS_ENCODER_VIDEO : OBS_ENCODER_AUDIO;
  }
  void obs_encoder_set_video(obs_encoder_t *encoder, video_t *value)
  {
    assert(encoder == videoEncoder && value == mainOutput);
    ++encoderVideoSets;
  }
  int obs_reset_video(obs_video_info *info)
  {
    ++resets;
    video = *info;
    return OBS_VIDEO_SUCCESS;
  }
  bool obs_get_video_info(obs_video_info *info)
  {
    *info = video;
    return true;
  }
  obs_scene_t *obs_sceneitem_get_scene(const obs_sceneitem_t *) { return scene; }
  obs_source_t *obs_scene_get_source(const obs_scene_t *) { return source; }
  obs_sceneitem_t *obs_scene_find_sceneitem_by_id(obs_scene_t *, int64_t id) { return reinterpret_cast<obs_sceneitem_t *>(id); }
  bool obs_scene_reorder_items(obs_scene_t *, obs_sceneitem_t *const *items, size_t size)
  {
    ordered.assign(items, items + size);
    return false; // Also returned for an unchanged order.
  }
  void obs_render_main_texture(void) { ++renders; }
  obs_source_type obs_source_get_type(const obs_source_t *) { return OBS_SOURCE_TYPE_SCENE; }
}

int main()
{
  using namespace bridge_obs;
  VideoInfo bootstrap{};
  bootstrap.base_width = 640;
  bootstrap.base_height = 360;
  bootstrap.fps_type = 2;
  bootstrap.fps_num = 30000;
  bootstrap.fps_den = 1001;
  assert(ResetVideo(&bootstrap) == OBS_VIDEO_SUCCESS && mainVideo == nullptr);
  VideoInfo initial{};
  assert(GetVideoInfo(&initial) && initial.fps_type == 2 && initial.base_width == 640);
  auto *first = CreateVideo();
  assert(first && first->base_width == 640 && first->base_height == 360 && first->fps_type == 2);
  bootstrap.fps_type = 1;
  assert(SetVideo(first, &bootstrap) == OBS_VIDEO_SUCCESS && resets == 1);
  assert(first->fps_type == 1 && configuredFpsType == 1);
  assert(RemoveVideo(nullptr) == OBS_VIDEO_INVALID_PARAM);
  Unsupported([]
              { CreateVideo(); });
  VideoInfo info{};
  info.fps_type = 2;
  info.fps_num = 60000;
  info.fps_den = 1001;
  assert(SetVideo(first, &info) == OBS_VIDEO_SUCCESS && resets == 2);
  VideoInfo read{};
  assert(GetVideoInfo(&read) && read.fps_type == 2 && read.fps_num == 60000);
  auto *output = VideoMix(first, OBS_STREAMING_VIDEO_RENDERING);
  assert(output == mainOutput && MixVideo(output) == mainOutput);
  EncoderVideo(videoEncoder, output);
  EncoderVideo(reinterpret_cast<obs_encoder_t *>(7), output);
  assert(encoderVideoSets == 1);
  assert(VideoMix(&info, OBS_MAIN_VIDEO_RENDERING) == nullptr);
  auto *item = reinterpret_cast<obs_sceneitem_t *>(4);
  assert(ItemCanvas(item) == first);
  ValidateSceneCanvas(scene, first);
  SetItemCanvas(item, first);
  assert(mainVideo == first);
  Unsupported([&]
              { SetItemCanvas(item, &info); });
  Unsupported([&]
              { ValidateSceneCanvas(scene, &info); });
  ValidateVisibility(true, true);
  Unsupported([]
              { ValidateVisibility(false, true); });
  Unsupported([]
              { ValidateVisibility(true, false); });
  Unsupported([]
              { ValidateVisibility(false, false); });
  ValidateSourceSettings({{"custom_font", ""}, {"caching", false}});
  ValidateSourceSettings({{"custom_font", "font.ttf"}});
  ValidateSourceSettings({{"custom_font", nullptr}});
  try
  {
    ValidateSourceSettings({{"custom_font", true}});
    assert(false);
  }
  catch (const bridge_backend::Error &error)
  {
    assert(error.code == "invalid_argument");
  }
  ValidateSourceSettings(nlohmann::json::object());
  ValidateSourceSettings({{"caching", nullptr}});
  const nlohmann::json legacyCache{{"caching", true}, {"local_file", "legacy.mp4"}};
  ValidateSourceSettings(legacyCache);
  assert(legacyCache.at("caching") == true && !legacyCache.contains("full_decode"));
  for (const auto &invalid : {nlohmann::json(1), nlohmann::json("true"),
                              nlohmann::json::array(), nlohmann::json::object()})
  {
    try
    {
      ValidateSourceSettings({{"caching", invalid}});
      assert(false);
    }
    catch (const bridge_backend::Error &error)
    {
      assert(error.code == "invalid_argument");
    }
  }
  ValidateSourcePreview(source);
  ActivateBackstage(source);
  DeactivateBackstage(source);
  int64_t ids[]{1, 2, 3};
  OrderItems(scene, ids, 3);
  assert(ordered.size() == 3 && ordered[0] == reinterpret_cast<obs_sceneitem_t *>(3));
  RenderTexture(first, OBS_RECORDING_VIDEO_RENDERING);
  assert(mainVideo == first);
  active = true;
  assert(RemoveVideo(first) == OBS_VIDEO_CURRENTLY_ACTIVE);
  active = false;
  assert(RemoveVideo(first) == OBS_VIDEO_SUCCESS);
  first = CreateVideo();
  assert(first->fps_type == 2);
  ReleaseVideos();
  assert(mainVideo == nullptr && configuredFpsType == 0);
  RenderTexture(nullptr, OBS_MAIN_VIDEO_RENDERING);
  assert(renders == 2);
}

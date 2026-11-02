#pragma once

#include <obs.h>
#include <util/platform.h>
#include "backend-error.hpp"
#include <vector>

// NAIR_OBS_UPSTREAM=1 selects the unmodified OBS 33 API; undefined/0 uses
// Streamlabs 30.2.4sl41. This is a source contract, not a runtime ABI switch.
// Experimental upstream support is limited to the main canvas and common visibility.
// Separate canvases/masks, silent scene previews, cache/custom-font plugin extensions
// and the fork replay-buffer lifecycle must be rejected at operation boundaries.
#ifndef NAIR_OBS_UPSTREAM
#define NAIR_OBS_UPSTREAM 0
#endif

namespace bridge_obs {
inline void ValidateSourceSettings(const nlohmann::json& settings) {
#if NAIR_OBS_UPSTREAM
  const auto font = settings.find("custom_font");
  if (font != settings.end() && !font->is_null() && *font != "")
    throw bridge_backend::Error("unsupported_feature", "Stock OBS 33 plugins do not support custom_font files");
  const auto cache = settings.find("caching");
  if (cache != settings.end() && *cache != false && !cache->is_null())
    throw bridge_backend::Error("unsupported_feature", "Stock OBS 33 ffmpeg_source does not support media caching");
#endif
}
#if NAIR_OBS_UPSTREAM
struct VideoInfo : obs_video_info {
  uint32_t fps_type = 0; // UI selection metadata; libobs consumes fps_num/fps_den.
};
enum RenderingMode { OBS_MAIN_VIDEO_RENDERING, OBS_STREAMING_VIDEO_RENDERING, OBS_RECORDING_VIDEO_RENDERING };
enum ReplayMode { OBS_STREAMING_REPLAY_BUFFER_RENDERING, OBS_RECORDING_REPLAY_BUFFER_RENDERING };
inline VideoInfo* mainVideo = nullptr;
inline obs_canvas_t* mainCanvas = nullptr;
inline ReplayMode replayMode = OBS_RECORDING_REPLAY_BUFFER_RENDERING;
inline void Unsupported(const char* message) { throw bridge_backend::Error("unsupported_feature", message); }
inline VideoInfo* CreateVideo() {
  if (mainVideo) Unsupported("OBS 33 adapter supports only the single horizontal main canvas");
  mainCanvas = obs_get_main_canvas(); // API returns an owned strong reference.
  if (!mainCanvas) return nullptr;
  try { mainVideo = new VideoInfo{}; }
  catch (...) { obs_canvas_release(mainCanvas); mainCanvas = nullptr; throw; }
  obs_canvas_get_video_info(mainCanvas, mainVideo);
  return mainVideo;
}
inline int RemoveVideo(VideoInfo* canvas) {
  if (mainCanvas && obs_canvas_video_active(mainCanvas)) return OBS_VIDEO_CURRENTLY_ACTIVE;
  if (canvas != mainVideo) return OBS_VIDEO_INVALID_PARAM;
  delete mainVideo; mainVideo = nullptr;
  obs_canvas_release(mainCanvas); mainCanvas = nullptr;
  return OBS_VIDEO_SUCCESS;
}
inline void ReleaseVideos() {
  delete mainVideo; mainVideo = nullptr;
  obs_canvas_release(mainCanvas); mainCanvas = nullptr;
}
inline int ResetVideo(VideoInfo* info) {
  const int result = obs_reset_video(info);
  if (result == OBS_VIDEO_SUCCESS && mainVideo) *mainVideo = *info;
  return result;
}
inline int SetVideo(VideoInfo* canvas, VideoInfo* info) {
  if (canvas != mainVideo) Unsupported("OBS 33 cannot route a separate scene-item canvas");
  return ResetVideo(info);
}
inline bool GetVideoInfo(VideoInfo* info) {
  const bool result = obs_get_video_info(info);
  if (result && mainVideo) info->fps_type = mainVideo->fps_type;
  return result;
}
inline VideoInfo* RenderingCanvas() { return mainVideo; }
inline RenderingMode GetRenderingMode() { return OBS_MAIN_VIDEO_RENDERING; }
inline void SetRenderingMode(RenderingMode) {} // Independent visibility masks are rejected below.
inline void SetRenderingCanvas(VideoInfo* canvas) {
  if (canvas && canvas != mainVideo) Unsupported("OBS 33 supports only the main preview canvas");
}
inline bool MultipleRendering() { return false; }
inline ReplayMode GetReplayMode() { return replayMode; }
inline void SetReplayMode(ReplayMode value) { replayMode = value; }
inline video_t* VideoMix(VideoInfo* canvas, RenderingMode) {
  if (canvas != mainVideo || !mainCanvas) return nullptr;
  return obs_canvas_get_video(mainCanvas);
}
inline video_t* MixVideo(video_t* video) { return video; }
inline void EncoderVideo(obs_encoder_t* encoder, video_t* video) {
  // Upstream audio encoders accept only audio; the fork attaches a video mix too.
  if (obs_encoder_get_type(encoder) == OBS_ENCODER_VIDEO) obs_encoder_set_video(encoder, video);
}
inline VideoInfo* ItemCanvas(obs_sceneitem_t* item) {
  auto* scene = obs_sceneitem_get_scene(item);
  if (!scene) return nullptr;
  auto* canvas = obs_source_get_canvas(obs_scene_get_source(scene));
  const bool main = canvas && canvas == mainCanvas;
  obs_canvas_release(canvas);
  return main ? mainVideo : nullptr;
}
inline void ValidateSceneCanvas(obs_scene_t* scene, VideoInfo* canvas) {
  if (!canvas) return; // Releasing the bridge handle does not remove the upstream main canvas.
  auto* actual = obs_source_get_canvas(obs_scene_get_source(scene));
  const bool matches = canvas == mainVideo && actual == mainCanvas;
  obs_canvas_release(actual);
  if (!matches) Unsupported("OBS 33 cannot route scene items between canvases");
}
inline void SetItemCanvas(obs_sceneitem_t* item, VideoInfo* canvas) {
  if (!canvas) return; // Releasing the bridge handle does not remove the upstream main canvas.
  if (canvas != mainVideo || ItemCanvas(item) != mainVideo)
    Unsupported("OBS 33 cannot route scene items between canvases");
}
inline bool StreamVisible(obs_sceneitem_t*) { return true; }
inline bool RecordingVisible(obs_sceneitem_t*) { return true; }
inline void ValidateVisibility(bool stream, bool record) {
  if (!stream || !record) Unsupported("OBS 33 lacks independent stream/record scene-item visibility masks");
}
inline void SetStreamVisible(obs_sceneitem_t*, bool value) { ValidateVisibility(value, true); }
inline void SetRecordingVisible(obs_sceneitem_t*, bool value) { ValidateVisibility(true, value); }
inline void RenderTexture(VideoInfo* canvas, RenderingMode) {
  if (canvas && canvas != mainVideo) Unsupported("OBS 33 supports only the main preview canvas");
  auto* target = mainCanvas ? obs_canvas_get_ref(mainCanvas) : obs_get_main_canvas();
  obs_render_canvas_texture(target);
  obs_canvas_release(target);
}
inline char* Filename(const char* extension, bool space, const char* format, VideoInfo*) {
  return os_generate_formatted_filename(extension, space, format);
}
inline void GetItemInfo(const obs_sceneitem_t* item, obs_transform_info* info) { obs_sceneitem_get_info2(item, info); }
inline void SetItemInfo(obs_sceneitem_t* item, const obs_transform_info* info) { obs_sceneitem_set_info2(item, info); }
inline void OrderItems(obs_scene_t* scene, int64_t* ids, int count) {
  std::vector<obs_sceneitem_t*> order;
  // Fork inserts each requested ID at the head; upstream expects bottom-to-top order.
  for (int i = count - 1; i >= 0; --i) order.push_back(obs_scene_find_sceneitem_by_id(scene, ids[i]));
  if (!order.empty()) obs_scene_reorder_items(scene, order.data(), order.size()); // false also means unchanged.
}
inline void ValidateSourcePreview(obs_source_t* source) {
  if (obs_source_get_type(source) == OBS_SOURCE_TYPE_SCENE)
    Unsupported("Stock OBS 33 lacks silent backstage scene preview; source scene previews require a separate view adapter");
}
inline void ActivateBackstage(obs_source_t* source) { ValidateSourcePreview(source); }
inline void DeactivateBackstage(obs_source_t*) {}
#else
using VideoInfo = obs_video_info;
using RenderingMode = obs_video_rendering_mode;
using ReplayMode = decltype(obs_get_replay_buffer_rendering_mode());
inline constexpr auto OBS_MAIN_VIDEO_RENDERING = ::OBS_MAIN_VIDEO_RENDERING;
inline constexpr auto OBS_STREAMING_VIDEO_RENDERING = ::OBS_STREAMING_VIDEO_RENDERING;
inline constexpr auto OBS_RECORDING_VIDEO_RENDERING = ::OBS_RECORDING_VIDEO_RENDERING;
inline constexpr auto OBS_STREAMING_REPLAY_BUFFER_RENDERING = ::OBS_STREAMING_REPLAY_BUFFER_RENDERING;
inline constexpr auto OBS_RECORDING_REPLAY_BUFFER_RENDERING = ::OBS_RECORDING_REPLAY_BUFFER_RENDERING;
inline auto CreateVideo() { return obs_create_video_info(); }
inline auto RemoveVideo(VideoInfo* info) { return obs_remove_video_info(info); }
inline void ReleaseVideos() {} // Fork owns video infos until obs_shutdown.
inline auto ResetVideo(VideoInfo* info) { return obs_reset_video(info); }
inline auto SetVideo(VideoInfo* canvas, VideoInfo* info) { return obs_set_video_info(canvas, info); }
inline auto GetVideoInfo(VideoInfo* info) { return obs_get_video_info(info); }
inline auto RenderingCanvas() { return obs_get_video_rendering_canvas(); }
inline auto GetRenderingMode() { return obs_get_video_rendering_mode(); }
inline void SetRenderingMode(RenderingMode mode) { obs_set_video_rendering_mode(mode); }
inline void SetRenderingCanvas(VideoInfo* canvas) { obs_set_video_rendering_canvas(canvas); }
inline auto MultipleRendering() { return obs_get_multiple_rendering(); }
inline auto GetReplayMode() { return obs_get_replay_buffer_rendering_mode(); }
inline void SetReplayMode(ReplayMode mode) { obs_set_replay_buffer_rendering_mode(mode); }
inline auto VideoMix(VideoInfo* canvas, RenderingMode mode) { return obs_video_mix_get(canvas, mode); }
inline auto MixVideo(obs_core_video_mix_t* mix) { return obs_video_mix_get_video(mix); }
inline void EncoderVideo(obs_encoder_t* encoder, obs_core_video_mix_t* mix) { obs_encoder_set_video_mix(encoder, mix); }
inline auto ItemCanvas(obs_sceneitem_t* item) { return obs_sceneitem_get_canvas(item); }
inline void SetItemCanvas(obs_sceneitem_t* item, VideoInfo* canvas) { obs_sceneitem_set_canvas(item, canvas); }
inline auto StreamVisible(obs_sceneitem_t* item) { return obs_sceneitem_stream_visible(item); }
inline auto RecordingVisible(obs_sceneitem_t* item) { return obs_sceneitem_recording_visible(item); }
inline void ValidateVisibility(bool, bool) {}
inline void ValidateSceneCanvas(obs_scene_t*, VideoInfo*) {}
inline void GetItemInfo(const obs_sceneitem_t* item, obs_transform_info* info) { obs_sceneitem_get_info(item, info); }
inline void SetItemInfo(obs_sceneitem_t* item, const obs_transform_info* info) { obs_sceneitem_set_info(item, info); }
inline void OrderItems(obs_scene_t* scene, int64_t* ids, int count) { obs_scene_set_items_order(scene, ids, count); }
inline void ValidateSourcePreview(obs_source_t*) {}
inline void ActivateBackstage(obs_source_t* source) { obs_activate_scene_on_backstage(source); }
inline void DeactivateBackstage(obs_source_t* source) { obs_deactivate_scene_on_backstage(source); }
inline void SetStreamVisible(obs_sceneitem_t* item, bool value) { obs_sceneitem_set_stream_visible(item, value); }
inline void SetRecordingVisible(obs_sceneitem_t* item, bool value) { obs_sceneitem_set_recording_visible(item, value); }
inline void RenderTexture(VideoInfo* canvas, RenderingMode mode) { obs_render_texture(canvas, mode); }
inline char* Filename(const char* extension, bool space, const char* format, VideoInfo* canvas) {
  return os_generate_formatted_filename(extension, space, format, canvas);
}
#endif
}

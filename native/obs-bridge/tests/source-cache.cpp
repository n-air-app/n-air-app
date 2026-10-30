#include "source-cache.hpp"
#include <obs.h>
#include <util/platform.h>
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <iostream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>

using bridge_source_cache::SourceCache;
using bridge_source_cache::Failure;
using namespace std::chrono_literals;
namespace {
void Require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}
struct Data {
  obs_data_t* value = obs_data_create();
  ~Data() { obs_data_release(value); }
};
struct Source {
  obs_source_t* value;
  Source(const char* name, obs_data_t* settings, bool priv = false)
      : value(nullptr) {
    obs_data_t* independent = obs_data_create_from_json(obs_data_get_json_with_defaults(settings));
    Require(independent != nullptr, "Cannot clone source settings");
    value = priv ? obs_source_create_private("ffmpeg_source", name, independent)
                 : obs_source_create("ffmpeg_source", name, independent, nullptr);
    obs_data_release(independent);
    Require(value != nullptr, "Cannot create ffmpeg source");
  }
  ~Source() { obs_source_release(value); }
};
bool Caching(obs_source_t* source) {
  obs_data_t* data = obs_source_get_settings(source);
  const bool result = obs_data_get_bool(data, "caching");
  obs_data_release(data);
  return result;
}
void Idle(SourceCache& cache) { Require(cache.WaitForIdle(15s), "Cache did not settle (possible self-update recursion)"); }
void AwaitCaching(SourceCache& cache, obs_source_t* source, bool expected) {
  const auto deadline = std::chrono::steady_clock::now() + 15s;
  do {
    Idle(cache);
    if (Caching(source) == expected) return;
    std::this_thread::sleep_for(20ms);
  } while (std::chrono::steady_clock::now() < deadline);
  obs_data_t* settings = obs_source_get_settings(source);
  const std::string details = obs_data_get_json_with_defaults(settings);
  obs_data_release(settings);
  throw std::runtime_error("Source signal did not produce expected caching state: " + std::string(obs_source_get_name(source)) + ", cachedBytes=" + std::to_string(cache.CachedBytes()) + ", settings=" + details);
}
void Update(obs_source_t* source, const char* key, bool value) {
  Data data;
  obs_data_set_bool(data.value, key, value);
  obs_source_update(source, data.value);
}
void ExpectFailure(SourceCache& cache, const char* code) {
  bool failed = false;
  try { Idle(cache); }
  catch (const Failure& error) { Require(error.code == code, "Unexpected cache failure code"); failed = true; }
  Require(failed, "Expected asynchronous cache failure was hidden");
}

// Real libobs source/signal/proc machinery, with deterministic plugin responses.
// Separate process from the real-plugin mode to avoid replacing obs-ffmpeg.
struct Controlled {
  std::mutex mutex;
  int64_t frames = 2;
  bool malformed = false;
  bool haveVideo = true;
  int64_t format = VIDEO_FORMAT_RGBA;
  unsigned formatPolls = 0;
};
std::atomic<unsigned> destroyed{0};
const char* Name(void*) { return "Source cache contract probe"; }
void Info(void* value, calldata_t* call) {
  auto* state = static_cast<Controlled*>(value);
  std::lock_guard<std::mutex> lock(state->mutex);
  calldata_set_bool(call, "have_video", state->haveVideo);
  if (state->malformed) return;
  calldata_set_int(call, "pix_format", state->formatPolls ? VIDEO_FORMAT_NONE : state->format);
  if (state->formatPolls) --state->formatPolls;
  calldata_set_int(call, "width", 16);
  calldata_set_int(call, "height", 16);
  calldata_set_int(call, "num_frames", state->frames);
}
void Playing(void*, calldata_t* call) { calldata_set_bool(call, "playing", true); }
void* Create(obs_data_t* settings, obs_source_t* source) {
  auto state = std::make_unique<Controlled>();
  state->frames = obs_data_get_int(settings, "frames");
  state->malformed = obs_data_get_bool(settings, "malformed");
  state->haveVideo = !obs_data_get_bool(settings, "no_video");
  state->format = obs_data_get_int(settings, "format");
  state->formatPolls = static_cast<unsigned>(obs_data_get_int(settings, "format_polls"));
  auto* proc = obs_source_get_proc_handler(source);
  if (!obs_data_get_bool(settings, "missing_info"))
    proc_handler_add(proc, "void get_file_info(out bool have_video, out int pix_format, out int width, out int height, out int num_frames)", Info, state.get());
  if (!obs_data_get_bool(settings, "missing_playing"))
    proc_handler_add(proc, "void get_playing(out bool playing)", Playing, state.get());
  return state.release();
}
void Destroy(void* value) { delete static_cast<Controlled*>(value); ++destroyed; }
void Changed(void* value, obs_data_t* settings) {
  auto* state = static_cast<Controlled*>(value);
  std::lock_guard<std::mutex> lock(state->mutex);
  state->frames = obs_data_get_int(settings, "frames");
  state->malformed = obs_data_get_bool(settings, "malformed");
  state->haveVideo = !obs_data_get_bool(settings, "no_video");
  state->format = obs_data_get_int(settings, "format");
}
void RegisterProbe() {
  obs_source_info info{};
  info.id = "ffmpeg_source";
  info.type = OBS_SOURCE_TYPE_INPUT;
  // No video flag: contract updates must execute synchronously without a render loop.
  info.output_flags = 0;
  info.get_name = Name; info.create = Create; info.destroy = Destroy; info.update = Changed;
  obs_register_source(&info);
}
void Configure(Data& data, int64_t frames = 2) {
  obs_data_set_bool(data.value, "looping", true);
  obs_data_set_bool(data.value, "is_local_file", true);
  obs_data_set_bool(data.value, "close_when_inactive", true);
  obs_data_set_int(data.value, "frames", frames);
  obs_data_set_int(data.value, "format", VIDEO_FORMAT_RGBA);
}
void InitVideo(const std::filesystem::path& runtime) {
  const auto libobsData = (runtime / "data" / "libobs").generic_u8string() + '/';
  obs_add_data_path(libobsData.c_str());
  obs_video_info video{};
  video.graphics_module = "libobs-d3d11.dll";
  video.fps_num = 30; video.fps_den = 1;
  video.base_width = video.output_width = 32; video.base_height = video.output_height = 32;
  video.output_format = VIDEO_FORMAT_NV12; video.colorspace = VIDEO_CS_709;
  video.range = VIDEO_RANGE_PARTIAL; video.gpu_conversion = true; video.scale_type = OBS_SCALE_BICUBIC;
  Require(obs_reset_video(&video) == OBS_VIDEO_SUCCESS, "Cannot initialize fixed libobs D3D11 video");
}
void Contracts(const std::filesystem::path& runtime) {
  InitVideo(runtime);
  RegisterProbe();
  std::atomic<unsigned> reports{0};
  SourceCache cache([&](const Failure&) { ++reports; });
  Require(cache.Budget() == std::min<uint64_t>(2004800000ULL, os_get_sys_total_size() / 2), "Incorrect fixed OSN budget");
  Data data; Configure(data);
  Source first("contract first", data.value);
  cache.Register(first.value); Idle(cache);
  Require(!Caching(first.value) && cache.CachedBytes() == 0, "Hidden close-when-inactive source was cached");
  obs_source_inc_showing(first.value); AwaitCaching(cache, first.value, true);
  Require(Caching(first.value) && cache.CachedBytes() == 2048, "Show did not cache metadata size");
  obs_source_dec_showing(first.value); AwaitCaching(cache, first.value, false);
  Require(!Caching(first.value) && cache.CachedBytes() == 0, "Hide did not release budget");
  Update(first.value, "close_when_inactive", false); Idle(cache);
  Require(Caching(first.value), "Hidden persistent source was not cached after update signal");
  cache.Reevaluate(false); Idle(cache);
  Require(!Caching(first.value) && cache.CachedBytes() == 0, "Disable did not clear cache");
  cache.Reevaluate(true); Idle(cache);
  Require(Caching(first.value), "Enable did not restore cache");
  Update(first.value, "looping", false); Idle(cache);
  Require(!Caching(first.value), "Non-looping source cached");
  Update(first.value, "looping", true); cache.NotifyChanged(first.value); Idle(cache);
  Update(first.value, "is_local_file", false); Idle(cache);
  Require(!Caching(first.value), "Remote source cached");
  Update(first.value, "is_local_file", true); Idle(cache);
  Require(Caching(first.value), "Local update did not restore caching");
  obs_source_set_name(first.value, "renamed contract source");
  cache.Register(first.value); Idle(cache);
  Require(cache.CachedBytes() == 2048, "Duplicate register/rename double-charged budget");
  obs_source_remove(first.value); AwaitCaching(cache, first.value, false);
  Require(!Caching(first.value) && cache.CachedBytes() == 0, "Remove signal did not unregister cache");
  cache.Unregister(first.value);

  Data large; Configure(large, static_cast<int64_t>(cache.Budget() * 3 / 5 / 1024));
  obs_data_set_bool(large.value, "close_when_inactive", false);
  Source second("budget second", large.value, true), third("budget third", large.value, true);
  cache.Register(second.value); Idle(cache);
  cache.Register(third.value); Idle(cache);
  const uint64_t size = static_cast<uint64_t>(obs_data_get_int(large.value, "frames")) * 1024;
  Require(Caching(second.value) && !Caching(third.value) && cache.CachedBytes() == size, "Aggregate budget was exceeded");
  cache.Unregister(second.value); Idle(cache);
  Require(!Caching(second.value) && Caching(third.value) && cache.CachedBytes() == size, "Released budget did not promote eligible source");
  cache.Unregister(third.value); Idle(cache);
  Data oversized; Configure(oversized, static_cast<int64_t>(cache.Budget() / 1024 + 1));
  obs_data_set_bool(oversized.value, "close_when_inactive", false);
  Source overBudget("over budget", oversized.value, true);
  cache.Register(overBudget.value); Idle(cache);
  Require(!Caching(overBudget.value) && cache.CachedBytes() == 0, "Oversized media was cached");
  cache.Unregister(overBudget.value); Idle(cache);
  Data audioOnly; Configure(audioOnly);
  obs_data_set_bool(audioOnly.value, "close_when_inactive", false);
  obs_data_set_bool(audioOnly.value, "no_video", true);
  Source noVideo("audio only", audioOnly.value, true);
  cache.Register(noVideo.value); Idle(cache);
  Require(!Caching(noVideo.value) && cache.CachedBytes() == 0, "Audio-only source consumed video cache");
  cache.Unregister(noVideo.value); Idle(cache);
  Data delayedFormat; Configure(delayedFormat);
  obs_data_set_bool(delayedFormat.value, "close_when_inactive", false);
  obs_data_set_int(delayedFormat.value, "format", VIDEO_FORMAT_I420);
  obs_data_set_int(delayedFormat.value, "format_polls", 2);
  Source decoding("format pending first decode", delayedFormat.value, true);
  cache.Register(decoding.value); Idle(cache);
  Require(Caching(decoding.value) && cache.CachedBytes() == 768, "Undecoded OBS format did not retry and cache I420");
  cache.Unregister(decoding.value); Idle(cache);
  obs_data_set_int(delayedFormat.value, "format", VIDEO_FORMAT_NONE);
  obs_data_set_int(delayedFormat.value, "format_polls", 0);
  Source neverDecoded("format never decoded", delayedFormat.value, true);
  cache.Register(neverDecoded.value); ExpectFailure(cache, "source_cache_metadata_timeout");
  Require(!Caching(neverDecoded.value) && cache.CachedBytes() == 0, "Unknown decoded format was cached");
  cache.Unregister(neverDecoded.value); Idle(cache);
  Data badFormat; Configure(badFormat);
  obs_data_set_bool(badFormat.value, "close_when_inactive", false);
  obs_data_set_int(badFormat.value, "format", -1);
  Source unsupported("unsupported format", badFormat.value, true);
  cache.Register(unsupported.value); ExpectFailure(cache, "source_cache_format_unsupported");
  cache.Unregister(unsupported.value); Idle(cache);
  obs_data_set_int(badFormat.value, "format", VIDEO_FORMAT_RGBA);
  obs_data_set_int(badFormat.value, "frames", INT64_MAX);
  Source overflow("overflow metadata", badFormat.value, true);
  cache.Register(overflow.value); ExpectFailure(cache, "source_cache_metadata_failed");
  cache.Unregister(overflow.value); Idle(cache);

  Data failure; Configure(failure); obs_data_set_bool(failure.value, "close_when_inactive", false);
  obs_data_set_bool(failure.value, "missing_info", true);
  Source missing("missing info", failure.value, true);
  cache.Register(missing.value); ExpectFailure(cache, "source_cache_proc_failed");
  Require(reports.load() > 0 && !Caching(missing.value), "Missing proc was not reported/fail-closed");
  cache.Unregister(missing.value); Idle(cache);
  obs_data_set_bool(failure.value, "missing_info", false);
  obs_data_set_bool(failure.value, "missing_playing", true);
  Source noPlaying("missing playing", failure.value, true);
  cache.Register(noPlaying.value); ExpectFailure(cache, "source_cache_proc_failed");
  cache.Unregister(noPlaying.value); Idle(cache);
  obs_data_set_bool(failure.value, "missing_playing", false);
  Source broken("callback metadata", failure.value, true);
  cache.Register(broken.value); Idle(cache);
  const unsigned before = reports.load();
  Update(broken.value, "malformed", true); // No manual NotifyChanged: signal schedules failing work.
  ExpectFailure(cache, "source_cache_metadata_failed");
  Require(reports.load() > before && !Caching(broken.value), "Signal-triggered error was not reported");
  cache.Unregister(broken.value); Idle(cache);

  Source shutdown("shutdown source", large.value, true);
  cache.Register(shutdown.value); Idle(cache);
  Require(Caching(shutdown.value), "Shutdown precondition not cached");
  cache.Shutdown(); cache.Shutdown();
  Require(!Caching(shutdown.value) && cache.CachedBytes() == 0, "Shutdown did not disable/release cache");
  Update(shutdown.value, "looping", false); // Disconnected callback must not touch stopped manager.
  Require(cache.TakeFailures().empty(), "Unexpected shutdown/callback failure");
  Data pending; Configure(pending, 0);
  obs_data_set_bool(pending.value, "close_when_inactive", false);
  obs_weak_source_t* weak = nullptr;
  const auto destroyedBefore = destroyed.load();
  SourceCache pendingCache;
  {
    Source retained("pending lifecycle", pending.value, true);
    weak = obs_source_get_weak_source(retained.value);
    pendingCache.Register(retained.value);
  }
  obs_source_t* held = obs_weak_source_get_source(weak);
  Require(held != nullptr, "Cache did not retain source lifetime");
  obs_source_release(held);
  const auto begin = std::chrono::steady_clock::now();
  pendingCache.Shutdown();
  Require(std::chrono::steady_clock::now() - begin < 2s, "Shutdown did not cancel metadata polls promptly");
  const auto deadline = std::chrono::steady_clock::now() + 5s;
  while ((!obs_weak_source_expired(weak) || destroyed.load() <= destroyedBefore) && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(10ms);
  const bool expired = obs_weak_source_expired(weak);
  obs_weak_source_release(weak);
  Require(expired && destroyed.load() > destroyedBefore, "Shutdown leaked retained source reference");
  Require(pendingCache.TakeFailures().empty(), "Cancelled polling produced failure");
  std::cout << "PASS contracts: eligibility, budget, metadata, signals, failures, recursion, shutdown\n";
}
void Generate(const std::filesystem::path& runtime, const std::filesystem::path& media) {
  std::wstring command = L"\"" + (runtime / "ffmpeg.exe").wstring() + L"\" -nostdin -hide_banner -loglevel error -f lavfi -i color=c=red:s=32x32:r=10 -t 1 -c:v mpeg4 -pix_fmt yuv420p -y \"" + media.wstring() + L"\"";
  STARTUPINFOW startup{}; startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  Require(CreateProcessW(nullptr, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &startup, &process) != FALSE, "Cannot generate local media fixture");
  const DWORD waited = WaitForSingleObject(process.hProcess, 30000);
  DWORD exitCode = 1;
  if (waited != WAIT_OBJECT_0) { TerminateProcess(process.hProcess, 1); WaitForSingleObject(process.hProcess, 5000); }
  GetExitCodeProcess(process.hProcess, &exitCode);
  CloseHandle(process.hThread); CloseHandle(process.hProcess);
  Require(waited == WAIT_OBJECT_0 && exitCode == 0, "ffmpeg fixture generation failed");
}
void RealPlugin(const std::filesystem::path& runtime, const std::filesystem::path& directory) {
  obs_module_t* module = nullptr;
  const auto binary = (runtime / "obs-plugins" / "64bit" / "obs-ffmpeg.dll").u8string();
  const auto dataPath = (runtime / "data" / "obs-plugins" / "obs-ffmpeg").u8string();
  Require(obs_open_module(&module, binary.c_str(), dataPath.c_str()) == MODULE_SUCCESS && obs_init_module(module), "Cannot load fixed obs-ffmpeg plugin");
  obs_post_load_modules();
  obs_audio_info audio{}; audio.samples_per_sec = 48000; audio.speakers = SPEAKERS_STEREO;
  Require(obs_reset_audio(&audio), "Cannot initialize audio");
  InitVideo(runtime);
  const auto media = directory / "cache-test.mp4";
  Generate(runtime, media);
  Data data; Configure(data);
  obs_data_set_bool(data.value, "restart_on_activate", false);
  const auto filename = media.u8string(); obs_data_set_string(data.value, "local_file", filename.c_str());
  Source source("real cache media", data.value);
  SourceCache cache;
  // Register before activation/decoding, as the product does for newly added media.
  cache.Register(source.value);
  // Showing alone is AUX_VIEW; this plugin opens close_when_inactive media on MAIN_VIEW.
  obs_source_inc_active(source.value);
  AwaitCaching(cache, source.value, true);
  Require(Caching(source.value) && cache.CachedBytes() > 0 && cache.CachedBytes() < cache.Budget(), "Real ffmpeg plugin did not cache local looping video");
  calldata_t info{};
  auto* proc = obs_source_get_proc_handler(source.value);
  Require(proc_handler_call(proc, "get_file_info", &info), "Real file info proc failed");
  Require(calldata_int(&info, "pix_format") == VIDEO_FORMAT_I420, "Real file info did not return the decoded OBS I420 format");
  const uint64_t expected = static_cast<uint64_t>(calldata_int(&info, "width")) * static_cast<uint64_t>(calldata_int(&info, "height")) * static_cast<uint64_t>(calldata_int(&info, "num_frames")) * 3 / 2;
  calldata_free(&info);
  Require(cache.CachedBytes() == expected && expected > 0, "Real I420 metadata accounting differs from fixed OSN");
  std::this_thread::sleep_for(300ms);
  Idle(cache);
  Require(Caching(source.value) && cache.CachedBytes() == expected, "Deferred self-update reset cached media or double-charged budget");
  obs_source_dec_active(source.value); AwaitCaching(cache, source.value, false);
  Require(!Caching(source.value) && cache.CachedBytes() == 0, "Real hide did not disable caching");
  Update(source.value, "close_when_inactive", false); AwaitCaching(cache, source.value, true);
  Require(Caching(source.value), "Real update signal did not restore caching");
  cache.Reevaluate(false); Idle(cache); Require(!Caching(source.value), "Real global disable failed");
  cache.Reevaluate(true); Idle(cache); Require(Caching(source.value), "Real global enable failed");
  obs_source_remove(source.value); AwaitCaching(cache, source.value, false); Require(cache.CachedBytes() == 0, "Real remove did not clear budget");
  cache.Shutdown(); Require(cache.TakeFailures().empty(), "Real shutdown failed");
  std::cout << "PASS fixed obs-ffmpeg: metadata, playback, visibility, update, enable/disable, remove\n";
}
}
int main(int argc, char** argv) {
  if (argc != 3) { std::cerr << "Usage: source_cache_test <contracts|plugin> <fixed-runtime>\n"; return 2; }
  const auto runtime = std::filesystem::absolute(std::filesystem::u8path(argv[2]));
  const auto directory = std::filesystem::current_path() / (".source-cache-test-" + std::to_string(GetCurrentProcessId()));
  bool started = false;
  int result = 0;
  try {
    std::filesystem::create_directory(directory);
    const auto config = directory.u8string();
    Require(obs_startup("en-US", config.c_str(), nullptr), "Cannot start libobs"); started = true;
    if (std::string(argv[1]) == "contracts") Contracts(runtime);
    else if (std::string(argv[1]) == "plugin") RealPlugin(runtime, directory);
    else throw std::runtime_error("Unknown test mode");
  } catch (const std::exception& error) { std::cerr << "FAIL: " << error.what() << '\n'; result = 1; }
  if (started) obs_shutdown();
  std::error_code error;
  std::filesystem::remove_all(directory, error);
  if (error) { std::cerr << "FAIL cleanup: " << error.message() << '\n'; result = 1; }
  return result;
}

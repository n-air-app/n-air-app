#include "source-events.hpp"
#include <obs.h>
#include <util/base.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

using namespace std::chrono_literals;
namespace {
void Require(bool condition, const char* message) { if (!condition) throw std::runtime_error(message); }
struct Probe { std::atomic<uint32_t> width{32}, height{18}; };
std::atomic<unsigned> destroyed{0};
const char* Name(void*) { return "Source events probe"; }
void* Create(obs_data_t*, obs_source_t*) { return new Probe; }
void Destroy(void* data) { delete static_cast<Probe*>(data); ++destroyed; }
uint32_t Width(void* data) { return static_cast<Probe*>(data)->width.load(); }
uint32_t Height(void* data) { return static_cast<Probe*>(data)->height.load(); }
void RegisterProbe(const char* id, obs_source_type type, uint32_t flags) {
  obs_source_info info{};
  info.id = id; info.type = type; info.output_flags = flags;
  info.get_name = Name; info.create = Create; info.destroy = Destroy;
  info.get_width = Width; info.get_height = Height;
  obs_register_source(&info);
}
}
int main() {
  try {
    base_set_log_handler([](int, const char*, va_list, void*) {}, nullptr);
    Require(obs_startup("en-US", nullptr, nullptr), "Cannot initialize libobs");
    RegisterProbe("events-video", OBS_SOURCE_TYPE_INPUT, OBS_SOURCE_VIDEO);
    RegisterProbe("events-audio", OBS_SOURCE_TYPE_INPUT, OBS_SOURCE_AUDIO);
    RegisterProbe("events-filter", OBS_SOURCE_TYPE_FILTER, OBS_SOURCE_VIDEO);
    std::mutex mutex;
    std::condition_variable changed;
    std::vector<SourceEvents::Json> batches;
    {
      SourceEvents events("source-events-test", [&](const SourceEvents::Json& value) {
        std::lock_guard<std::mutex> lock(mutex);
        batches.push_back(value);
        changed.notify_all();
        return true;
      });
      auto count = [&] { std::lock_guard<std::mutex> lock(mutex); return batches.size(); };
      auto await = [&](size_t expected) {
        std::unique_lock<std::mutex> lock(mutex);
        Require(changed.wait_for(lock, 3s, [&] { return batches.size() >= expected; }), "Source event was not delivered");
        return batches.back();
      };
      auto* first = obs_source_create("events-video", "first", nullptr, nullptr);
      auto* second = obs_source_create("events-video", "second", nullptr, nullptr);
      auto* audio = obs_source_create("events-audio", "audio", nullptr, nullptr);
      auto* filter = obs_source_create("events-filter", "filter", nullptr, nullptr);
      auto* scene = obs_scene_create("scene");
      Require(first && second && audio && filter && scene, "Cannot create sources");
      Require(count() == 0, "Unregistered callback delivered events");
      events.Subscribe("1");
      const auto initial = await(1);
      Require(initial["version"] == 1 && initial["event"] == "source" && initial["session"] == "source-events-test", "Invalid envelope");
      Require(initial["value"]["generation"] == "1" && initial["value"]["sources"].size() == 2, "Inputs were not batched or non-inputs were included");
      for (const auto& info : initial["value"]["sources"]) {
        Require(info.size() == 4 && info["width"] == 32 && info["height"] == 18 && info["flags"] == OBS_SOURCE_VIDEO, "Invalid OSN callback shape");
      }
      std::this_thread::sleep_for(120ms);
      Require(count() == 1, "Unchanged dimensions generated events");
      obs_source_set_name(first, "renamed");
      obs_source_set_muted(first, true);
      obs_source_set_enabled(first, false);
      obs_source_set_flags(first, 8);
      std::this_thread::sleep_for(120ms);
      Require(count() == 1, "Non-dimensional changes generated non-OSN events");
      auto* probe = static_cast<Probe*>(obs_obj_get_data(first));
      probe->width = 64; probe->height = 36;
      const auto update = await(2)["value"]["sources"];
      Require(update.size() == 1 && update[0]["name"] == "renamed" && update[0]["width"] == 64 && update[0]["height"] == 36, "Polling missed an asynchronous dimension change or rename");
      events.Unsubscribe();
      probe->width = 128;
      std::this_thread::sleep_for(120ms);
      Require(count() == 2, "Unsubscribed callback delivered events");
      events.Subscribe("2");
      Require(await(3)["value"]["generation"] == "2", "New registration did not carry generation");
      events.Unsubscribe();
      obs_source_remove(first);
      obs_source_release(first);
      obs_source_release(second);
      obs_source_release(audio);
      obs_source_release(filter);
      obs_scene_release(scene);
      const auto destroyDeadline = std::chrono::steady_clock::now() + 3s;
      while (destroyed != 4 && std::chrono::steady_clock::now() < destroyDeadline) {
        obs_wait_for_destroy_queue();
        std::this_thread::sleep_for(10ms);
      }
      Require(destroyed == 4, "Callback tracking retained source lifetime");
      events.Subscribe("3");
      std::this_thread::sleep_for(120ms);
      Require(count() == 3, "Destroyed source produced events");
      auto* privateSource = obs_source_create_private("events-video", "private", nullptr);
      events.Register(privateSource);
      events.Register(privateSource);
      Require(await(4)["value"]["sources"].size() == 1, "Private source registration was missed or duplicated");
      events.Stop();
      events.Stop();
      obs_source_release(privateSource);
      const auto privateDeadline = std::chrono::steady_clock::now() + 3s;
      while (destroyed != 5 && std::chrono::steady_clock::now() < privateDeadline) {
        obs_wait_for_destroy_queue();
        std::this_thread::sleep_for(10ms);
      }
      Require(destroyed == 5, "Stop retained private source");
    }
    obs_shutdown();
    std::cout << "source-events contracts passed\n";
    return 0;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    if (obs_initialized()) obs_shutdown();
    return 1;
  }
}

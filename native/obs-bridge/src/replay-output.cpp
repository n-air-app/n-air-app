#include "replay-output.hpp"
#include <obs.h>
#include <util/platform.h>
#include <util/bmem.h>
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavcodec/codec_desc.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/opt.h>
}
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <deque>
#include <filesystem>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>
#include <string>
#include <stdexcept>
#include <cstring>

namespace {
struct Packet {
  encoder_packet value{};
  explicit Packet(encoder_packet &packet) { obs_encoder_packet_ref(&value, &packet); }
  ~Packet() { obs_encoder_packet_release(&value); }
};
using Packets = std::vector<std::shared_ptr<Packet>>;
struct Replay {
  obs_output_t *output;
  std::mutex mutex;
  std::deque<std::shared_ptr<Packet>> packets;
  uint64_t bytes = 0;
  int64_t maxTime = 0;
  uint64_t maxBytes = 0;
  uint64_t stopAt = 0;
  bool stopping = false;
  bool requested = false;
  std::atomic<bool> active{false};
  std::atomic<uint64_t> submittedBytes{0};
  bool writing = false;
  std::string lastFile;
  std::thread worker;
  std::chrono::steady_clock::time_point deadline;

  explicit Replay(obs_output_t *output) : output(output) {}
  ~Replay() {
    if (worker.joinable())
      worker.join();
  }
  void Signal(const char *name, int code = 0) {
    calldata_t data;
    calldata_init(&data);
    calldata_set_int(&data, "code", code);
    signal_handler_signal(obs_output_get_signal_handler(output), name, &data);
    calldata_free(&data);
  }
  std::string Filename() {
    obs_data_t *settings = obs_output_get_settings(output);
    const std::string directory = obs_data_get_string(settings, "directory");
    const std::string extension = obs_data_get_string(settings, "extension");
    const std::string format = obs_data_get_string(settings, "format");
    char *name = os_generate_formatted_filename(extension.c_str(), obs_data_get_bool(settings, "allow_spaces"), format.c_str());
    const bool overwrite = obs_data_get_bool(settings, "allow_overwrite");
    obs_data_release(settings);
    std::unique_ptr<char, decltype(&bfree)> owned(name, bfree);
    if (!name)
      throw std::runtime_error("Cannot generate replay filename");
    const auto relative = std::filesystem::u8path(name);
    if (relative.is_absolute() || relative.has_parent_path())
      throw std::runtime_error("Invalid replay filename");
    auto file = std::filesystem::u8path(directory) / relative;
    const auto original = file;
    for (unsigned n = 2; !overwrite && std::filesystem::exists(file); ++n)
      file = original.parent_path() / std::filesystem::u8path(original.stem().u8string() + " (" + std::to_string(n) + ")" + original.extension().u8string());
    return file.u8string();
  }
  static int Interrupt(void *context) {
    return std::chrono::steady_clock::now() >= static_cast<Replay *>(context)->deadline;
  }
  static AVCodecID Codec(obs_encoder_t *encoder) {
    const auto *descriptor = avcodec_descriptor_get_by_name(obs_encoder_get_codec(encoder));
    if (!descriptor)
      throw std::runtime_error("Unsupported replay codec");
    return descriptor->id;
  }
  static void Extra(AVCodecParameters *params, obs_encoder_t *encoder) {
    uint8_t *data = nullptr;
    size_t size = 0;
    if (obs_encoder_get_extra_data(encoder, &data, &size) && size) {
      params->extradata = static_cast<uint8_t *>(av_mallocz(size + AV_INPUT_BUFFER_PADDING_SIZE));
      if (!params->extradata)
        throw std::bad_alloc();
      memcpy(params->extradata, data, size);
      params->extradata_size = static_cast<int>(size);
    }
  }
  bool Mux(const Packets &snapshot, const std::string &path) {
    AVFormatContext *format = nullptr;
    if (avformat_alloc_output_context2(&format, nullptr, nullptr, path.c_str()) < 0 || !format)
      return false;
    bool success = false;
    bool fileOpened = false;
    try {
      deadline = std::chrono::steady_clock::now() + std::chrono::seconds(35);
      format->interrupt_callback = {Interrupt, this};
      auto *video = obs_output_get_video_encoder(output);
      auto *stream = avformat_new_stream(format, nullptr);
      if (!stream)
        throw std::bad_alloc();
      auto *params = stream->codecpar;
      params->codec_type = AVMEDIA_TYPE_VIDEO;
      params->codec_id = Codec(video);
      params->width = static_cast<int>(obs_encoder_get_width(video));
      params->height = static_cast<int>(obs_encoder_get_height(video));
      video_output_info info = *video_output_get_info(obs_encoder_video(video));
      stream->time_base = {static_cast<int>(info.fps_den), static_cast<int>(info.fps_num)};
      stream->avg_frame_rate = {static_cast<int>(info.fps_num), static_cast<int>(info.fps_den)};
      params->color_range = info.range == VIDEO_RANGE_FULL ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG;
      params->color_primaries = info.colorspace == VIDEO_CS_601 ? AVCOL_PRI_SMPTE170M : AVCOL_PRI_BT709;
      params->color_trc = info.colorspace == VIDEO_CS_SRGB ? AVCOL_TRC_IEC61966_2_1 : AVCOL_TRC_BT709;
      params->color_space = info.colorspace == VIDEO_CS_601 ? AVCOL_SPC_SMPTE170M : AVCOL_SPC_BT709;
      if (info.colorspace == VIDEO_CS_2100_PQ || info.colorspace == VIDEO_CS_2100_HLG) {
        params->color_primaries = AVCOL_PRI_BT2020;
        params->color_space = AVCOL_SPC_BT2020_NCL;
        params->color_trc = info.colorspace == VIDEO_CS_2100_PQ ? AVCOL_TRC_SMPTE2084 : AVCOL_TRC_ARIB_STD_B67;
      }
      params->chroma_location = AVCHROMA_LOC_LEFT;
      Extra(params, video);
      std::array<int, MAX_AUDIO_MIXES> audioStreams{};
      audioStreams.fill(-1);
      for (size_t track = 0; track < MAX_AUDIO_MIXES; ++track) {
        auto *encoder = obs_output_get_audio_encoder(output, track);
        if (!encoder)
          break;
        auto *audio = avformat_new_stream(format, nullptr);
        if (!audio)
          throw std::bad_alloc();
        audioStreams[track] = audio->index;
        audio->time_base = {1, static_cast<int>(obs_encoder_get_sample_rate(encoder))};
        audio->codecpar->codec_type = AVMEDIA_TYPE_AUDIO;
        audio->codecpar->codec_id = Codec(encoder);
        audio->codecpar->sample_rate = audio->time_base.den;
        audio->codecpar->frame_size = static_cast<int>(obs_encoder_get_frame_size(encoder));
        const auto *audioInfo = audio_output_get_info(obs_encoder_audio(encoder));
        av_channel_layout_default(&audio->codecpar->ch_layout, static_cast<int>(get_audio_channels(audioInfo->speakers)));
        if (audioInfo->speakers == SPEAKERS_4POINT1) {
          av_channel_layout_uninit(&audio->codecpar->ch_layout);
          av_channel_layout_from_mask(&audio->codecpar->ch_layout, AV_CH_LAYOUT_4POINT1);
        }
        av_dict_set(&audio->metadata, "title", obs_encoder_get_name(encoder), 0);
        Extra(audio->codecpar, encoder);
      }
      obs_data_t *settings = obs_output_get_settings(output);
      const std::string options = obs_data_get_string(settings, "muxer_settings");
      obs_data_release(settings);
      AVDictionary *dict = nullptr;
      if (!options.empty())
        av_dict_parse_string(&dict, options.c_str(), "=", " ", 0);
      const int opened = avio_open2(&format->pb, path.c_str(), AVIO_FLAG_WRITE, &format->interrupt_callback, nullptr);
      fileOpened = opened >= 0;
      const int header = fileOpened ? avformat_write_header(format, &dict) : opened;
      av_dict_free(&dict);
      if (header < 0)
        throw std::runtime_error("Cannot open replay file");
      const auto &first = snapshot.front()->value;
      const AVRational firstTimebase{first.timebase_num, first.timebase_den};
      const int64_t originUsec = av_rescale_q(first.pts, firstTimebase, AV_TIME_BASE_Q);
      Packets sorted = snapshot;
      std::stable_sort(sorted.begin(), sorted.end(), [](const auto &a, const auto &b) {
        return av_compare_ts(a->value.dts, {a->value.timebase_num, a->value.timebase_den},
                             b->value.dts, {b->value.timebase_num, b->value.timebase_den}) < 0;
      });
      for (const auto &packet : sorted) {
        const auto &value = packet->value;
        const int index = value.type == OBS_ENCODER_VIDEO ? 0 : audioStreams.at(value.track_idx);
        if (index < 0)
          continue;
        const AVRational timebase{value.timebase_num, value.timebase_den};
        const int64_t offset = av_rescale_q(originUsec, AV_TIME_BASE_Q, timebase);
        if (value.type == OBS_ENCODER_AUDIO && value.pts < offset)
          continue;
        AVPacket *encoded = av_packet_alloc();
        if (!encoded)
          throw std::bad_alloc();
        std::unique_ptr<AVPacket, void (*)(AVPacket *)> owned(encoded, [](AVPacket *p) { av_packet_free(&p); });
        if (av_new_packet(encoded, static_cast<int>(value.size)) < 0)
          throw std::bad_alloc();
        memcpy(encoded->data, value.data, value.size);
        encoded->stream_index = index;
        encoded->pts = value.pts - offset;
        encoded->dts = value.dts - offset;
        encoded->duration = value.type == OBS_ENCODER_VIDEO ? 1 : format->streams[index]->codecpar->frame_size;
        if (value.keyframe)
          encoded->flags |= AV_PKT_FLAG_KEY;
        av_packet_rescale_ts(encoded, {value.timebase_num, value.timebase_den}, format->streams[index]->time_base);
        if (av_interleaved_write_frame(format, encoded) < 0)
          throw std::runtime_error("Replay write failed");
      }
      success = av_write_trailer(format) >= 0;
    } catch (...) {
      success = false;
    }
    if (format->pb && avio_closep(&format->pb) < 0)
      success = false;
    avformat_free_context(format);
    if (!success && fileOpened) {
      std::error_code error;
      std::filesystem::remove(std::filesystem::u8path(path), error);
    }
    return success;
  }
  void Save(Packets snapshot) noexcept {
    std::string path;
    bool success = false;
    try {
      path = Filename();
      success = Mux(snapshot, path);
    } catch (...) {
    }
    snapshot.clear();
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (success)
        lastFile = path;
      writing = false;
    }
    Signal(success ? "wrote" : "writing_error", success ? 0 : OBS_OUTPUT_ERROR);
  }
  void Data(encoder_packet *packet) {
    bool end = false;
    Packets snapshot;
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (!active)
        return;
      if (!packet || (stopping && static_cast<uint64_t>(packet->sys_dts_usec) >= stopAt)) {
        active = false;
        packets.clear();
        bytes = 0;
        requested = false;
        end = true;
      } else {
        if (packets.empty() && !(packet->type == OBS_ENCODER_VIDEO && packet->keyframe))
          return;
        auto owned = std::make_shared<Packet>(*packet);
        packets.push_back(std::move(owned));
        bytes += packet->size;
        submittedBytes.fetch_add(packet->size);
        while (packets.size() > 1 && ((maxBytes && bytes > maxBytes) || packet->dts_usec - packets.front()->value.dts_usec > maxTime)) {
          auto next = std::find_if(std::next(packets.begin()), packets.end(), [](const auto &p) { return p->value.type == OBS_ENCODER_VIDEO && p->value.keyframe; });
          if (next == packets.end())
            break;
          const auto count = std::distance(packets.begin(), next);
          for (std::ptrdiff_t i = 0; i < count; ++i) {
            bytes -= packets.front()->value.size;
            packets.pop_front();
          }
        }
        if (requested && !writing) {
          snapshot.assign(packets.begin(), packets.end());
          requested = false;
          writing = true;
        }
      }
    }
    if (end) {
      if (!packet)
        obs_output_signal_stop(output, OBS_OUTPUT_ENCODE_ERROR);
      else
        obs_output_end_data_capture(output);
    } else if (!snapshot.empty()) {
      if (worker.joinable())
        worker.join();
      Signal("writing");
      try {
        worker = std::thread([this, snapshot = std::move(snapshot)]() mutable { Save(std::move(snapshot)); });
      } catch (...) {
        {
          std::lock_guard<std::mutex> lock(mutex);
          writing = false;
        }
        Signal("writing_error", OBS_OUTPUT_ERROR);
      }
    }
  }
};
const char *Name(void *) { return "N Air Replay Buffer"; }
void *Create(obs_data_t *, obs_output_t *output) {
  auto *replay = new Replay(output);
  auto *signals = obs_output_get_signal_handler(output);
  for (const char *name : {"void writing()", "void wrote()", "void writing_error(int code)"})
    signal_handler_add(signals, name);
  auto *procedures = obs_output_get_proc_handler(output);
  proc_handler_add(procedures, "void save()", [](void *data, calldata_t *) {
    auto& replay = *static_cast<Replay*>(data);
    std::lock_guard<std::mutex> lock(replay.mutex);
    if (replay.active && !replay.writing && !obs_encoder_paused(obs_output_get_video_encoder(replay.output))) replay.requested = true; }, replay);
  proc_handler_add(procedures, "void get_last_file(out string path)", [](void *data, calldata_t *result) {
    auto& replay = *static_cast<Replay*>(data);
    std::lock_guard<std::mutex> lock(replay.mutex);
    if (!replay.writing) calldata_set_string(result, "path", replay.lastFile.c_str()); }, replay);
  return replay;
}
bool Start(void *data) {
  auto &replay = *static_cast<Replay *>(data);
  if (!obs_output_can_begin_data_capture(replay.output, 0) || !obs_output_initialize_encoders(replay.output, 0))
    return false;
  obs_data_t *settings = obs_output_get_settings(replay.output);
  {
    std::lock_guard<std::mutex> lock(replay.mutex);
    replay.maxTime = obs_data_get_int(settings, "max_time_sec") * 1000000;
    replay.maxBytes = obs_data_get_int(settings, "max_size_mb") * 1024 * 1024;
    replay.stopping = false;
    replay.requested = false;
    replay.active = true;
    replay.submittedBytes = 0;
  }
  obs_data_release(settings);
  if (obs_output_begin_data_capture(replay.output, 0))
    return true;
  replay.active = false;
  return false;
}
void Stop(void *data, uint64_t timestamp) {
  auto &replay = *static_cast<Replay *>(data);
  if (timestamp) {
    std::lock_guard<std::mutex> lock(replay.mutex);
    replay.stopping = true;
    replay.stopAt = timestamp / 1000;
  } else {
    {
      std::lock_guard<std::mutex> lock(replay.mutex);
      replay.active = false;
      replay.packets.clear();
      replay.bytes = 0;
      replay.requested = false;
    }
    obs_output_end_data_capture(replay.output);
  }
}
void Data(void *data, encoder_packet *packet) noexcept {
  try {
    static_cast<Replay *>(data)->Data(packet);
  } catch (...) {
    obs_output_signal_stop(static_cast<Replay *>(data)->output, OBS_OUTPUT_ERROR);
  }
}
}

void bridge_replay::Register() {
  obs_output_info info{};
  info.id = "nair_replay_buffer";
  info.flags = OBS_OUTPUT_AV | OBS_OUTPUT_ENCODED | OBS_OUTPUT_MULTI_TRACK;
  info.get_name = Name;
  info.create = Create;
  info.destroy = [](void *data) { delete static_cast<Replay *>(data); };
  info.start = Start;
  info.stop = Stop;
  info.encoded_packet = Data;
  info.get_total_bytes = [](void *data) { return static_cast<Replay *>(data)->submittedBytes.load(); };
  obs_register_output(&info);
}

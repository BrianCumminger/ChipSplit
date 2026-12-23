#include "gme/gme.h"
#include "gme/Music_Emu.h"

#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define CS_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define CS_EXPORT
#endif

namespace {

std::string g_last_error;

struct CachedInfo {
    int length = -1;
    int intro_length = -1;
    int loop_length = -1;
    int play_length = -1;
    int fade_length = -1;
    std::string system;
    std::string game;
    std::string song;
    std::string author;
    std::string copyright;
    std::string comment;
    std::string dumper;
};

struct NoteOnEvent {
    int32_t timeMs;
    int32_t voiceIndex;
};

CachedInfo g_info;
std::vector<int16_t> g_pcm_scratch;
std::vector<NoteOnEvent> g_note_on_events;

void set_error(const char* err) {
    g_last_error = err ? err : "";
}

} // namespace

extern "C" {

CS_EXPORT const char* cs_last_error() {
    return g_last_error.c_str();
}

CS_EXPORT Music_Emu* cs_open(const uint8_t* data, int size, int sample_rate) {
    set_error(nullptr);
    if (!data || size <= 0) {
        set_error("Empty music file data");
        return nullptr;
    }

    Music_Emu* emu = nullptr;
    gme_err_t err = gme_open_data(data, static_cast<long>(size), &emu, sample_rate);
    if (err || !emu) {
        set_error(err ? err : "Unsupported or invalid chiptune format");
        return nullptr;
    }

    // ChipSplit manages duration, fadeout, and trailing silence deterministically.
    gme_set_autoload_playback_limit(emu, 0);
    gme_ignore_silence(emu, 1);
    return emu;
}

CS_EXPORT void cs_close(Music_Emu* emu) {
    if (emu) {
        gme_delete(emu);
    }
}

CS_EXPORT int cs_track_count(Music_Emu* emu) {
    return emu ? gme_track_count(emu) : 0;
}

CS_EXPORT int cs_start_track(Music_Emu* emu, int track) {
    set_error(nullptr);
    if (!emu) {
        set_error("Null emulator handle");
        return 1;
    }
    gme_err_t err = gme_start_track(emu, track);
    if (err) {
        set_error(err);
        return 1;
    }
    return 0;
}

CS_EXPORT int cs_load_track_info(Music_Emu* emu, int track) {
    set_error(nullptr);
    if (!emu) {
        set_error("Null emulator handle");
        return 1;
    }
    gme_info_t* info = nullptr;
    gme_err_t err = gme_track_info(emu, &info, track);
    if (err || !info) {
        set_error(err ? err : "Failed to read track info");
        return 1;
    }

    g_info.length = info->length;
    g_info.intro_length = info->intro_length;
    g_info.loop_length = info->loop_length;
    g_info.play_length = info->play_length;
    g_info.fade_length = info->fade_length;
    g_info.system = info->system ? info->system : "";
    g_info.game = info->game ? info->game : "";
    g_info.song = info->song ? info->song : "";
    g_info.author = info->author ? info->author : "";
    g_info.copyright = info->copyright ? info->copyright : "";
    g_info.comment = info->comment ? info->comment : "";
    g_info.dumper = info->dumper ? info->dumper : "";

    gme_free_info(info);
    return 0;
}

CS_EXPORT int cs_info_length()       { return g_info.length; }
CS_EXPORT int cs_info_intro_length() { return g_info.intro_length; }
CS_EXPORT int cs_info_loop_length()  { return g_info.loop_length; }
CS_EXPORT int cs_info_play_length()  { return g_info.play_length; }
CS_EXPORT int cs_info_fade_length()  { return g_info.fade_length; }
CS_EXPORT const char* cs_info_system()    { return g_info.system.c_str(); }
CS_EXPORT const char* cs_info_game()      { return g_info.game.c_str(); }
CS_EXPORT const char* cs_info_song()      { return g_info.song.c_str(); }
CS_EXPORT const char* cs_info_author()    { return g_info.author.c_str(); }
CS_EXPORT const char* cs_info_copyright() { return g_info.copyright.c_str(); }
CS_EXPORT const char* cs_info_comment()   { return g_info.comment.c_str(); }
CS_EXPORT const char* cs_info_dumper()    { return g_info.dumper.c_str(); }

CS_EXPORT int cs_voice_count(Music_Emu* emu) {
    return emu ? gme_voice_count(emu) : 0;
}

CS_EXPORT const char* cs_voice_name(Music_Emu* emu, int voice) {
    if (!emu) return "";
    const char* name = gme_voice_name(emu, voice);
    return name ? name : "";
}

CS_EXPORT void cs_mute_voices(Music_Emu* emu, int mask) {
    if (emu) {
        gme_mute_voices(emu, mask);
    }
}

CS_EXPORT void cs_set_mute_bytes(Music_Emu* emu, const uint8_t* muted, int count) {
    if (!emu || !muted || count <= 0) return;
    int mask = 0;
    const int limit = std::min(count, 31);
    for (int i = 0; i < limit; ++i) {
        if (muted[i]) {
            mask |= (1 << i);
        }
    }
    gme_mute_voices(emu, mask);
}

CS_EXPORT void cs_set_tempo(Music_Emu* emu, double tempo) {
    if (emu) {
        gme_set_tempo(emu, tempo);
    }
}

CS_EXPORT int cs_tell_ms(Music_Emu* emu) {
    return emu ? gme_tell_scaled(emu) : 0;
}

CS_EXPORT int cs_seek_ms(Music_Emu* emu, int msec) {
    set_error(nullptr);
    if (!emu) {
        set_error("Null emulator handle");
        return 1;
    }
    if (msec < 0) msec = 0;

    // Perform fast-forwarding at 1.0x tempo so seeking isn't slowed down when playing at 0.25x/0.5x.
    double saved_tempo = emu->current_tempo();
    if (saved_tempo != 1.0) {
        gme_set_tempo(emu, 1.0);
    }

    gme_err_t err = nullptr;
    if (msec == 0) {
        err = gme_start_track(emu, emu->current_track());
    } else {
        err = gme_seek_scaled(emu, msec);
    }

    if (saved_tempo != 1.0) {
        gme_set_tempo(emu, saved_tempo);
    }

    if (err) {
        set_error(err);
        return 1;
    }
    return 0;
}

CS_EXPORT int cs_play_f32(Music_Emu* emu, float* left_out, float* right_out, int frames) {
    if (!emu || !left_out || !right_out || frames <= 0) {
        return 0;
    }

    const size_t sample_count = static_cast<size_t>(frames) * 2;
    if (g_pcm_scratch.size() < sample_count) {
        g_pcm_scratch.resize(sample_count);
    }

    gme_err_t err = gme_play(emu, static_cast<int>(sample_count), g_pcm_scratch.data());
    if (err) {
        set_error(err);
        memset(left_out, 0, static_cast<size_t>(frames) * sizeof(float));
        memset(right_out, 0, static_cast<size_t>(frames) * sizeof(float));
        return gme_tell_scaled(emu);
    }

    constexpr float kScale = 1.0f / 32768.0f;
    const int16_t* src = g_pcm_scratch.data();
    for (int i = 0; i < frames; ++i) {
        left_out[i] = static_cast<float>(src[i * 2]) * kScale;
        right_out[i] = static_cast<float>(src[i * 2 + 1]) * kScale;
    }

    return gme_tell_scaled(emu);
}

CS_EXPORT int cs_snapshot_size(Music_Emu* emu) {
    return emu ? emu->snapshot_size() : 0;
}

CS_EXPORT int cs_save_snapshot(Music_Emu* emu, uint8_t* out_buf, int out_size) {
    if (!emu || !out_buf || out_size <= 0) return 0;
    return emu->save_snapshot(out_buf, out_size);
}

CS_EXPORT int cs_load_snapshot(Music_Emu* emu, const uint8_t* in_buf, int in_size, int msec) {
    if (!emu || !in_buf || in_size <= 0) return 0;
    return emu->load_snapshot(in_buf, in_size, static_cast<long>(msec)) ? 1 : 0;
}

CS_EXPORT int cs_voice_supports_note_on(Music_Emu* emu, int voice) {
    if (!emu || voice < 0 || voice >= gme_voice_count(emu)) return 0;
    return emu->supports_note_on() ? 1 : 0;
}

CS_EXPORT int cs_note_on_count(Music_Emu* /* emu */) {
    return static_cast<int>(g_note_on_events.size());
}

CS_EXPORT int cs_copy_note_on_events(Music_Emu* /* emu */, int32_t* times_out, int32_t* voices_out, int max_events) {
    if (!times_out || !voices_out || max_events <= 0) return 0;
    const int n = std::min<int>(max_events, static_cast<int>(g_note_on_events.size()));
    for (int i = 0; i < n; ++i) {
        times_out[i] = g_note_on_events[static_cast<size_t>(i)].timeMs;
        voices_out[i] = g_note_on_events[static_cast<size_t>(i)].voiceIndex;
    }
    return n;
}

/**
 * Fast C-side waveform peak scanner.
 *
 * Scans `total_msec` of audio at 1.0x tempo from the current emulator position and writes
 * downsampled mono min/max Int16 peaks into `min_out` / `max_out` at `buckets_per_sec`.
 *
 * Optionally captures emulator savestate checkpoints (e.g. for SNES .spc) every
 * `checkpoint_interval_ms` milliseconds into `checkpoint_buf` (with timestamps written to
 * `checkpoint_times_out`).
 *
 * Writes 4 ints into `stats_out`:
 *   [0] buckets_written
 *   [1] last_non_silent_bucket (-1 if silent)
 *   [2] max_abs_peak (0..32767)
 *   [3] checkpoints_saved
 */
CS_EXPORT int cs_scan_peaks(
    Music_Emu* emu,
    int total_msec,
    int buckets_per_sec,
    int silence_threshold,
    int16_t* min_out,
    int16_t* max_out,
    int max_buckets,
    uint8_t* checkpoint_buf,
    int* checkpoint_times_out,
    int max_checkpoints,
    int checkpoint_interval_ms,
    int capture_note_on_flag,
    int* stats_out
) {
    set_error(nullptr);
    if (!emu || !min_out || !max_out || !stats_out || total_msec <= 0 || buckets_per_sec <= 0 || max_buckets <= 0) {
        set_error("Invalid arguments to cs_scan_peaks");
        return 1;
    }

    const int sample_rate = static_cast<int>(emu->sample_rate());
    const int64_t total_frames = (static_cast<int64_t>(total_msec) * sample_rate) / 1000;
    const int target_buckets = std::min<int>(
        max_buckets,
        static_cast<int>((static_cast<int64_t>(total_msec) * buckets_per_sec + 999) / 1000)
    );

    if (target_buckets <= 0 || total_frames <= 0) {
        stats_out[0] = 0;
        stats_out[1] = -1;
        stats_out[2] = 0;
        stats_out[3] = 0;
        return 0;
    }

    constexpr int kChunkFrames = 2048;
    if (g_pcm_scratch.size() < static_cast<size_t>(kChunkFrames) * 2) {
        g_pcm_scratch.resize(static_cast<size_t>(kChunkFrames) * 2);
    }

    const int snap_size = (checkpoint_buf && checkpoint_times_out && max_checkpoints > 0 && checkpoint_interval_ms > 0)
        ? emu->snapshot_size()
        : 0;
    int checkpoints_saved = 0;
    int64_t next_checkpoint_ms = checkpoint_interval_ms;

    g_note_on_events.clear();
    const bool capture_note_on = (capture_note_on_flag != 0 && emu->supports_note_on());
    const int voice_count = std::min(gme_voice_count(emu), 32);
    if (capture_note_on) {
        emu->consume_note_on_mask(); // clear any boot/init trigger
    }

    int last_non_silent_bucket = -1;
    int max_abs_peak = 0;

    int current_bucket = 0;
    int16_t b_min = 32767;
    int16_t b_max = -32768;
    bool b_has_sample = false;
    uint32_t b_note_on = 0;

    int64_t frames_done = 0;
    const double frames_per_bucket = static_cast<double>(sample_rate) / static_cast<double>(buckets_per_sec);
    int64_t next_bucket_frame = static_cast<int64_t>(std::llround(frames_per_bucket));
    if (next_bucket_frame < 1) next_bucket_frame = 1;

    auto flush_bucket = [&](int bucket_idx) {
        if (bucket_idx >= target_buckets) return;
        const int16_t mn = b_has_sample ? b_min : 0;
        const int16_t mx = b_has_sample ? b_max : 0;
        min_out[bucket_idx] = mn;
        max_out[bucket_idx] = mx;
        if (capture_note_on && b_note_on != 0) {
            const int32_t time_ms = static_cast<int32_t>(std::llround((static_cast<double>(bucket_idx) / buckets_per_sec) * 1000.0));
            uint32_t m = b_note_on;
            for (int v = 0; v < voice_count && m != 0; ++v) {
                if (m & (1u << v)) {
                    g_note_on_events.push_back(NoteOnEvent{time_ms, v});
                    m &= ~(1u << v);
                }
            }
        }
        const int abs_peak = std::max(std::abs(static_cast<int>(mn)), std::abs(static_cast<int>(mx)));
        if (abs_peak > max_abs_peak) max_abs_peak = abs_peak;
        if (abs_peak >= silence_threshold) last_non_silent_bucket = bucket_idx;
        b_min = 32767;
        b_max = -32768;
        b_has_sample = false;
        b_note_on = 0;
    };

    while (frames_done < total_frames && current_bucket < target_buckets) {
        int chunk = static_cast<int>(std::min<int64_t>(kChunkFrames, total_frames - frames_done));

        // When capturing hardware note-on events, step at bucket boundaries (~5ms) for accurate timing.
        if (capture_note_on) {
            int64_t to_bucket = next_bucket_frame - frames_done;
            if (to_bucket > 0 && to_bucket < chunk) {
                chunk = static_cast<int>(to_bucket);
            }
        }

        // If a checkpoint falls inside this chunk, trim chunk so the checkpoint lands cleanly.
        if (snap_size > 0 && checkpoints_saved < max_checkpoints) {
            int64_t next_cp_frame = (next_checkpoint_ms * sample_rate) / 1000;
            if (next_cp_frame > frames_done && next_cp_frame < frames_done + chunk) {
                chunk = static_cast<int>(next_cp_frame - frames_done);
            }
        }

        gme_err_t err = gme_play(emu, chunk * 2, g_pcm_scratch.data());
        if (err) {
            set_error(err);
            return 1;
        }

        if (capture_note_on) {
            b_note_on |= emu->consume_note_on_mask();
        }

        const int16_t* pcm = g_pcm_scratch.data();
        for (int i = 0; i < chunk; ++i) {
            const int32_t mono = (static_cast<int32_t>(pcm[i * 2]) + static_cast<int32_t>(pcm[i * 2 + 1])) >> 1;
            const int16_t s = static_cast<int16_t>(mono);
            if (s < b_min) b_min = s;
            if (s > b_max) b_max = s;
            b_has_sample = true;

            ++frames_done;
            if (frames_done >= next_bucket_frame) {
                flush_bucket(current_bucket);
                ++current_bucket;
                next_bucket_frame = static_cast<int64_t>(std::llround((current_bucket + 1) * frames_per_bucket));
                if (current_bucket >= target_buckets) break;
            }
        }

        if (snap_size > 0 && checkpoints_saved < max_checkpoints) {
            int64_t current_ms = (frames_done * 1000) / sample_rate;
            if (current_ms >= next_checkpoint_ms) {
                int written = emu->save_snapshot(
                    checkpoint_buf + static_cast<size_t>(checkpoints_saved) * static_cast<size_t>(snap_size),
                    snap_size
                );
                if (written == snap_size) {
                    checkpoint_times_out[checkpoints_saved] = static_cast<int>(current_ms);
                    ++checkpoints_saved;
                }
                next_checkpoint_ms += checkpoint_interval_ms;
            }
        }
    }

    if (b_has_sample && current_bucket < target_buckets) {
        flush_bucket(current_bucket);
        ++current_bucket;
    }

    stats_out[0] = current_bucket;
    stats_out[1] = last_non_silent_bucket;
    stats_out[2] = max_abs_peak;
    stats_out[3] = checkpoints_saved;
    return 0;
}

/**
 * Rapidly probes tracks [start_track .. start_track + count - 1] for AC audio activity.
 * Skips the first ~40ms after track start to ignore register-init clicks/DC steps, then
 * checks 25ms chunks for peak-to-peak variation >= p2p_threshold, exiting early as soon
 * as 2 chunks contain real audio.
 */
CS_EXPORT int cs_probe_tracks(
    Music_Emu* emu,
    int start_track,
    int count,
    int probe_msec,
    int p2p_threshold,
    uint8_t* active_out
) {
    set_error(nullptr);
    if (!emu || !active_out || count <= 0 || probe_msec <= 0) {
        set_error("Invalid arguments to cs_probe_tracks");
        return 1;
    }

    const int total_tracks = gme_track_count(emu);
    const int sample_rate = static_cast<int>(emu->sample_rate());
    const int skip_frames = std::max(64, (sample_rate * 40) / 1000);
    const int chunk_frames = std::max(128, (sample_rate * 25) / 1000);
    const int total_frames = std::max(chunk_frames, (sample_rate * probe_msec) / 1000);

    const size_t need_samples = static_cast<size_t>(std::max(skip_frames, chunk_frames)) * 2;
    if (g_pcm_scratch.size() < need_samples) {
        g_pcm_scratch.resize(need_samples);
    }

    gme_mute_voices(emu, 0);
    gme_set_tempo(emu, 1.0);

    for (int i = 0; i < count; ++i) {
        const int track = start_track + i;
        active_out[i] = 0;
        if (track < 0 || track >= total_tracks) continue;

        if (gme_start_track(emu, track) != nullptr) {
            continue;
        }

        // Discard initial ~40ms init pop / DC ramp.
        if (gme_play(emu, skip_frames * 2, g_pcm_scratch.data()) != nullptr) {
            continue;
        }

        int frames_done = skip_frames;
        int active_chunks = 0;
        while (frames_done < total_frames) {
            const int n = std::min(chunk_frames, total_frames - frames_done);
            if (gme_play(emu, n * 2, g_pcm_scratch.data()) != nullptr) {
                break;
            }
            const int16_t* pcm = g_pcm_scratch.data();
            int32_t mn = 32767;
            int32_t mx = -32768;
            for (int f = 0; f < n; ++f) {
                const int32_t mono = (static_cast<int32_t>(pcm[f * 2]) + static_cast<int32_t>(pcm[f * 2 + 1])) >> 1;
                if (mono < mn) mn = mono;
                if (mono > mx) mx = mono;
            }
            if ((mx - mn) >= p2p_threshold) {
                ++active_chunks;
                if (active_chunks >= 2) {
                    active_out[i] = 1;
                    break;
                }
            }
            frames_done += n;
        }
    }

    return 0;
}

} // extern "C"

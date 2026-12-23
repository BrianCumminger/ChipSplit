#include "player/droplayer.hpp"
#include "player/playerbase.hpp"
#include "player/s98player.hpp"
#include "player/vgmplayer.hpp"
#include "utils/DataLoader.h"
#include "utils/MemoryLoader.h"
#include "emu/SoundDevs.h"
#include "emu/SoundEmu.h"

#include <ctype.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <algorithm>
#include <cmath>
#include <map>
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

CachedInfo g_info;
std::vector<WAVE_32BS> g_wave_scratch;

void set_error(const char* err) {
    g_last_error = err ? err : "";
}

struct VoiceMapEntry {
    UINT32 targetDevId;
    int linkSlot; // 0 = main device, 1 = linked device
    int chBit;    // bit index in chnMute[linkSlot]
    bool supportsNoteOn;
    std::string name;
};

struct DevKeyState {
    uint8_t fmSlots[32] = {};
    uint8_t rhythmPrev = 0;
    uint8_t segaPcmFlags[16] = {};
    uint8_t rf5cMask = 0xFF;
    uint8_t okiPending = 0;
    uint16_t qsoundPitch[16] = {};
    uint8_t multiPcmSlot = 0;
    uint8_t multiPcmKey[28] = {};
    uint8_t c140Ctrl[24] = {};
    uint8_t opl4WaveKey[24] = {};

    void reset() {
        memset(fmSlots, 0, sizeof(fmSlots));
        rhythmPrev = 0;
        memset(segaPcmFlags, 0x01, sizeof(segaPcmFlags)); // bit 0 = disabled initially
        rf5cMask = 0xFF; // 1 = disabled
        okiPending = 0;
        memset(qsoundPitch, 0, sizeof(qsoundPitch));
        multiPcmSlot = 0;
        memset(multiPcmKey, 0, sizeof(multiPcmKey));
        memset(c140Ctrl, 0, sizeof(c140Ctrl));
        memset(opl4WaveKey, 0, sizeof(opl4WaveKey));
    }
};

struct NoteOnEvent {
    int32_t timeMs;
    int32_t voiceIndex;
};

enum class LibvgmFormat { Vgm, S98, Dro };

struct VgmHandle {
    PlayerBase* player = nullptr;
    DATA_LOADER* loader = nullptr;
    std::vector<uint8_t> raw_bytes;
    int sample_rate = 44100;
    float vol_gain = 1.0f;
    double sec_per_tick = 1.0 / 44100.0;
    LibvgmFormat format = LibvgmFormat::Vgm;
    std::vector<VoiceMapEntry> voices;
    std::vector<uint8_t> mute_state;
    std::vector<UINT32> unique_dev_ids;

    // Fast lookup: (devId, chBit) -> global voice index (primary slot 0 devices only for reg writes)
    std::map<uint64_t, int> dev_ch_to_voice;
    std::map<UINT32, DevKeyState> key_states;
    std::vector<NoteOnEvent> note_on_events;
    int max_note_on_ms = 0;
};

constexpr float kWave24Scale = 1.0f / 8388608.0f; // 0x800000

std::string to_upper_ascii(const char* s) {
    std::string out;
    if (!s) return out;
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
        out.push_back(static_cast<char>(toupper(*p)));
    }
    return out;
}

bool chip_channel_supports_note_on(DEV_ID type, int ch) {
    switch (type) {
        case DEVID_YM2612: return ch >= 0 && ch < 6; // FM 1..6 (exclude raw DAC stream ch 6)
        case DEVID_YM2203: return ch >= 0 && ch < 3; // FM 1..3
        case DEVID_YM2608: return ch >= 0 && ch < 13; // FM 1..6 + ADPCM-A 1..6 + ADPCM-B
        case DEVID_YM2610: return ch >= 0 && ch < 13; // FM 1..6 + ADPCM-A 1..6 + ADPCM-B
        case DEVID_YM2151: return ch >= 0 && ch < 8; // FM 1..8
        case DEVID_YM2413: return ch >= 0 && ch < 14; // OPLL 1..9 + 5 rhythm
        case DEVID_YM3812:
        case DEVID_YM3526: return ch >= 0 && ch < 14; // OPL/OPL2 1..9 + 5 rhythm
        case DEVID_Y8950:  return ch >= 0 && ch < 15; // OPL + rhythm + ADPCM
        case DEVID_YMF262: return ch >= 0 && ch < 23; // OPL3 1..18 + 5 rhythm
        case DEVID_YMF278B: return ch >= 0 && ch < 24; // OPL4 WaveTable 1..24
        case DEVID_MSM6295: return ch >= 0 && ch < 4;
        case DEVID_SEGAPCM: return ch >= 0 && ch < 16;
        case DEVID_RF5C68:  return ch >= 0 && ch < 8;
        case DEVID_QSOUND:  return ch >= 0 && ch < 16;
        case DEVID_YMW258:  return ch >= 0 && ch < 28;
        case DEVID_K054539: return ch >= 0 && ch < 8;
        case DEVID_C140:    return ch >= 0 && ch < 24;
        case DEVID_C352:    return ch >= 0 && ch < 32;
        case DEVID_GB_DMG:  return ch >= 0 && ch < 4;
        default:            return false;
    }
}

uint64_t make_dev_ch_key(UINT32 dev_id, int link_slot, int ch) {
    return (static_cast<uint64_t>(dev_id) << 16) |
           (static_cast<uint64_t>(link_slot & 0xFF) << 8) |
           static_cast<uint64_t>(ch & 0xFF);
}

void emit_note_on(VgmHandle* h, UINT32 dev_id, int ch, UINT32 tick) {
    auto it = h->dev_ch_to_voice.find(make_dev_ch_key(dev_id, 0, ch));
    if (it == h->dev_ch_to_voice.end()) return;
    int32_t ms = static_cast<int32_t>(std::llround(static_cast<double>(tick) * h->sec_per_tick * 1000.0));
    if (ms < 0) ms = 0;
    if (h->max_note_on_ms > 0 && ms > h->max_note_on_ms) return;
    h->note_on_events.push_back(NoteOnEvent{ms, it->second});
}

void decode_opn_key_on(VgmHandle* h, UINT32 dev_id, DevKeyState& st, uint8_t data, int max_ch, UINT32 tick) {
    int ch = data & 0x03;
    if (ch == 3) return;
    if (max_ch > 3 && (data & 0x04)) ch += 3;
    if (ch >= max_ch) return;
    uint8_t slots = data & 0xF0;
    if ((slots & ~st.fmSlots[ch]) != 0) {
        emit_note_on(h, dev_id, ch, tick);
    }
    st.fmSlots[ch] = slots;
}

void decode_opl_rhythm(VgmHandle* h, UINT32 dev_id, DevKeyState& st, uint8_t data, int base_ch, UINT32 tick) {
    if (data & 0x20) { // Rhythm mode enabled
        uint8_t prev = st.rhythmPrev;
        // Bits 4..0 map to BD (base+0), SD (base+1), TT (base+2), CYM (base+3), HH (base+4)
        for (int i = 0; i < 5; ++i) {
            uint8_t bit = static_cast<uint8_t>(1u << (4 - i));
            if ((data & bit) && !(prev & bit)) {
                emit_note_on(h, dev_id, base_ch + i, tick);
            }
        }
    }
    st.rhythmPrev = data;
}

void on_libvgm_reg_write(
    void* userParam,
    UINT32 dev_id,
    DEV_ID chipType,
    UINT8 port,
    UINT16 reg,
    UINT16 data,
    UINT32 tick
) {
    auto* h = static_cast<VgmHandle*>(userParam);
    if (!h) return;
    DevKeyState& st = h->key_states[dev_id];

    switch (chipType) {
        case DEVID_YM2612:
            if (port == 0 && reg == 0x28) {
                decode_opn_key_on(h, dev_id, st, static_cast<uint8_t>(data), 6, tick);
            }
            break;

        case DEVID_YM2203:
            if (port == 0 && reg == 0x28) {
                decode_opn_key_on(h, dev_id, st, static_cast<uint8_t>(data), 3, tick);
            }
            break;

        case DEVID_YM2608:
            if (port == 0 && reg == 0x28) {
                decode_opn_key_on(h, dev_id, st, static_cast<uint8_t>(data), 6, tick);
            } else if (port == 0 && reg == 0x10) {
                if ((data & 0x80) == 0) {
                    for (int b = 0; b < 6; ++b) {
                        if (data & (1u << b)) emit_note_on(h, dev_id, 6 + b, tick);
                    }
                }
            } else if (port == 1 && reg == 0x00) {
                if (data & 0x80) emit_note_on(h, dev_id, 12, tick);
            }
            break;

        case DEVID_YM2610:
            if (port == 0 && reg == 0x28) {
                decode_opn_key_on(h, dev_id, st, static_cast<uint8_t>(data), 6, tick);
            } else if (port == 1 && reg == 0x00) {
                if ((data & 0x80) == 0) {
                    for (int b = 0; b < 6; ++b) {
                        if (data & (1u << b)) emit_note_on(h, dev_id, 6 + b, tick);
                    }
                }
            } else if (port == 0 && reg == 0x10) {
                if (data & 0x80) emit_note_on(h, dev_id, 12, tick);
            }
            break;

        case DEVID_YM2151:
            if (reg == 0x08) {
                int ch = data & 0x07;
                uint8_t slots = static_cast<uint8_t>(data & 0x78);
                if ((slots & ~st.fmSlots[ch]) != 0) {
                    emit_note_on(h, dev_id, ch, tick);
                }
                st.fmSlots[ch] = slots;
            }
            break;

        case DEVID_YM2413:
            if (reg >= 0x20 && reg <= 0x28) {
                int ch = reg - 0x20;
                uint8_t kon = (data & 0x10) ? 1 : 0;
                if (kon && !st.fmSlots[ch]) {
                    emit_note_on(h, dev_id, ch, tick);
                }
                st.fmSlots[ch] = kon;
            } else if (reg == 0x0E) {
                decode_opl_rhythm(h, dev_id, st, static_cast<uint8_t>(data), 9, tick);
            }
            break;

        case DEVID_YM3812:
        case DEVID_YM3526:
        case DEVID_Y8950:
            if (reg >= 0xB0 && reg <= 0xB8) {
                int ch = reg - 0xB0;
                uint8_t kon = (data & 0x20) ? 1 : 0;
                if (kon && !st.fmSlots[ch]) {
                    emit_note_on(h, dev_id, ch, tick);
                }
                st.fmSlots[ch] = kon;
            } else if (reg == 0xBD) {
                decode_opl_rhythm(h, dev_id, st, static_cast<uint8_t>(data), 9, tick);
            } else if (chipType == DEVID_Y8950 && reg == 0x07) {
                if (data & 0x80) emit_note_on(h, dev_id, 14, tick);
            }
            break;

        case DEVID_YMF262:
            if (reg >= 0xB0 && reg <= 0xB8) {
                int ch = (port ? 9 : 0) + (reg - 0xB0);
                uint8_t kon = (data & 0x20) ? 1 : 0;
                if (kon && !st.fmSlots[ch]) {
                    emit_note_on(h, dev_id, ch, tick);
                }
                st.fmSlots[ch] = kon;
            } else if (port == 0 && reg == 0xBD) {
                decode_opl_rhythm(h, dev_id, st, static_cast<uint8_t>(data), 18, tick);
            }
            break;

        case DEVID_YMF278B:
            if (port == 2 && reg >= 0x68 && reg <= 0x7F) {
                int ch = reg - 0x68;
                uint8_t kon = (data & 0x80) ? 1 : 0;
                if (kon && !st.opl4WaveKey[ch]) {
                    emit_note_on(h, dev_id, ch, tick);
                }
                st.opl4WaveKey[ch] = kon;
            }
            break;

        case DEVID_MSM6295:
            if (reg == 0x00) {
                if (st.okiPending) {
                    st.okiPending = 0;
                    uint8_t chMask = static_cast<uint8_t>((data >> 4) & 0x0F);
                    for (int ch = 0; ch < 4; ++ch) {
                        if (chMask & (1u << ch)) emit_note_on(h, dev_id, ch, tick);
                    }
                } else if (data & 0x80) {
                    st.okiPending = 1;
                }
            }
            break;

        case DEVID_SEGAPCM:
            if (reg >= 0x80 && reg < 0x100 && (reg & 0x07) == 0x06) {
                int ch = (reg - 0x80) >> 3;
                if (ch >= 0 && ch < 16) {
                    uint8_t disabled = static_cast<uint8_t>(data & 0x01);
                    if (!disabled && st.segaPcmFlags[ch]) {
                        emit_note_on(h, dev_id, ch, tick);
                    }
                    st.segaPcmFlags[ch] = disabled;
                }
            }
            break;

        case DEVID_RF5C68:
            if (reg == 0x08) {
                uint8_t mask = static_cast<uint8_t>(data);
                for (int ch = 0; ch < 8; ++ch) {
                    uint8_t bit = static_cast<uint8_t>(1u << ch);
                    // RF5C68: bit 0 = enabled, 1 = disabled
                    if (!(mask & bit) && (st.rf5cMask & bit)) {
                        emit_note_on(h, dev_id, ch, tick);
                    }
                }
                st.rf5cMask = mask;
            }
            break;

        case DEVID_QSOUND:
            if (reg < 0x80) {
                int ch = reg >> 3;
                int param = reg & 0x07;
                if (ch >= 0 && ch < 16) {
                    if (param == 0x02) { // Pitch 0 -> non-zero
                        if (st.qsoundPitch[ch] == 0 && data != 0) {
                            emit_note_on(h, dev_id, ch, tick);
                        }
                        st.qsoundPitch[ch] = data;
                    } else if (param == 0x03 && data != 0) { // Phase trigger
                        emit_note_on(h, dev_id, ch, tick);
                    }
                }
            }
            break;

        case DEVID_YMW258:
            if (reg == 0x01) {
                // MultiPCM slot select (slots 0..27 skipping 7, 15, 23, 31)
                int raw = data & 0x1F;
                if ((raw & 7) < 7) {
                    st.multiPcmSlot = static_cast<uint8_t>((raw >> 3) * 7 + (raw & 7));
                }
            } else if (reg == 0x02) {
                // Register address / data on MultiPCM (slot reg 4 bit 7 = Key On)
            } else if (reg == 0x00 && st.multiPcmSlot < 28) {
                // Handled when direct slot write comes through Ofs8_Data8 if applicable
            }
            // Note: VGM MultiPCM writes come via reg=0 (data), reg=1 (slot), reg=2 (addr)
            break;

        case DEVID_K054539:
            if (reg == 0x214) {
                for (int ch = 0; ch < 8; ++ch) {
                    if (data & (1u << ch)) emit_note_on(h, dev_id, ch, tick);
                }
            }
            break;

        case DEVID_C140:
            if (reg < 0x180 && (reg & 0x0F) == 0x05) {
                int ch = reg >> 4;
                if (ch >= 0 && ch < 24) {
                    uint8_t kon = (data & 0x80) ? 1 : 0;
                    if (kon && !st.c140Ctrl[ch]) {
                        emit_note_on(h, dev_id, ch, tick);
                    }
                    st.c140Ctrl[ch] = kon;
                }
            }
            break;

        case DEVID_C352:
            if (reg < 0x100 && (reg & 0x07) == 0x03) {
                int ch = reg >> 3;
                if (ch >= 0 && ch < 32 && (data & 0x4000)) {
                    emit_note_on(h, dev_id, ch, tick);
                }
            }
            break;

        case DEVID_GB_DMG:
            if (reg < 20 && (reg % 5) == 4 && (data & 0x80)) {
                emit_note_on(h, dev_id, reg / 5, tick);
            }
            break;

        default:
            break;
    }
}

void build_voice_map(VgmHandle* h) {
    h->voices.clear();
    h->unique_dev_ids.clear();
    h->dev_ch_to_voice.clear();

    std::vector<PLR_DEV_INFO> devs;
    if (h->player->GetSongDeviceInfo(devs) >= 0x80) {
        return;
    }

    // Count instances per device type so dual chips show "#1" / "#2".
    std::map<DEV_ID, int> type_totals;
    for (const auto& d : devs) {
        type_totals[d.type]++;
    }

    std::map<DEV_ID, int> type_seen;
    for (size_t i = 0; i < devs.size(); ++i) {
        const PLR_DEV_INFO& d = devs[i];
        const bool is_linked = (d.parentIdx != static_cast<UINT32>(-1) && d.parentIdx < devs.size());
        const UINT32 target_dev_id = is_linked ? devs[d.parentIdx].id : d.id;
        const int link_slot = is_linked ? 1 : 0;

        if (std::find(h->unique_dev_ids.begin(), h->unique_dev_ids.end(), target_dev_id) == h->unique_dev_ids.end()) {
            h->unique_dev_ids.push_back(target_dev_id);
        }

        const char* raw_dev_name = SndEmu_GetDevName(d.type, 1, d.devCfg);
        std::string dev_name = raw_dev_name ? raw_dev_name : "Chip";
        int idx_for_type = ++type_seen[d.type];
        if (type_totals[d.type] > 1) {
            dev_name += " #" + std::to_string(idx_for_type);
        }

        int ch_count = 1;
        if (d.devDecl && d.devDecl->channelCount) {
            int reported = static_cast<int>(d.devDecl->channelCount(d.devCfg));
            if (reported > 0) ch_count = reported;
        }
        if (ch_count > 32) ch_count = 32;

        const char** ch_names = (d.devDecl && d.devDecl->channelNames)
            ? d.devDecl->channelNames(d.devCfg)
            : nullptr;

        for (int c = 0; c < ch_count; ++c) {
            std::string ch_label;
            if (ch_names && ch_names[c] && ch_names[c][0] != '\0') {
                ch_label = dev_name + " " + ch_names[c];
            } else {
                ch_label = dev_name + " Ch " + std::to_string(c + 1);
            }
            // Note: MultiPCM is excluded from supportsNoteOn until its 3-step indirect latch is decoded.
            bool supports_note_on = (!is_linked) && (d.type != DEVID_YMW258) && chip_channel_supports_note_on(d.type, c);
            int voice_idx = static_cast<int>(h->voices.size());
            h->voices.push_back(VoiceMapEntry{
                target_dev_id,
                link_slot,
                c,
                supports_note_on,
                std::move(ch_label),
            });
            h->dev_ch_to_voice[make_dev_ch_key(target_dev_id, link_slot, c)] = voice_idx;
        }
    }

    h->mute_state.assign(h->voices.size(), 0);
}

void apply_mute_state(VgmHandle* h) {
    if (!h || !h->player) return;

    std::map<UINT32, PLR_MUTE_OPTS> opts_by_dev;
    for (UINT32 dev_id : h->unique_dev_ids) {
        PLR_MUTE_OPTS opts;
        memset(&opts, 0, sizeof(opts));
        opts_by_dev[dev_id] = opts;
    }

    const size_t n = std::min(h->voices.size(), h->mute_state.size());
    for (size_t i = 0; i < n; ++i) {
        if (h->mute_state[i]) {
            const auto& v = h->voices[i];
            opts_by_dev[v.targetDevId].chnMute[v.linkSlot] |= (1u << v.chBit);
        }
    }

    for (const auto& kv : opts_by_dev) {
        h->player->SetDeviceMuting(kv.first, kv.second);
    }
}

void populate_tags_and_info(VgmHandle* h) {
    g_info = CachedInfo{};
    if (!h || !h->player) return;

    PLR_SONG_INFO song_info;
    memset(&song_info, 0, sizeof(song_info));
    if (h->player->GetSongInfo(song_info) == 0) {
        const double total_sec = static_cast<double>(song_info.songLen) * h->sec_per_tick;
        const UINT32 loop_ticks = h->player->GetLoopTicks();
        const double loop_sec = static_cast<double>(loop_ticks) * h->sec_per_tick;

        if (loop_ticks > 0 && loop_sec > 0.0) {
            const double intro_sec = std::max(0.0, total_sec - loop_sec);
            g_info.intro_length = static_cast<int>(std::llround(intro_sec * 1000.0));
            g_info.loop_length = static_cast<int>(std::llround(loop_sec * 1000.0));
            g_info.length = -1;
            g_info.play_length = static_cast<int>(std::llround((intro_sec + loop_sec * 2.0) * 1000.0));
        } else if (total_sec > 0.0) {
            g_info.length = static_cast<int>(std::llround(total_sec * 1000.0));
            g_info.intro_length = -1;
            g_info.loop_length = -1;
            g_info.play_length = g_info.length;
        }
    }

    const char* const* tags = h->player->GetTags();
    if (tags) {
        std::string title_en, title_jp;
        std::string game_en, game_jp;
        std::string sys_en, sys_jp;
        std::string artist_en, artist_jp;

        for (size_t i = 0; tags[i] != nullptr && tags[i + 1] != nullptr; i += 2) {
            const std::string key = to_upper_ascii(tags[i]);
            const std::string val = tags[i + 1];
            if (val.empty()) continue;

            if (key == "TITLE") title_en = val;
            else if (key == "TITLE-JPN") title_jp = val;
            else if (key == "GAME") game_en = val;
            else if (key == "GAME-JPN") game_jp = val;
            else if (key == "SYSTEM") sys_en = val;
            else if (key == "SYSTEM-JPN") sys_jp = val;
            else if (key == "ARTIST") artist_en = val;
            else if (key == "ARTIST-JPN") artist_jp = val;
            else if (key == "DATE" || key == "YEAR" || key == "COPYRIGHT") g_info.copyright = val;
            else if (key == "ENCODED_BY" || key == "S98BY") g_info.dumper = val;
            else if (key == "COMMENT") g_info.comment = val;
        }

        g_info.song = !title_en.empty() ? title_en : title_jp;
        g_info.game = !game_en.empty() ? game_en : game_jp;
        g_info.system = !sys_en.empty() ? sys_en : sys_jp;
        g_info.author = !artist_en.empty() ? artist_en : artist_jp;
    }

    if (g_info.system.empty()) {
        if (h->format == LibvgmFormat::S98) {
            g_info.system = "S98 (PC-88/98/X68k)";
        } else if (h->format == LibvgmFormat::Dro) {
            g_info.system = "DOSBox Raw OPL (DRO)";
        } else {
            g_info.system = "VGM";
        }
    }
}

} // namespace

extern "C" {

CS_EXPORT const char* cs_last_error() {
    return g_last_error.c_str();
}

CS_EXPORT VgmHandle* cs_open(const uint8_t* data, int size, int sample_rate) {
    set_error(nullptr);
    if (!data || size <= 0) {
        set_error("Empty VGM file data");
        return nullptr;
    }

    VgmHandle* h = new VgmHandle();
    h->sample_rate = sample_rate > 0 ? sample_rate : 44100;
    h->raw_bytes.assign(data, data + size);

    h->loader = MemoryLoader_Init(h->raw_bytes.data(), static_cast<UINT32>(h->raw_bytes.size()));
    if (!h->loader) {
        set_error("Failed to initialize libvgm memory loader");
        delete h;
        return nullptr;
    }

    // Load & transparently decompress .vgz (zlib) into memory.
    DataLoader_SetPreloadBytes(h->loader, 0x100);
    if (DataLoader_Load(h->loader) != 0) {
        set_error("Failed to read or decompress VGM/VGZ data");
        DataLoader_Deinit(h->loader);
        delete h;
        return nullptr;
    }

    if (S98Player::PlayerCanLoadFile(h->loader) == 0) {
        h->player = new S98Player();
        h->format = LibvgmFormat::S98;
    } else if (DROPlayer::PlayerCanLoadFile(h->loader) == 0) {
        h->player = new DROPlayer();
        h->format = LibvgmFormat::Dro;
    } else if (VGMPlayer::PlayerCanLoadFile(h->loader) == 0) {
        h->player = new VGMPlayer();
        h->format = LibvgmFormat::Vgm;
    } else {
        set_error("File is not a valid VGM/VGZ, S98, or DRO file");
        DataLoader_Deinit(h->loader);
        delete h;
        return nullptr;
    }

    h->player->SetSampleRate(static_cast<UINT32>(h->sample_rate));

    if (h->player->LoadFile(h->loader) != 0) {
        set_error("Failed to parse VGM/S98/DRO file");
        delete h->player;
        DataLoader_Deinit(h->loader);
        delete h;
        return nullptr;
    }

    PLR_SONG_INFO song_info;
    memset(&song_info, 0, sizeof(song_info));
    if (h->player->GetSongInfo(song_info) == 0) {
        h->vol_gain = song_info.volGain > 0
            ? static_cast<float>(song_info.volGain) / 65536.0f
            : 1.0f;
        if (song_info.tickRateMul > 0 && song_info.tickRateDiv > 0) {
            h->sec_per_tick = static_cast<double>(song_info.tickRateMul) / static_cast<double>(song_info.tickRateDiv);
        } else {
            h->sec_per_tick = 1.0 / 44100.0;
        }
    } else {
        h->vol_gain = 1.0f;
        h->sec_per_tick = 1.0 / 44100.0;
    }

    h->player->Start();
    build_voice_map(h);
    return h;
}

CS_EXPORT void cs_close(VgmHandle* h) {
    if (!h) return;
    if (h->player) {
        h->player->SetRegWriteCallback(nullptr, nullptr);
        h->player->Stop();
        h->player->UnloadFile();
        delete h->player;
    }
    if (h->loader) {
        DataLoader_Deinit(h->loader);
    }
    delete h;
}

CS_EXPORT int cs_track_count(VgmHandle* h) {
    return h ? 1 : 0;
}

CS_EXPORT int cs_start_track(VgmHandle* h, int track) {
    set_error(nullptr);
    if (!h || !h->player) {
        set_error("Null VGM handle");
        return 1;
    }
    if (track != 0) {
        set_error("VGM files only have 1 track");
        return 1;
    }
    h->player->Reset();
    apply_mute_state(h);
    return 0;
}

CS_EXPORT int cs_load_track_info(VgmHandle* h, int track) {
    set_error(nullptr);
    if (!h || !h->player || track != 0) {
        set_error("Invalid VGM track info request");
        return 1;
    }
    populate_tags_and_info(h);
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

CS_EXPORT int cs_voice_count(VgmHandle* h) {
    return h ? static_cast<int>(h->voices.size()) : 0;
}

CS_EXPORT const char* cs_voice_name(VgmHandle* h, int voice) {
    if (!h || voice < 0 || static_cast<size_t>(voice) >= h->voices.size()) return "";
    return h->voices[static_cast<size_t>(voice)].name.c_str();
}

CS_EXPORT int cs_voice_supports_note_on(VgmHandle* h, int voice) {
    if (!h || voice < 0 || static_cast<size_t>(voice) >= h->voices.size()) return 0;
    return h->voices[static_cast<size_t>(voice)].supportsNoteOn ? 1 : 0;
}

CS_EXPORT int cs_note_on_count(VgmHandle* h) {
    return h ? static_cast<int>(h->note_on_events.size()) : 0;
}

CS_EXPORT int cs_copy_note_on_events(VgmHandle* h, int32_t* times_out, int32_t* voices_out, int max_events) {
    if (!h || !times_out || !voices_out || max_events <= 0) return 0;
    const int n = std::min<int>(max_events, static_cast<int>(h->note_on_events.size()));
    for (int i = 0; i < n; ++i) {
        times_out[i] = h->note_on_events[static_cast<size_t>(i)].timeMs;
        voices_out[i] = h->note_on_events[static_cast<size_t>(i)].voiceIndex;
    }
    return n;
}

CS_EXPORT void cs_mute_voices(VgmHandle* h, int mask) {
    if (!h) return;
    for (size_t i = 0; i < h->mute_state.size(); ++i) {
        h->mute_state[i] = (i < 31 && ((mask >> i) & 1)) ? 1 : 0;
    }
    apply_mute_state(h);
}

CS_EXPORT void cs_set_mute_bytes(VgmHandle* h, const uint8_t* muted, int count) {
    if (!h || !muted || count <= 0) return;
    const size_t n = std::min(h->mute_state.size(), static_cast<size_t>(count));
    for (size_t i = 0; i < n; ++i) {
        h->mute_state[i] = muted[i] ? 1 : 0;
    }
    apply_mute_state(h);
}

CS_EXPORT void cs_set_tempo(VgmHandle* h, double tempo) {
    if (!h || !h->player) return;
    double clamped = std::max(0.1, std::min(4.0, tempo));
    h->player->SetPlaybackSpeed(clamped);
}

CS_EXPORT int cs_tell_ms(VgmHandle* h) {
    if (!h || !h->player) return 0;
    const UINT32 ticks = h->player->GetCurPos(PLAYPOS_TICK);
    return static_cast<int>(std::llround(static_cast<double>(ticks) * h->sec_per_tick * 1000.0));
}

CS_EXPORT int cs_seek_ms(VgmHandle* h, int msec) {
    set_error(nullptr);
    if (!h || !h->player) {
        set_error("Null VGM handle");
        return 1;
    }
    if (msec < 0) msec = 0;
    const UINT32 target_ticks = h->sec_per_tick > 0.0
        ? static_cast<UINT32>(std::llround((static_cast<double>(msec) / 1000.0) / h->sec_per_tick))
        : 0;
    h->player->Seek(PLAYPOS_TICK, target_ticks);
    apply_mute_state(h);
    return 0;
}

CS_EXPORT int cs_play_f32(VgmHandle* h, float* left_out, float* right_out, int frames) {
    if (!h || !h->player || !left_out || !right_out || frames <= 0) {
        return 0;
    }

    if (g_wave_scratch.size() < static_cast<size_t>(frames)) {
        g_wave_scratch.resize(static_cast<size_t>(frames));
    }
    memset(g_wave_scratch.data(), 0, static_cast<size_t>(frames) * sizeof(WAVE_32BS));

    const UINT32 rendered = h->player->Render(static_cast<UINT32>(frames), g_wave_scratch.data());
    const float scale = kWave24Scale * h->vol_gain;

    for (UINT32 i = 0; i < rendered; ++i) {
        left_out[i] = static_cast<float>(g_wave_scratch[i].L) * scale;
        right_out[i] = static_cast<float>(g_wave_scratch[i].R) * scale;
    }
    for (UINT32 i = rendered; i < static_cast<UINT32>(frames); ++i) {
        left_out[i] = 0.0f;
        right_out[i] = 0.0f;
    }

    return cs_tell_ms(h);
}

CS_EXPORT int cs_snapshot_size(VgmHandle* /* h */) { return 0; }
CS_EXPORT int cs_save_snapshot(VgmHandle* /* h */, uint8_t* /* out_buf */, int /* out_size */) { return 0; }
CS_EXPORT int cs_load_snapshot(VgmHandle* /* h */, const uint8_t* /* in_buf */, int /* in_size */, int /* msec */) { return 0; }

CS_EXPORT int cs_scan_peaks(
    VgmHandle* h,
    int total_msec,
    int buckets_per_sec,
    int silence_threshold,
    int16_t* min_out,
    int16_t* max_out,
    int max_buckets,
    uint8_t* /* checkpoint_buf */,
    int* /* checkpoint_times_out */,
    int /* max_checkpoints */,
    int /* checkpoint_interval_ms */,
    int capture_note_on,
    int* stats_out
) {
    set_error(nullptr);
    if (!h || !h->player || !min_out || !max_out || !stats_out || total_msec <= 0 || buckets_per_sec <= 0 || max_buckets <= 0) {
        set_error("Invalid arguments to cs_scan_peaks");
        return 1;
    }

    const int sample_rate = h->sample_rate;
    const int64_t total_frames = (static_cast<int64_t>(total_msec) * sample_rate) / 1000;
    const int target_buckets = std::min<int>(
        max_buckets,
        static_cast<int>((static_cast<int64_t>(total_msec) * buckets_per_sec + 999) / 1000)
    );

    h->note_on_events.clear();
    h->key_states.clear();
    h->max_note_on_ms = total_msec;

    if (target_buckets <= 0 || total_frames <= 0) {
        stats_out[0] = 0;
        stats_out[1] = -1;
        stats_out[2] = 0;
        stats_out[3] = 0;
        return 0;
    }

    bool any_note_on = false;
    if (capture_note_on) {
        for (const auto& v : h->voices) {
            if (v.supportsNoteOn) {
                any_note_on = true;
                break;
            }
        }
    }
    if (any_note_on) {
        h->player->SetRegWriteCallback(&on_libvgm_reg_write, h);
    }

    constexpr int kChunkFrames = 2048;
    if (g_wave_scratch.size() < static_cast<size_t>(kChunkFrames)) {
        g_wave_scratch.resize(static_cast<size_t>(kChunkFrames));
    }

    const float scale16 = kWave24Scale * h->vol_gain * 32767.0f;

    int last_non_silent_bucket = -1;
    int max_abs_peak = 0;

    int current_bucket = 0;
    int16_t b_min = 32767;
    int16_t b_max = -32768;
    bool b_has_sample = false;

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
        const int abs_peak = std::max(std::abs(static_cast<int>(mn)), std::abs(static_cast<int>(mx)));
        if (abs_peak > max_abs_peak) max_abs_peak = abs_peak;
        if (abs_peak >= silence_threshold) last_non_silent_bucket = bucket_idx;
        b_min = 32767;
        b_max = -32768;
        b_has_sample = false;
    };

    while (frames_done < total_frames && current_bucket < target_buckets) {
        const int chunk = static_cast<int>(std::min<int64_t>(kChunkFrames, total_frames - frames_done));
        memset(g_wave_scratch.data(), 0, static_cast<size_t>(chunk) * sizeof(WAVE_32BS));
        h->player->Render(static_cast<UINT32>(chunk), g_wave_scratch.data());

        for (int i = 0; i < chunk; ++i) {
            const float mono_f = (static_cast<float>(g_wave_scratch[i].L) + static_cast<float>(g_wave_scratch[i].R)) * 0.5f * scale16;
            const int32_t clamped = std::max<int32_t>(-32768, std::min<int32_t>(32767, static_cast<int32_t>(std::lrintf(mono_f))));
            const int16_t s = static_cast<int16_t>(clamped);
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
    }

    if (any_note_on) {
        h->player->SetRegWriteCallback(nullptr, nullptr);
    }

    if (b_has_sample && current_bucket < target_buckets) {
        flush_bucket(current_bucket);
        ++current_bucket;
    }

    stats_out[0] = current_bucket;
    stats_out[1] = last_non_silent_bucket;
    stats_out[2] = max_abs_peak;
    stats_out[3] = 0;
    return 0;
}

CS_EXPORT int cs_probe_tracks(
    VgmHandle* h,
    int start_track,
    int count,
    int /* probe_msec */,
    int /* p2p_threshold */,
    uint8_t* active_out
) {
    if (!h || !active_out || count <= 0) return 1;
    for (int i = 0; i < count; ++i) {
        active_out[i] = (start_track + i == 0) ? 1 : 0;
    }
    return 0;
}

} // extern "C"

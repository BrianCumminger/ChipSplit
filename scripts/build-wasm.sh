#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [ -f "$HOME/emsdk/emsdk_env.sh" ]; then
  # shellcheck disable=SC1091
  source "$HOME/emsdk/emsdk_env.sh" >/dev/null
else
  echo "Error: ~/emsdk/emsdk_env.sh not found in WSL2." >&2
  exit 1
fi

mkdir -p "$ROOT_DIR/src/gme/generated" "$ROOT_DIR/public/wasm"

EXPORTED_FUNCTIONS='[
  "_malloc",
  "_free",
  "_cs_last_error",
  "_cs_open",
  "_cs_close",
  "_cs_track_count",
  "_cs_start_track",
  "_cs_load_track_info",
  "_cs_info_length",
  "_cs_info_intro_length",
  "_cs_info_loop_length",
  "_cs_info_play_length",
  "_cs_info_fade_length",
  "_cs_info_system",
  "_cs_info_game",
  "_cs_info_song",
  "_cs_info_author",
  "_cs_info_copyright",
  "_cs_info_comment",
  "_cs_info_dumper",
  "_cs_voice_count",
  "_cs_voice_name",
  "_cs_mute_voices",
  "_cs_set_mute_bytes",
  "_cs_set_tempo",
  "_cs_tell_ms",
  "_cs_seek_ms",
  "_cs_play_f32",
  "_cs_snapshot_size",
  "_cs_save_snapshot",
  "_cs_load_snapshot",
  "_cs_voice_supports_note_on",
  "_cs_note_on_count",
  "_cs_copy_note_on_events",
  "_cs_scan_peaks",
  "_cs_probe_tracks"
]'
EXPORTED_FLAT="$(echo "$EXPORTED_FUNCTIONS" | tr -d ' \n')"

# ==============================================================================
# 1. Build libgme -> chipsplit-gme.wasm
# ==============================================================================
GME_BUILD_DIR="/tmp/chipsplit-gme-wasm-build"
mkdir -p "$GME_BUILD_DIR"

echo "[ChipSplit] Configuring libgme with Emscripten..."
emcmake cmake -S "$ROOT_DIR/native/gme" -B "$GME_BUILD_DIR" \
  -DCMAKE_BUILD_TYPE=Release \
  -DGME_BUILD_SHARED=OFF \
  -DGME_BUILD_STATIC=ON \
  -DGME_BUILD_EXAMPLES=OFF \
  -DGME_BUILD_TESTING=OFF \
  -DGME_ZLIB=OFF \
  -DGME_YM2612_EMU=GENS \
  -DCMAKE_C_FLAGS="-O3 -sUSE_ZLIB=1 -DHAVE_ZLIB_H" \
  -DCMAKE_CXX_FLAGS="-O3 -sUSE_ZLIB=1 -DHAVE_ZLIB_H"

echo "[ChipSplit] Building libgme static library..."
cmake --build "$GME_BUILD_DIR" --target gme_static -j"$(nproc)"

echo "[ChipSplit] Linking chipsplit-gme WASM module..."
em++ -O3 \
  -std=c++17 \
  -fno-rtti \
  -fno-exceptions \
  -sUSE_ZLIB=1 \
  -DHAVE_ZLIB_H \
  -I"$ROOT_DIR/native/gme" \
  -I"$GME_BUILD_DIR/gme" \
  "$ROOT_DIR/native/chipsplit_gme.cpp" \
  "$GME_BUILD_DIR/gme/libgme.a" \
  -o "$GME_BUILD_DIR/chipsplit-gme.js" \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sEXPORT_NAME="createChipSplitGme" \
  -sENVIRONMENT="web,worker" \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=16777216 \
  -sTEXTDECODER=1 \
  -sWASM_ASYNC_COMPILATION=1 \
  -sEXPORTED_FUNCTIONS="$EXPORTED_FLAT" \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8","HEAP16","HEAP32","HEAPF32","UTF8ToString"]'

cp "$GME_BUILD_DIR/chipsplit-gme.js" "$ROOT_DIR/src/gme/generated/chipsplit-gme.js"
cp "$GME_BUILD_DIR/chipsplit-gme.wasm" "$ROOT_DIR/public/wasm/chipsplit-gme.wasm"

# ==============================================================================
# 2. Build libvgm -> chipsplit-vgm.wasm
# ==============================================================================
VGM_BUILD_DIR="/tmp/chipsplit-vgm-wasm-build"
mkdir -p "$VGM_BUILD_DIR"

echo "[ChipSplit] Configuring libvgm with Emscripten..."
emcmake cmake -S "$ROOT_DIR/native/libvgm" -B "$VGM_BUILD_DIR" \
  -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_LIBAUDIO=OFF \
  -DBUILD_LIBEMU=ON \
  -DBUILD_LIBPLAYER=ON \
  -DSNDEMU_C6280_MAME=ON \
  -DSNDEMU_C6280_OOTAKE=OFF \
  -DBUILD_TESTS=OFF \
  -DBUILD_PLAYER=OFF \
  -DBUILD_VGM2WAV=OFF \
  -DUSE_SANITIZERS=OFF \
  -DUTIL_THREADING=OFF \
  -DUTIL_LOADERS=ON \
  -DUTIL_CHARSET_CONV=ON \
  -DUTIL_CHARCNV_ICONV=ON \
  -DUTIL_CHARCNV_WINAPI=OFF \
  -DCMAKE_C_FLAGS="-O3 -sUSE_ZLIB=1" \
  -DCMAKE_CXX_FLAGS="-O3 -fno-rtti -fno-exceptions -sUSE_ZLIB=1"

echo "[ChipSplit] Building libvgm static libraries (vgm-utils, vgm-emu, vgm-player)..."
cmake --build "$VGM_BUILD_DIR" --target vgm-player -j"$(nproc)"

echo "[ChipSplit] Linking chipsplit-vgm WASM module..."
em++ -O3 \
  -std=c++17 \
  -fno-rtti \
  -fno-exceptions \
  -sUSE_ZLIB=1 \
  -I"$ROOT_DIR/native/libvgm" \
  "$ROOT_DIR/native/chipsplit_vgm.cpp" \
  "$VGM_BUILD_DIR/bin/libvgm-player.a" \
  "$VGM_BUILD_DIR/bin/libvgm-emu.a" \
  "$VGM_BUILD_DIR/bin/libvgm-utils.a" \
  -o "$VGM_BUILD_DIR/chipsplit-vgm.js" \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sEXPORT_NAME="createChipSplitVgm" \
  -sENVIRONMENT="web,worker" \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=33554432 \
  -sTEXTDECODER=1 \
  -sWASM_ASYNC_COMPILATION=1 \
  -sEXPORTED_FUNCTIONS="$EXPORTED_FLAT" \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8","HEAP16","HEAP32","HEAPF32","UTF8ToString"]'

cp "$VGM_BUILD_DIR/chipsplit-vgm.js" "$ROOT_DIR/src/gme/generated/chipsplit-vgm.js"
cp "$VGM_BUILD_DIR/chipsplit-vgm.wasm" "$ROOT_DIR/public/wasm/chipsplit-vgm.wasm"

echo "[ChipSplit] Built WASM modules:"
ls -lh \
  "$ROOT_DIR/src/gme/generated/chipsplit-gme.js" \
  "$ROOT_DIR/public/wasm/chipsplit-gme.wasm" \
  "$ROOT_DIR/src/gme/generated/chipsplit-vgm.js" \
  "$ROOT_DIR/public/wasm/chipsplit-vgm.wasm"

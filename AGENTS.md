# AGENTS.md

Guidance for coding agents working in **ChipSplit**.

## Overview

A 100% client-side Vanilla TypeScript + Vite multi-track chiptune player and transcription workbench (companion app to **FF1MusicEditor** / MagicalLute). Opens chiptune files, analyzes per-channel downsampled waveforms and hardware note-on events in background Web Workers, and plays live multi-voice emulation through a Web Audio `AudioWorklet` with per-channel Mute/Solo, Cakewalk-style track collapse, pitch-preserving speed control, and fast seeking.

- **Runtime dependencies:** `node-unrar-js` (WASM RAR unpacker for SNES `.rsn` archives). Everything else uses native Web Audio (`AudioWorklet`), Web Workers, HTML5 Canvas, `<dialog>`, and `localStorage`.
- **Dev toolchain:** TypeScript (`~7.0.2`), Vite (`^8.4.3`, dev server on port `6060`), Vitest (`^5.1.2`) running natively on Windows.
- **Native WASM toolchain:** Emscripten (`~/emsdk`) inside WSL2 (`Ubuntu-24.04`), used **only** when modifying `native/` C/C++ sources via `npm run build:wasm`.

## Commands

```bash
npm run dev         # Start Vite dev server (http://localhost:6060)
npm test            # Run all Vitest unit & WASM integration tests (once)
npm run build       # Type-check with tsc and build production bundle into dist/
npm run build:wasm  # Rebuild chipsplit-gme.wasm & chipsplit-vgm.wasm via WSL2 Emscripten
```

Always run `npm test` and `npm run build` before finishing code changes. Only run `npm run build:wasm` when files under `native/` or `scripts/build-wasm.sh` change.

## Architecture

| Path | Responsibility |
| --- | --- |
| `src/types/` | Shared domain contracts (`EngineBackend`, `FileCatalog`, `SongAnalysis`, `ChannelPeaks`, `DurationPlan`, `SpcCheckpoint`, `TrackUiState`). |
| `src/gme/` | Format definitions & backend routing (`formats.ts`), duration/fadeout planning (`duration.ts`), Pass-1 peak normalization (`normalize.ts`), `.rsn` RAR extraction (`rsn-extractor.ts`), shared WASM compile/cache loader (`wasm-loader.ts`), unified `GmeSession` wrapper (`gme-session.ts`), and Emscripten JS glue (`generated/`). |
| `src/audio/` | Live `AudioWorklet` processor (`gme-worklet.ts`), main-thread `GmeAudioPlayer` controller (`player.ts`), typed worker protocol (`protocol.ts`), and worklet ambient globals (`worklet-globals.d.ts`). |
| `src/analysis/` | Parallel Web Worker pool (`analyzer.ts`), Pass-1/Pass-2 worker (`analysis-worker.ts`) for subsong probing, peak normalization, silence trimming, SPC checkpoints, per-channel waveform peaks, and hardware key-on capture. |
| `src/ui/` | Main DAW player UI (`player-view/index.ts`, `player-view/player-view.html`, `player-view/about.html`, `player-view/licenses.html`), HTML5 Canvas timeline ruler & waveform renderer (`waveform-renderer.ts`), subsong picker modal with live audio preview (`subsong-dialog.ts`), drag-and-drop overlay & cosmetic format badges (`drop-overlay.ts`), time formatting (`format-time.ts`), and template helper (`template.ts`). |
| `src/version.ts` | Build-date version constant (`__APP_VERSION__` injected as `YYYY.MM.DD` in `vite.config.ts`). |
| `src/assets/icons/` | Transport SVG icons (shared look & feel with FF1MusicEditor). |
| `native/` | Unified C ABI wrappers (`chipsplit_gme.cpp`, `chipsplit_vgm.cpp`) plus patched vendored `native/gme/` (`game-music-emu 0.6.6`) and `native/libvgm/`. |
| `public/wasm/` | Compiled WASM binaries (`chipsplit-gme.wasm`, `chipsplit-vgm.wasm`) copied here by `scripts/build-wasm.sh`. |
| `scripts/` | Windows-to-WSL2 Emscripten build bridge (`build-wasm.ps1`, `build-wasm.sh`). |

## Supported Formats & Backend Routing

Routing lives exclusively in `src/gme/formats.ts` (`detectEngineBackend`):

- **`libvgm` (`chipsplit-vgm.wasm`)**: `.vgm`, `.vgz`, `.s98`, `.dro` (and magic-header fallback for `Vgm `, `S98`, `DBRAWOPL`, or extensionless gzip).
- **`node-unrar-js` → `libgme`**: `.rsn` (unpacked in `src/gme/rsn-extractor.ts` into `FileCatalog.trackFiles`, each played as track `0` in `libgme`).
- **`libgme` (`chipsplit-gme.wasm`)**: `.nsf`, `.nsfe`, `.spc`, `.gbs`, `.gym`, `.hes`, `.ay`, `.sap`, `.kss`.

## Native WASM & Audio Engine Invariants

- **Identical C ABI:** Both `native/chipsplit_gme.cpp` and `native/chipsplit_vgm.cpp` export the exact same `cs_*` functions (`EXPORTED_FUNCTIONS` in `scripts/build-wasm.sh`) so `GmeSession`, `gme-worklet.ts`, and `analysis-worker.ts` are backend-agnostic.
- **WASM instantiation in Worklet & Workers:** The main thread fetches and compiles each `.wasm` once into a `WebAssembly.Module` (`loadCompiledEngineWasm` in `src/gme/wasm-loader.ts`) and transfers it via `postMessage` into `AudioWorklet` and Web Workers, instantiating through Emscripten's `instantiateWasm` hook. Never call `fetch()` inside `AudioWorkletGlobalScope`, and keep compatibility with `base: './'` in `vite.config.ts`.
- **Musical time vs. wall-clock time:**
  - In `libgme`, `gme_tell_scaled()` / `gme_seek_scaled()` track musical position independent of playback tempo. `Music_Emu`'s built-in `autoload_playback_limit` and `ignore_silence` are disabled so fadeouts are applied cleanly in `gme-worklet.ts` via `computeFadeGain()` against musical time.
  - In `libvgm`, `Tick2Second()` scales with `pbSpeed`, so `chipsplit_vgm.cpp` computes musical time directly from `ticks * (tickRateMul / tickRateDiv)` in `PLR_SONG_INFO`.
- **Multi-voice muting (> 32 voices):** Use `cs_set_mute_bytes()` (one byte per voice) rather than 32-bit bitmasks so multi-chip VGM/S98 files with more than 32 channels mute accurately.
- **`libvgm` gotchas:**
  - `VGMPlayer::Render()` **accumulates (`+=`)** into `WAVE_32BS` buffers — always `memset(0)` before calling `Render()`.
  - `GetSongDeviceInfo()` returns `0x01` when playing (not `0x00`); check `>= 0x80` for errors.
  - `libvgm` C++ targets must be built with `-fno-rtti -fno-exceptions` in `scripts/build-wasm.sh` to match the Emscripten link flags.
  - Build directories live on the Linux filesystem inside WSL2 (`/tmp/chipsplit-*-wasm-build`) for build performance.
- **Vendored library patches:**
  - `native/gme/`: SNES SPC ~67 KB savestate snapshots (`Spc_Dsp`, `Snes_Spc`, `Spc_Emu`, `Music_Emu`), public `Music_Emu::current_tempo()`, SNES S-DSP `KON` note-on latch, and Game Boy `NRx4` trigger latch (`Gb_Apu`, `Gbs_Emu`).
  - `native/libvgm/`: Zero-overhead-when-null `SetRegWriteCallback` on `PlayerBase`, `VGMPlayer`, `S98Player`, and `DROPlayer` for Pass-1 hardware Key-On capture, plus `Ootake_PSG` removed/disabled in favor of the `BSD-3-Clause` MAME `HuC6280` core (`c6280_mame.c`).

## Analysis, Playback & Transcription Invariants

- **Minimal-memory waveform model:** Do not buffer full rendered PCM tracks. Analysis computes downsampled Int16 min/max peaks (200 buckets/sec per voice) once in background workers; playback runs live emulation in `AudioWorklet`.
- **Duration, fadeout & silence trimming (`src/gme/duration.ts`):**
  - Default render length is **3:00** when metadata has no duration (user-editable in toolbar).
  - Looping tracks play intro + 1 loop + 4s overhang + 10s fadeout.
  - Short tracks/fanfares with trailing silence across all voices are trimmed ~2.5s into the silence.
  - Completely silent channels are hidden by default after analysis (reversible via **Show Silent**).
  - Multi-track archives (e.g., 256-track `.hes`) probe tracks in parallel to filter out silent subsongs in the picker (with a **Show silent** toggle).
- **Pass-1 peak normalization (`src/gme/normalize.ts`):** Computes a single song-wide pre-gain targeting −1.5 dB (capped at +21.6 dB) and applies it consistently across trailing-silence detection, waveform generation, silent-channel detection, and live playback (toggleable live via **Normalize**).
- **Playback speed:** Range is **10%–125%** (`0.10×`–`1.25×` in `0.05×` steps), clamped in `src/audio/player.ts`.
- **Hardware Note-On / Key-On LEDs:** **Never fake note-on indicators from waveform amplitude.** Only show the indicator LED on channels whose chip has genuine hardware Key-On register hooks (SNES S-DSP `KON`, Game Boy `NRx4`, Yamaha FM chips, and hooked PCM chips in `chipsplit_vgm.cpp`). Hide the LED on PSG/wavetable chips without hardware Key-On (`SN76489`, `AY8910`/`YM2149`, `K051649`, NES, HuC6280, POKEY).

## Code & UI Conventions

- **No UI framework:** Vanilla TypeScript + Vite matching FF1MusicEditor's dark studio aesthetic (`--radius-ui: 0px`, shared `.ui-surface`, `.btn`, `.ui-field` primitives in `src/style.css`). Keep main view HTML in `src/ui/player-view/player-view.html` imported via `?raw` and mounted with `mountTemplate()`.
- **TypeScript settings (`tsconfig.json`):** `strict`, `noUnusedLocals`, `noUnusedParameters`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `noFallthroughCasesInSwitch`.
- **Decoupled format display list:** `DISPLAY_FORMATS` in `src/ui/drop-overlay.ts` is purely cosmetic for the empty state and drag-and-drop popup and must remain decoupled from `SUPPORTED_FORMATS` / `detectEngineBackend` in `src/gme/formats.ts`. Preserve user customizations in `src/ui/drop-overlay.ts` and `index.html`.
- **Focus & keyboard UX (`src/ui/player-view/index.ts`):**
  - Range sliders, checkboxes, and pointer-clicked buttons blur immediately so `Space` always toggles Play/Pause without triggering focused toolbar controls.
  - `Left` / `Right` step the playhead by `Math.max(1000 / pixelsPerSecond, 1000 / 60)` ms (1 pixel, or 1 60 Hz frame when zoomed past 60 px/s); `Ctrl + Left/Right` step by 5s (`+Shift` = 1s); `Home` / `End` jump to start / end.
  - **Return on Pause** is persisted in `localStorage` (`chipsplit:return-on-pause`), draws a medium-gray dashed vertical line only during playback, leaves scroll unchanged if the start position is still visible on screen, and scrolls the start position to 25% from the left edge if it went off screen.
  - Horizontal **Zoom** always keeps the playhead in view; **V-Zoom** sits on the far left of the bottom bar with a **Fit** button and auto-fits on song open without going below `MIN_VZOOM` (`44px`).
  - Mute active is red, Solo active is green, and hovering Mute/Solo highlights the border in its active color.
  - Add every new `<dialog>` to `isAnyModalOpen()` in `src/ui/player-view/index.ts` so background keyboard shortcuts (`Space`, arrows, `Home`/`End`) are suppressed while a modal is open, and keep `src/ui/player-view/licenses.html` up to date when adding or removing third-party libraries/assets.
- **No unsolicited `git init`:** Leave git initialization and repository management to the user unless explicitly requested.

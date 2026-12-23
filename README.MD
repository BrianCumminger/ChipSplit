# ChipSplit

**ChipSplit** is a browser based chiptune playback and analysis application geared towards transcription and learning.

[Open ChipSplit now](https://briancumminger.github.io/ChipSplit/)

![Screenshot](src/assets/screenshots/screenshot.png)
## Features
* Supports .nsf/.nsfe/.spc/.rsn/.gbs/.vgm/.vgz/.s98/.dro/.gym/.hes/.ay/.sap/.kss
* Track muting/soloing
* Pitch preserving speed control
* Subsong selector with preview for applicable formats

ChipSplit is memory efficient too. When loading a song, one instance of the appropriate playback library is started for each track and played through to build a preview waveform (200 samples per second). Playback is done using live emulation, so no PCM data is ever stored on disk or in memory. Some systems like SNES SPC playback are also snapshotted every 15 seconds (think emulator save states) to allow for faster random seeking.

## License
ChipSplit's original application source code is released under the [MIT License](LICENSE).

Bundled third-party libraries and visual assets remain under their respective licenses:
* **Game_Music_Emu (`libgme` 0.6.6, modified)** (`native/gme/`, `chipsplit-gme.wasm`) — [GNU Lesser General Public License v2.1+](native/gme/license.txt)
* **`libvgm` (modified) & sound emulation cores** (`native/libvgm/`, `chipsplit-vgm.wasm`) — [GNU General Public License v2.0](native/gme/license.gpl2.txt), LGPL-2.1+, BSD-3-Clause, and MIT
* **`node-unrar-js` & RARLAB UnRAR** (`unrar.wasm`) — MIT License / freeware RARLAB UnRAR license
* **zlib, Emscripten runtime, and transport icons** (Material Symbols, Material Design Icons, and IconOven) — zlib, MIT / NCSA, and Apache-2.0 / MIT

See `native/` for modified C/C++ library sources, `scripts/build-wasm.sh` for WebAssembly rebuild instructions, and the in-app **Licences** dialog for full attributions and license texts.
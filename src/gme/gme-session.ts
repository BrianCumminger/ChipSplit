import type { SpcCheckpoint, TrackMetadata } from '../types/index.ts';
import type { ChipSplitEngineModule } from './generated/chipsplit-gme.js';

export interface PeakScanResult {
  readonly min: Int16Array;
  readonly max: Int16Array;
  readonly bucketsWritten: number;
  readonly lastNonSilentBucket: number;
  readonly maxAbsPeak: number;
  readonly checkpoints: SpcCheckpoint[];
  /** Per-voice sorted hardware key-on timestamps (ms), or null for voices without note-on hooks. */
  readonly noteOnTimesByVoice?: (Int32Array | null)[];
}

export interface PeakScanOptions {
  readonly totalMsec: number;
  readonly bucketsPerSec: number;
  readonly silenceThreshold: number;
  readonly captureCheckpoints?: boolean;
  readonly checkpointIntervalMs?: number;
  readonly captureNoteOn?: boolean;
}

/**
 * Typed wrapper around a single emulator handle inside either `chipsplit-gme` or `chipsplit-vgm`.
 * Both WASM backends share the same C ABI.
 */
export class GmeSession {
  private readonly mod: ChipSplitEngineModule;
  private emu = 0;
  private leftPtr = 0;
  private rightPtr = 0;
  private allocatedFrames = 0;
  private mutePtr = 0;
  private muteCap = 0;

  constructor(mod: ChipSplitEngineModule) {
    this.mod = mod;
  }

  open(fileBytes: Uint8Array, sampleRate: number): void {
    this.close();
    const ptr = this.mod._malloc(fileBytes.byteLength);
    if (!ptr) {
      throw new Error('Failed to allocate WASM memory for music file');
    }
    try {
      this.mod.HEAPU8.set(fileBytes, ptr);
      const emu = this.mod._cs_open(ptr, fileBytes.byteLength, sampleRate);
      if (!emu) {
        throw new Error(this.lastError() || 'Unsupported or corrupt chiptune file');
      }
      this.emu = emu;
    } finally {
      this.mod._free(ptr);
    }
  }

  isOpen(): boolean {
    return this.emu !== 0;
  }

  getTrackCount(): number {
    this.assertOpen();
    return this.mod._cs_track_count(this.emu);
  }

  getTrackMetadata(trackIndex: number): TrackMetadata {
    this.assertOpen();
    const rc = this.mod._cs_load_track_info(this.emu, trackIndex);
    if (rc !== 0) {
      throw new Error(this.lastError() || `Failed to read metadata for track ${trackIndex + 1}`);
    }
    const m = this.mod;
    return {
      trackIndex,
      system: m.UTF8ToString(m._cs_info_system()).trim(),
      game: m.UTF8ToString(m._cs_info_game()).trim(),
      song: m.UTF8ToString(m._cs_info_song()).trim(),
      author: m.UTF8ToString(m._cs_info_author()).trim(),
      copyright: m.UTF8ToString(m._cs_info_copyright()).trim(),
      comment: m.UTF8ToString(m._cs_info_comment()).trim(),
      dumper: m.UTF8ToString(m._cs_info_dumper()).trim(),
      lengthMs: m._cs_info_length(),
      introLengthMs: m._cs_info_intro_length(),
      loopLengthMs: m._cs_info_loop_length(),
      playLengthMs: m._cs_info_play_length(),
      fadeLengthMs: m._cs_info_fade_length(),
    };
  }

  startTrack(trackIndex: number): void {
    this.assertOpen();
    const rc = this.mod._cs_start_track(this.emu, trackIndex);
    if (rc !== 0) {
      throw new Error(this.lastError() || `Failed to start track ${trackIndex + 1}`);
    }
  }

  getVoiceNames(): string[] {
    this.assertOpen();
    const count = this.mod._cs_voice_count(this.emu);
    const names: string[] = [];
    for (let i = 0; i < count; i++) {
      const raw = this.mod.UTF8ToString(this.mod._cs_voice_name(this.emu, i)).trim();
      names.push(raw || `Channel ${i + 1}`);
    }
    return names;
  }

  setMuteMask(mask: number): void {
    if (!this.emu) return;
    this.mod._cs_mute_voices(this.emu, mask | 0);
  }

  /** Sets per-voice mute state for an arbitrary number of voices (supports >32 VGM channels). */
  setMuteBytes(muted: Uint8Array): void {
    if (!this.emu || muted.length === 0) return;
    this.ensureMuteBuffer(muted.length);
    this.mod.HEAPU8.set(muted, this.mutePtr);
    this.mod._cs_set_mute_bytes(this.emu, this.mutePtr, muted.length);
  }

  /** Mutes every voice except `voiceIndex`. */
  soloVoice(voiceIndex: number, voiceCount: number): void {
    const muted = new Uint8Array(voiceCount);
    muted.fill(1);
    if (voiceIndex >= 0 && voiceIndex < voiceCount) {
      muted[voiceIndex] = 0;
    }
    this.setMuteBytes(muted);
  }

  setTempo(tempo: number): void {
    if (!this.emu) return;
    const clamped = Math.max(0.1, Math.min(4.0, tempo));
    this.mod._cs_set_tempo(this.emu, clamped);
  }

  tellMs(): number {
    if (!this.emu) return 0;
    return this.mod._cs_tell_ms(this.emu);
  }

  seekMs(msec: number): void {
    this.assertOpen();
    const rc = this.mod._cs_seek_ms(this.emu, Math.max(0, Math.round(msec)));
    if (rc !== 0) {
      throw new Error(this.lastError() || 'Seek failed');
    }
  }

  snapshotSize(): number {
    return this.emu ? this.mod._cs_snapshot_size(this.emu) : 0;
  }

  getVoiceNoteOnSupport(voiceCount: number): boolean[] {
    const out: boolean[] = [];
    for (let i = 0; i < voiceCount; i++) {
      out.push(this.emu ? this.mod._cs_voice_supports_note_on(this.emu, i) === 1 : false);
    }
    return out;
  }

  loadSnapshot(data: Uint8Array, timeMs: number): boolean {
    if (!this.emu || data.byteLength === 0) return false;
    const ptr = this.mod._malloc(data.byteLength);
    if (!ptr) return false;
    try {
      this.mod.HEAPU8.set(data, ptr);
      return this.mod._cs_load_snapshot(this.emu, ptr, data.byteLength, Math.round(timeMs)) === 1;
    } finally {
      this.mod._free(ptr);
    }
  }

  /**
   * Renders stereo float frames directly into `leftOut` and `rightOut` and returns
   * the current musical playback position in milliseconds.
   */
  playF32(leftOut: Float32Array, rightOut: Float32Array): number {
    this.assertOpen();
    const frames = leftOut.length;
    this.ensureAudioBuffers(frames);
    const posMs = this.mod._cs_play_f32(this.emu, this.leftPtr, this.rightPtr, frames);
    const f32 = this.mod.HEAPF32;
    const lOff = this.leftPtr >> 2;
    const rOff = this.rightPtr >> 2;
    leftOut.set(f32.subarray(lOff, lOff + frames));
    rightOut.set(f32.subarray(rOff, rOff + frames));
    return posMs;
  }

  scanPeaks(options: PeakScanOptions): PeakScanResult {
    this.assertOpen();
    const maxBuckets = Math.max(1, Math.ceil((options.totalMsec / 1000) * options.bucketsPerSec) + 2);
    const minPtr = this.mod._malloc(maxBuckets * 2);
    const maxPtr = this.mod._malloc(maxBuckets * 2);
    const statsPtr = this.mod._malloc(4 * 4);

    const snapSize = options.captureCheckpoints ? this.snapshotSize() : 0;
    const cpInterval = options.checkpointIntervalMs ?? 25_000;
    const maxCheckpoints = snapSize > 0 && cpInterval > 0
      ? Math.max(0, Math.floor(options.totalMsec / cpInterval) + 1)
      : 0;

    let cpBufPtr = 0;
    let cpTimesPtr = 0;
    if (snapSize > 0 && maxCheckpoints > 0) {
      cpBufPtr = this.mod._malloc(snapSize * maxCheckpoints);
      cpTimesPtr = this.mod._malloc(maxCheckpoints * 4);
    }

    const voiceCount = this.mod._cs_voice_count(this.emu);
    const voiceNoteOnSupport = options.captureNoteOn
      ? this.getVoiceNoteOnSupport(voiceCount)
      : [];
    const wantNoteOn = voiceNoteOnSupport.some(Boolean);

    try {
      const rc = this.mod._cs_scan_peaks(
        this.emu,
        Math.round(options.totalMsec),
        options.bucketsPerSec,
        options.silenceThreshold,
        minPtr,
        maxPtr,
        maxBuckets,
        cpBufPtr,
        cpTimesPtr,
        maxCheckpoints,
        cpInterval,
        wantNoteOn ? 1 : 0,
        statsPtr,
      );
      if (rc !== 0) {
        throw new Error(this.lastError() || 'Peak scan failed');
      }

      const statsOff = statsPtr >> 2;
      const bucketsWritten = this.mod.HEAP32[statsOff];
      const lastNonSilentBucket = this.mod.HEAP32[statsOff + 1];
      const maxAbsPeak = this.mod.HEAP32[statsOff + 2];
      const checkpointsSaved = this.mod.HEAP32[statsOff + 3];

      const minOff = minPtr >> 1;
      const maxOff = maxPtr >> 1;
      const min = new Int16Array(bucketsWritten);
      const max = new Int16Array(bucketsWritten);
      min.set(this.mod.HEAP16.subarray(minOff, minOff + bucketsWritten));
      max.set(this.mod.HEAP16.subarray(maxOff, maxOff + bucketsWritten));

      let noteOnTimesByVoice: (Int32Array | null)[] | undefined;
      if (wantNoteOn) {
        const lists: (number[] | null)[] = voiceNoteOnSupport.map((supported) =>
          supported ? [] : null,
        );
        const eventCount = this.mod._cs_note_on_count(this.emu);
        if (eventCount > 0) {
          const timesPtr = this.mod._malloc(eventCount * 4);
          const voicesPtr = this.mod._malloc(eventCount * 4);
          try {
            const copied = this.mod._cs_copy_note_on_events(
              this.emu,
              timesPtr,
              voicesPtr,
              eventCount,
            );
            const tOff = timesPtr >> 2;
            const vOff = voicesPtr >> 2;
            const heap32 = this.mod.HEAP32;
            for (let i = 0; i < copied; i++) {
              const v = heap32[vOff + i];
              const list = v >= 0 && v < lists.length ? lists[v] : null;
              if (list) {
                list.push(heap32[tOff + i]);
              }
            }
          } finally {
            this.mod._free(timesPtr);
            this.mod._free(voicesPtr);
          }
        }
        noteOnTimesByVoice = lists.map((list) => (list ? Int32Array.from(list) : null));
      }

      const checkpoints: SpcCheckpoint[] = [];
      if (snapSize > 0 && checkpointsSaved > 0 && cpBufPtr && cpTimesPtr) {
        const timesOff = cpTimesPtr >> 2;
        for (let i = 0; i < checkpointsSaved; i++) {
          const timeMs = this.mod.HEAP32[timesOff + i];
          const start = cpBufPtr + i * snapSize;
          const copy = new Uint8Array(snapSize);
          copy.set(this.mod.HEAPU8.subarray(start, start + snapSize));
          checkpoints.push({ timeMs, data: copy });
        }
      }

      return {
        min,
        max,
        bucketsWritten,
        lastNonSilentBucket,
        maxAbsPeak,
        checkpoints,
        noteOnTimesByVoice,
      };
    } finally {
      this.mod._free(minPtr);
      this.mod._free(maxPtr);
      this.mod._free(statsPtr);
      if (cpBufPtr) this.mod._free(cpBufPtr);
      if (cpTimesPtr) this.mod._free(cpTimesPtr);
    }
  }

  probeTracks(
    startTrack: number,
    count: number,
    probeMsec = 3_000,
    p2pThreshold = 64,
  ): Uint8Array {
    this.assertOpen();
    if (count <= 0) return new Uint8Array(0);
    const outPtr = this.mod._malloc(count);
    if (!outPtr) {
      throw new Error('Failed to allocate WASM memory for track probe');
    }
    try {
      const rc = this.mod._cs_probe_tracks(
        this.emu,
        startTrack,
        count,
        probeMsec,
        p2pThreshold,
        outPtr,
      );
      if (rc !== 0) {
        throw new Error(this.lastError() || 'Track audio probe failed');
      }
      const result = new Uint8Array(count);
      result.set(this.mod.HEAPU8.subarray(outPtr, outPtr + count));
      return result;
    } finally {
      this.mod._free(outPtr);
    }
  }

  close(): void {
    if (this.emu) {
      this.mod._cs_close(this.emu);
      this.emu = 0;
    }
  }

  dispose(): void {
    this.close();
    if (this.leftPtr) {
      this.mod._free(this.leftPtr);
      this.leftPtr = 0;
    }
    if (this.rightPtr) {
      this.mod._free(this.rightPtr);
      this.rightPtr = 0;
    }
    if (this.mutePtr) {
      this.mod._free(this.mutePtr);
      this.mutePtr = 0;
    }
    this.allocatedFrames = 0;
    this.muteCap = 0;
  }

  private ensureAudioBuffers(frames: number): void {
    if (this.allocatedFrames >= frames && this.leftPtr && this.rightPtr) return;
    if (this.leftPtr) this.mod._free(this.leftPtr);
    if (this.rightPtr) this.mod._free(this.rightPtr);
    this.leftPtr = this.mod._malloc(frames * 4);
    this.rightPtr = this.mod._malloc(frames * 4);
    this.allocatedFrames = frames;
  }

  private ensureMuteBuffer(len: number): void {
    if (this.muteCap >= len && this.mutePtr) return;
    if (this.mutePtr) this.mod._free(this.mutePtr);
    this.mutePtr = this.mod._malloc(len);
    this.muteCap = len;
  }

  private lastError(): string {
    const ptr = this.mod._cs_last_error();
    return ptr ? this.mod.UTF8ToString(ptr) : '';
  }

  private assertOpen(): void {
    if (!this.emu) {
      throw new Error('GmeSession is not open');
    }
  }
}

export interface ChipSplitEngineModule {
  HEAPU8: Uint8Array;
  HEAP16: Int16Array;
  HEAP32: Int32Array;
  HEAPF32: Float32Array;
  UTF8ToString(ptr: number): string;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  _cs_last_error(): number;
  _cs_open(dataPtr: number, size: number, sampleRate: number): number;
  _cs_close(emu: number): void;
  _cs_track_count(emu: number): number;
  _cs_start_track(emu: number, track: number): number;
  _cs_load_track_info(emu: number, track: number): number;
  _cs_info_length(): number;
  _cs_info_intro_length(): number;
  _cs_info_loop_length(): number;
  _cs_info_play_length(): number;
  _cs_info_fade_length(): number;
  _cs_info_system(): number;
  _cs_info_game(): number;
  _cs_info_song(): number;
  _cs_info_author(): number;
  _cs_info_copyright(): number;
  _cs_info_comment(): number;
  _cs_info_dumper(): number;
  _cs_voice_count(emu: number): number;
  _cs_voice_name(emu: number, voice: number): number;
  _cs_mute_voices(emu: number, mask: number): void;
  _cs_set_mute_bytes(emu: number, mutedPtr: number, count: number): void;
  _cs_set_tempo(emu: number, tempo: number): void;
  _cs_tell_ms(emu: number): number;
  _cs_seek_ms(emu: number, msec: number): number;
  _cs_play_f32(emu: number, leftPtr: number, rightPtr: number, frames: number): number;
  _cs_snapshot_size(emu: number): number;
  _cs_save_snapshot(emu: number, outPtr: number, outSize: number): number;
  _cs_load_snapshot(emu: number, inPtr: number, inSize: number, msec: number): number;
  _cs_voice_supports_note_on(emu: number, voice: number): number;
  _cs_note_on_count(emu: number): number;
  _cs_copy_note_on_events(
    emu: number,
    timesOutPtr: number,
    voicesOutPtr: number,
    maxEvents: number,
  ): number;
  _cs_scan_peaks(
    emu: number,
    totalMsec: number,
    bucketsPerSec: number,
    silenceThreshold: number,
    minOutPtr: number,
    maxOutPtr: number,
    maxBuckets: number,
    checkpointBufPtr: number,
    checkpointTimesPtr: number,
    maxCheckpoints: number,
    checkpointIntervalMs: number,
    captureNoteOn: number,
    statsOutPtr: number,
  ): number;
  _cs_probe_tracks(
    emu: number,
    startTrack: number,
    count: number,
    probeMsec: number,
    p2pThreshold: number,
    activeOutPtr: number,
  ): number;
}

export type ChipSplitGmeModule = ChipSplitEngineModule;

export interface CreateChipSplitEngineOptions {
  instantiateWasm?: (
    imports: WebAssembly.Imports,
    receiveInstance: (instance: WebAssembly.Instance, module?: WebAssembly.Module) => void,
  ) => WebAssembly.Exports;
}

declare function createChipSplitGme(
  options?: CreateChipSplitEngineOptions,
): Promise<ChipSplitEngineModule>;

export default createChipSplitGme;

export type EngineBackend = 'gme' | 'vgm';

export interface TrackMetadata {
  readonly trackIndex: number;
  readonly system: string;
  readonly game: string;
  readonly song: string;
  readonly author: string;
  readonly copyright: string;
  readonly comment: string;
  readonly dumper: string;
  /** File-specified total length in ms, or -1 if unknown. */
  readonly lengthMs: number;
  /** Intro length before loop in ms, or -1 if unknown. */
  readonly introLengthMs: number;
  /** Loop section length in ms, or -1 if unknown. */
  readonly loopLengthMs: number;
  /** Fallback play length in ms. */
  readonly playLengthMs: number;
  /** File-specified fade length in ms, or -1 if unknown. */
  readonly fadeLengthMs: number;
  /** False when quick audio probing confirmed the track produces no sound. */
  readonly hasAudio?: boolean;
}

export interface FileCatalog {
  readonly fileName: string;
  readonly fileBytes: Uint8Array;
  /**
   * When present (e.g. `.rsn` RAR archives of `.spc` files), each subsong entry
   * has its own standalone file bytes and plays at engine track index 0.
   */
  readonly trackFiles?: readonly Uint8Array[];
  readonly backend: EngineBackend;
  readonly trackCount: number;
  readonly system: string;
  readonly game: string;
  readonly author: string;
  readonly tracks: readonly TrackMetadata[];
}

export type DurationSource = 'loop' | 'metadata' | 'default' | 'custom';

export interface DurationPlan {
  readonly totalDurationMs: number;
  readonly fadeStartMs: number | null;
  readonly fadeDurationMs: number;
  readonly source: DurationSource;
  readonly trimmedSilence: boolean;
  readonly lastSoundMs: number | null;
}

export interface ChannelPeaks {
  readonly voiceIndex: number;
  readonly name: string;
  readonly color: string;
  /** Downsampled mono negative peaks (Int16, -32768..32767) at `bucketsPerSec` (post-normalization). */
  readonly min: Int16Array;
  /** Downsampled mono positive peaks (Int16, -32768..32767) at `bucketsPerSec` (post-normalization). */
  readonly max: Int16Array;
  /** Maximum absolute sample amplitude observed across the song (0..32767, post-normalization). */
  readonly peakAbs: number;
  /** True when the channel has no meaningful audio anywhere in the track. */
  readonly isSilent: boolean;
  /**
   * Sorted timestamps (in musical ms) of genuine hardware key-on / trigger events
   * when supported by the sound chip emulator (e.g. SNES S-DSP KON, Game Boy NRx4).
   * Undefined on systems without hardware note-on hooks (LED is hidden).
   */
  readonly noteOnTimesMs?: Int32Array;
}

export interface SpcCheckpoint {
  readonly timeMs: number;
  readonly data: Uint8Array;
}

export interface SongAnalysis {
  readonly fileName: string;
  readonly backend: EngineBackend;
  readonly trackIndex: number;
  readonly metadata: TrackMetadata;
  readonly durationPlan: DurationPlan;
  /** Raw full-mix peak amplitude from Pass 1 before normalization (0..32767). */
  readonly rawMaxAbsPeak: number;
  /** Calculated peak-normalization pre-gain multiplier (1.0 .. NORMALIZE_MAX_GAIN). */
  readonly normalizationGain: number;
  readonly bucketsPerSec: number;
  readonly bucketCount: number;
  readonly channels: readonly ChannelPeaks[];
  readonly checkpoints: readonly SpcCheckpoint[];
  readonly supportsCheckpoints: boolean;
}

export interface PlaybackSnapshot {
  readonly isPlaying: boolean;
  readonly positionMs: number;
  readonly durationMs: number;
  readonly speed: number;
  readonly preGain: number;
  readonly masterGain: number;
}

export interface TrackUiState {
  muted: boolean;
  soloed: boolean;
  collapsed: boolean;
}

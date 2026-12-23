import type { EngineBackend, SpcCheckpoint } from '../types/index.ts';

export const GME_WORKLET_PROCESSOR_NAME = 'chipsplit-gme-processor';

export type WorkletInMessage =
  | { type: 'initBackend'; backend: EngineBackend; wasmModule: WebAssembly.Module }
  | {
      type: 'load';
      backend: EngineBackend;
      fileBytes: Uint8Array;
      trackIndex: number;
      /** 0 means unlimited (used for live subsong preview). */
      durationMs: number;
      fadeStartMs: number | null;
      fadeDurationMs: number;
      mutedVoices: Uint8Array;
      speed: number;
      preGain: number;
      checkpoints: readonly SpcCheckpoint[];
      autoPlay: boolean;
    }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'stop' }
  | { type: 'seek'; positionMs: number }
  | { type: 'mute'; mutedVoices: Uint8Array }
  | { type: 'speed'; speed: number }
  | { type: 'preGain'; preGain: number }
  | { type: 'unload' };

export type WorkletOutMessage =
  | { type: 'backendReady'; backend: EngineBackend }
  | { type: 'loaded'; positionMs: number; isPlaying: boolean }
  | { type: 'position'; positionMs: number; isPlaying: boolean }
  | { type: 'ended'; positionMs: number }
  | { type: 'error'; message: string };

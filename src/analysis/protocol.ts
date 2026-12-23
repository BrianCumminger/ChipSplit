import type { EngineBackend, SpcCheckpoint, TrackMetadata } from '../types/index.ts';

export type WorkerRequest =
  | {
      type: 'inspect';
      requestId: number;
      backend: EngineBackend;
      wasmModule: WebAssembly.Module;
      fileBytes: Uint8Array;
    }
  | {
      type: 'inspectBatch';
      requestId: number;
      backend: EngineBackend;
      wasmModule: WebAssembly.Module;
      files: readonly { name: string; bytes: Uint8Array }[];
    }
  | {
      type: 'probeTracks';
      requestId: number;
      backend: EngineBackend;
      wasmModule: WebAssembly.Module;
      fileBytes: Uint8Array;
      startTrack: number;
      count: number;
      probeMsec: number;
      p2pThreshold: number;
    }
  | {
      type: 'pass1';
      requestId: number;
      backend: EngineBackend;
      wasmModule: WebAssembly.Module;
      fileBytes: Uint8Array;
      trackIndex: number;
      totalMsec: number;
      bucketsPerSec: number;
      silenceThreshold: number;
      checkpointIntervalMs: number;
    }
  | {
      type: 'scanVoice';
      requestId: number;
      backend: EngineBackend;
      wasmModule: WebAssembly.Module;
      fileBytes: Uint8Array;
      trackIndex: number;
      voiceIndex: number;
      voiceCount: number;
      totalMsec: number;
      bucketsPerSec: number;
      silenceThreshold: number;
      preGain: number;
      fadeStartMs: number | null;
      fadeDurationMs: number;
    };

export type WorkerResponse =
  | {
      type: 'inspectResult';
      requestId: number;
      trackCount: number;
      tracks: TrackMetadata[];
    }
  | {
      type: 'probeTracksResult';
      requestId: number;
      startTrack: number;
      active: Uint8Array;
    }
  | {
      type: 'pass1Result';
      requestId: number;
      metadata: TrackMetadata;
      voiceNames: string[];
      lastNonSilentBucket: number;
      bucketsWritten: number;
      rawMaxAbsPeak: number;
      normalizationGain: number;
      supportsCheckpoints: boolean;
      checkpoints: SpcCheckpoint[];
      noteOnTimesByVoice?: (Int32Array | null)[];
    }
  | {
      type: 'scanVoiceResult';
      requestId: number;
      voiceIndex: number;
      min: Int16Array;
      max: Int16Array;
      peakAbs: number;
    }
  | {
      type: 'error';
      requestId: number;
      message: string;
    };

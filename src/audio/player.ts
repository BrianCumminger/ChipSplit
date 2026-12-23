import { loadCompiledEngineWasm } from '../gme/wasm-loader.ts';
import type { EngineBackend, PlaybackSnapshot, SpcCheckpoint } from '../types/index.ts';
import gmeWorkletUrl from './gme-worklet.ts?worker&url';
import {
  GME_WORKLET_PROCESSOR_NAME,
  type WorkletInMessage,
  type WorkletOutMessage,
} from './protocol.ts';

export interface LoadPlaybackOptions {
  readonly backend: EngineBackend;
  readonly fileBytes: Uint8Array;
  readonly trackIndex: number;
  readonly durationMs: number;
  readonly fadeStartMs: number | null;
  readonly fadeDurationMs: number;
  readonly mutedVoices: Uint8Array;
  readonly speed: number;
  readonly preGain: number;
  readonly checkpoints: readonly SpcCheckpoint[];
  readonly autoPlay: boolean;
}

export type PlayerEventListener = (snapshot: PlaybackSnapshot) => void;
export type PlayerErrorListener = (message: string) => void;

/**
 * Main-thread Web Audio controller around `GmeWorkletProcessor`.
 * Lazily initializes whichever WASM backend (`gme` or `vgm`) is needed and supports
 * both full multi-track playback and lightweight subsong previewing.
 */
export class GmeAudioPlayer {
  private audioCtx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private masterGainNode: GainNode | null = null;
  private contextPromise: Promise<void> | null = null;
  private readonly backendInitPromises = new Map<EngineBackend, Promise<void>>();
  private readonly pendingBackendResolvers = new Map<
    EngineBackend,
    { resolve: () => void; reject: (err: Error) => void }
  >();

  private isPlaying = false;
  private positionMs = 0;
  private durationMs = 0;
  private speed = 1;
  private preGain = 1;
  private masterGain = 0.75;

  private readonly listeners = new Set<PlayerEventListener>();
  private readonly errorListeners = new Set<PlayerErrorListener>();

  onChange(listener: PlayerEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onError(listener: PlayerErrorListener): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  getSnapshot(): PlaybackSnapshot {
    return {
      isPlaying: this.isPlaying,
      positionMs: this.positionMs,
      durationMs: this.durationMs,
      speed: this.speed,
      preGain: this.preGain,
      masterGain: this.masterGain,
    };
  }

  async ensureStarted(): Promise<void> {
    if (!this.contextPromise) {
      this.contextPromise = this.initializeContext();
    }
    await this.contextPromise;
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
  }

  private async ensureBackendReady(backend: EngineBackend): Promise<void> {
    await this.ensureStarted();
    let promise = this.backendInitPromises.get(backend);
    if (!promise) {
      promise = (async () => {
        const wasmModule = await loadCompiledEngineWasm(backend);
        await new Promise<void>((resolve, reject) => {
          this.pendingBackendResolvers.set(backend, { resolve, reject });
          this.post({ type: 'initBackend', backend, wasmModule });
        });
      })();
      this.backendInitPromises.set(backend, promise);
    }
    await promise;
  }

  async load(options: LoadPlaybackOptions): Promise<void> {
    await this.ensureBackendReady(options.backend);
    this.durationMs = options.durationMs;
    this.speed = options.speed;
    this.preGain = options.preGain;
    this.positionMs = 0;
    this.isPlaying = options.autoPlay;

    this.post({
      type: 'load',
      backend: options.backend,
      fileBytes: options.fileBytes,
      trackIndex: options.trackIndex,
      durationMs: options.durationMs,
      fadeStartMs: options.fadeStartMs,
      fadeDurationMs: options.fadeDurationMs,
      mutedVoices: options.mutedVoices,
      speed: options.speed,
      preGain: options.preGain,
      checkpoints: options.checkpoints,
      autoPlay: options.autoPlay,
    });
    this.emit();
  }

  async play(): Promise<void> {
    await this.ensureStarted();
    this.isPlaying = true;
    this.post({ type: 'play' });
    this.emit();
  }

  pause(): void {
    this.isPlaying = false;
    this.post({ type: 'pause' });
    this.emit();
  }

  stop(): void {
    this.isPlaying = false;
    this.positionMs = 0;
    this.post({ type: 'stop' });
    this.emit();
  }

  unload(): void {
    this.isPlaying = false;
    this.positionMs = 0;
    this.durationMs = 0;
    this.post({ type: 'unload' });
    this.emit();
  }

  seek(positionMs: number): void {
    const clamped = this.durationMs > 0
      ? Math.max(0, Math.min(this.durationMs, positionMs))
      : Math.max(0, positionMs);
    this.positionMs = clamped;
    this.post({ type: 'seek', positionMs: clamped });
    this.emit();
  }

  setMutedVoices(mutedVoices: Uint8Array): void {
    this.post({ type: 'mute', mutedVoices });
    this.emit();
  }

  setSpeed(speed: number): void {
    const clamped = Math.max(0.1, Math.min(1.25, speed));
    this.speed = clamped;
    this.post({ type: 'speed', speed: clamped });
    this.emit();
  }

  setPreGain(preGain: number): void {
    this.preGain = Math.max(0.1, preGain);
    this.post({ type: 'preGain', preGain: this.preGain });
    this.emit();
  }

  setMasterGain(gain: number): void {
    this.masterGain = Math.max(0, Math.min(1, gain));
    if (this.masterGainNode && this.audioCtx) {
      this.masterGainNode.gain.setTargetAtTime(
        this.masterGain,
        this.audioCtx.currentTime,
        0.01,
      );
    }
    this.emit();
  }

  private async initializeContext(): Promise<void> {
    const ctx = new AudioContext();
    if (!ctx.audioWorklet) {
      await ctx.close();
      throw new Error('AudioWorklet is unavailable in this browser context.');
    }

    await ctx.audioWorklet.addModule(gmeWorkletUrl);

    const node = new AudioWorkletNode(ctx, GME_WORKLET_PROCESSOR_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    const gain = ctx.createGain();
    gain.gain.value = this.masterGain;
    node.connect(gain);
    gain.connect(ctx.destination);

    node.port.onmessage = (event: MessageEvent<WorkletOutMessage>) => {
      this.handleWorkletMessage(event.data);
    };

    this.audioCtx = ctx;
    this.workletNode = node;
    this.masterGainNode = gain;
  }

  private handleWorkletMessage(msg: WorkletOutMessage): void {
    switch (msg.type) {
      case 'backendReady': {
        const pending = this.pendingBackendResolvers.get(msg.backend);
        if (pending) {
          this.pendingBackendResolvers.delete(msg.backend);
          pending.resolve();
        }
        break;
      }
      case 'loaded':
      case 'position':
        this.positionMs = msg.positionMs;
        this.isPlaying = msg.isPlaying;
        this.emit();
        break;
      case 'ended':
        this.positionMs = msg.positionMs;
        this.isPlaying = false;
        this.emit();
        break;
      case 'error': {
        this.isPlaying = false;
        for (const [backend, pending] of this.pendingBackendResolvers.entries()) {
          this.pendingBackendResolvers.delete(backend);
          this.backendInitPromises.delete(backend);
          pending.reject(new Error(msg.message));
        }
        this.emit();
        for (const listener of this.errorListeners) {
          listener(msg.message);
        }
        break;
      }
    }
  }

  private post(message: WorkletInMessage): void {
    this.workletNode?.port.postMessage(message);
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

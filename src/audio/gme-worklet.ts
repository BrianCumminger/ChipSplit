import { computeFadeGain } from '../gme/duration.ts';
import { GmeSession } from '../gme/gme-session.ts';
import { instantiateEngineModule } from '../gme/wasm-loader.ts';
import type { EngineBackend, SpcCheckpoint } from '../types/index.ts';
import {
  GME_WORKLET_PROCESSOR_NAME,
  type WorkletInMessage,
  type WorkletOutMessage,
} from './protocol.ts';

class GmeWorkletProcessor extends AudioWorkletProcessor {
  private readonly sessions: Partial<Record<EngineBackend, GmeSession>> = {};
  private activeBackend: EngineBackend | null = null;
  private isPlaying = false;
  private positionMs = 0;
  private durationMs = 0;
  private fadeStartMs: number | null = null;
  private fadeDurationMs = 0;
  private mutedVoices: Uint8Array = new Uint8Array(0);
  private speed = 1;
  private preGain = 1;
  private checkpoints: readonly SpcCheckpoint[] = [];
  private framesSinceLastEmit = 0;
  private readonly emitIntervalFrames: number;

  constructor() {
    super();
    this.emitIntervalFrames = Math.max(128, Math.round(sampleRate / 30));
    this.port.onmessage = (event: MessageEvent<WorkletInMessage>) => {
      void this.handleMessage(event.data);
    };
  }

  private get activeSession(): GmeSession | null {
    return this.activeBackend ? (this.sessions[this.activeBackend] ?? null) : null;
  }

  private post(msg: WorkletOutMessage): void {
    this.port.postMessage(msg);
  }

  private async handleMessage(msg: WorkletInMessage): Promise<void> {
    try {
      switch (msg.type) {
        case 'initBackend': {
          const mod = await instantiateEngineModule(msg.backend, msg.wasmModule);
          this.sessions[msg.backend]?.dispose();
          this.sessions[msg.backend] = new GmeSession(mod);
          this.post({ type: 'backendReady', backend: msg.backend });
          break;
        }
        case 'load': {
          const session = this.sessions[msg.backend];
          if (!session) {
            throw new Error(`Audio worklet backend '${msg.backend}' not initialized`);
          }
          // Close any previously open session on the other backend to keep memory low.
          if (this.activeBackend && this.activeBackend !== msg.backend) {
            this.sessions[this.activeBackend]?.close();
          }
          this.activeBackend = msg.backend;
          this.isPlaying = false;
          this.durationMs = msg.durationMs;
          this.fadeStartMs = msg.fadeStartMs;
          this.fadeDurationMs = msg.fadeDurationMs;
          this.mutedVoices = msg.mutedVoices;
          this.speed = msg.speed;
          this.preGain = Math.max(0.1, msg.preGain || 1);
          this.checkpoints = msg.checkpoints;

          session.open(msg.fileBytes, sampleRate);
          session.startTrack(msg.trackIndex);
          if (this.mutedVoices.length > 0) {
            session.setMuteBytes(this.mutedVoices);
          } else {
            session.setMuteMask(0);
          }
          session.setTempo(this.speed);
          this.positionMs = 0;
          this.isPlaying = msg.autoPlay;
          this.post({ type: 'loaded', positionMs: 0, isPlaying: this.isPlaying });
          break;
        }
        case 'play': {
          const session = this.activeSession;
          if (!session?.isOpen()) return;
          if (this.durationMs > 0 && this.positionMs >= this.durationMs) {
            this.seekTo(0);
          }
          this.isPlaying = true;
          this.post({ type: 'position', positionMs: this.positionMs, isPlaying: true });
          break;
        }
        case 'pause': {
          this.isPlaying = false;
          this.post({ type: 'position', positionMs: this.positionMs, isPlaying: false });
          break;
        }
        case 'stop': {
          this.isPlaying = false;
          if (this.activeSession?.isOpen()) {
            this.seekTo(0);
          }
          this.post({ type: 'position', positionMs: this.positionMs, isPlaying: false });
          break;
        }
        case 'seek': {
          if (!this.activeSession?.isOpen()) return;
          const clamped = this.durationMs > 0
            ? Math.max(0, Math.min(this.durationMs, msg.positionMs))
            : Math.max(0, msg.positionMs);
          this.seekTo(clamped);
          this.post({ type: 'position', positionMs: this.positionMs, isPlaying: this.isPlaying });
          break;
        }
        case 'mute': {
          this.mutedVoices = msg.mutedVoices;
          if (this.mutedVoices.length > 0) {
            this.activeSession?.setMuteBytes(this.mutedVoices);
          } else {
            this.activeSession?.setMuteMask(0);
          }
          break;
        }
        case 'speed': {
          this.speed = msg.speed;
          this.activeSession?.setTempo(this.speed);
          break;
        }
        case 'preGain': {
          this.preGain = Math.max(0.1, msg.preGain || 1);
          break;
        }
        case 'unload': {
          this.isPlaying = false;
          this.positionMs = 0;
          this.checkpoints = [];
          this.activeSession?.close();
          this.post({ type: 'position', positionMs: 0, isPlaying: false });
          break;
        }
      }
    } catch (error) {
      this.isPlaying = false;
      this.post({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private applyActiveControls(session: GmeSession): void {
    if (this.mutedVoices.length > 0) {
      session.setMuteBytes(this.mutedVoices);
    } else {
      session.setMuteMask(0);
    }
    session.setTempo(this.speed);
  }

  private seekTo(targetMs: number): void {
    const session = this.activeSession;
    if (!session?.isOpen()) return;
    const target = Math.max(0, Math.round(targetMs));

    // If SPC checkpoints exist, restore the closest checkpoint <= target when it saves work.
    if (this.checkpoints.length > 0 && target > 0) {
      let best: SpcCheckpoint | null = null;
      for (const cp of this.checkpoints) {
        if (cp.timeMs <= target) {
          best = cp;
        } else {
          break;
        }
      }

      const currentMs = session.tellMs();
      const shouldUseCheckpoint =
        best !== null &&
        (target < currentMs || best.timeMs > currentMs);

      if (shouldUseCheckpoint && best) {
        if (session.loadSnapshot(best.data, best.timeMs)) {
          this.applyActiveControls(session);
          if (target > best.timeMs) {
            session.seekMs(target);
          }
          this.positionMs = session.tellMs();
          return;
        }
      }
    }

    session.seekMs(target);
    this.applyActiveControls(session);
    this.positionMs = session.tellMs();
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const left = output[0];
    const right = output.length > 1 ? output[1] : left;
    const session = this.activeSession;

    if (!this.isPlaying || !session?.isOpen()) {
      left.fill(0);
      if (right !== left) right.fill(0);
      return true;
    }

    const prevPosMs = this.positionMs;
    const nextPosMs = session.playF32(left, right);
    this.positionMs = nextPosMs;

    const frames = left.length;
    const hasFade =
      this.fadeStartMs !== null && this.fadeDurationMs > 0 && nextPosMs > this.fadeStartMs;
    const hasPreGain = Math.abs(this.preGain - 1) > 1e-4;

    if (hasPreGain || hasFade) {
      const spanMs = Math.max(0, nextPosMs - prevPosMs);
      const pg = this.preGain;
      for (let i = 0; i < frames; i++) {
        let g = pg;
        if (hasFade) {
          const tMs = prevPosMs + (spanMs * i) / frames;
          g *= computeFadeGain(tMs, this.fadeStartMs, this.fadeDurationMs);
        }
        let lv = left[i] * g;
        if (lv > 1) lv = 1;
        else if (lv < -1) lv = -1;
        left[i] = lv;

        if (right !== left) {
          let rv = right[i] * g;
          if (rv > 1) rv = 1;
          else if (rv < -1) rv = -1;
          right[i] = rv;
        }
      }
    }

    if (this.durationMs > 0 && this.positionMs >= this.durationMs) {
      this.positionMs = this.durationMs;
      this.isPlaying = false;
      this.framesSinceLastEmit = 0;
      this.post({ type: 'ended', positionMs: this.positionMs });
      return true;
    }

    this.framesSinceLastEmit += frames;
    if (this.framesSinceLastEmit >= this.emitIntervalFrames) {
      this.framesSinceLastEmit = 0;
      this.post({
        type: 'position',
        positionMs: this.positionMs,
        isPlaying: this.isPlaying,
      });
    }

    return true;
  }
}

registerProcessor(GME_WORKLET_PROCESSOR_NAME, GmeWorkletProcessor);

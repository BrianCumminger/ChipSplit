import { computeFadeGain } from '../gme/duration.ts';
import type { ChipSplitEngineModule } from '../gme/generated/chipsplit-gme.js';
import { GmeSession } from '../gme/gme-session.ts';
import {
  computeNormalizationGain,
  findLastNonSilentBucketNormalized,
} from '../gme/normalize.ts';
import { instantiateEngineModule } from '../gme/wasm-loader.ts';
import type { EngineBackend, TrackMetadata } from '../types/index.ts';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

const ANALYSIS_SAMPLE_RATE = 32_000;
const PROBE_SAMPLE_RATE = 16_000;

const cachedMods: Partial<Record<EngineBackend, ChipSplitEngineModule>> = {};
const cachedSessions: Partial<Record<EngineBackend, GmeSession>> = {};

async function getSession(
  backend: EngineBackend,
  wasmModule: WebAssembly.Module,
): Promise<GmeSession> {
  let mod = cachedMods[backend];
  if (!mod) {
    mod = await instantiateEngineModule(backend, wasmModule);
    cachedMods[backend] = mod;
  }
  let session = cachedSessions[backend];
  if (!session) {
    session = new GmeSession(mod);
    cachedSessions[backend] = session;
  }
  return session;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
};

workerScope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    const session = await getSession(req.backend, req.wasmModule);

    switch (req.type) {
      case 'inspect': {
        session.open(req.fileBytes, ANALYSIS_SAMPLE_RATE);
        const trackCount = session.getTrackCount();
        const tracks: TrackMetadata[] = [];
        for (let i = 0; i < trackCount; i++) {
          tracks.push(session.getTrackMetadata(i));
        }
        session.close();
        const res: WorkerResponse = {
          type: 'inspectResult',
          requestId: req.requestId,
          trackCount,
          tracks,
        };
        workerScope.postMessage(res);
        break;
      }

      case 'inspectBatch': {
        const tracks: TrackMetadata[] = [];
        for (let i = 0; i < req.files.length; i++) {
          const entry = req.files[i];
          session.open(entry.bytes, ANALYSIS_SAMPLE_RATE);
          const raw = session.getTrackMetadata(0);
          session.close();
          tracks.push({
            ...raw,
            trackIndex: i,
            song: raw.song || entry.name,
          });
        }
        const res: WorkerResponse = {
          type: 'inspectResult',
          requestId: req.requestId,
          trackCount: tracks.length,
          tracks,
        };
        workerScope.postMessage(res);
        break;
      }

      case 'probeTracks': {
        session.open(req.fileBytes, PROBE_SAMPLE_RATE);
        const active = session.probeTracks(
          req.startTrack,
          req.count,
          req.probeMsec,
          req.p2pThreshold,
        );
        session.close();
        const res: WorkerResponse = {
          type: 'probeTracksResult',
          requestId: req.requestId,
          startTrack: req.startTrack,
          active,
        };
        workerScope.postMessage(res, [active.buffer]);
        break;
      }

      case 'pass1': {
        session.open(req.fileBytes, ANALYSIS_SAMPLE_RATE);
        const metadata = session.getTrackMetadata(req.trackIndex);
        session.startTrack(req.trackIndex);
        const voiceNames = session.getVoiceNames();
        session.setMuteMask(0);
        session.setTempo(1.0);
        const supportsCheckpoints = session.snapshotSize() > 0;
        const scan = session.scanPeaks({
          totalMsec: req.totalMsec,
          bucketsPerSec: req.bucketsPerSec,
          silenceThreshold: req.silenceThreshold,
          captureCheckpoints: supportsCheckpoints,
          checkpointIntervalMs: req.checkpointIntervalMs,
          captureNoteOn: true,
        });
        session.close();

        const normalizationGain = computeNormalizationGain(scan.maxAbsPeak);
        const lastNonSilentBucket = findLastNonSilentBucketNormalized(
          scan.min,
          scan.max,
          normalizationGain,
          req.silenceThreshold,
        );

        const transferables: Transferable[] = scan.checkpoints.map((c) => c.data.buffer);
        const noteOnTimesByVoice = scan.noteOnTimesByVoice;
        if (noteOnTimesByVoice) {
          for (const arr of noteOnTimesByVoice) {
            if (arr) transferables.push(arr.buffer);
          }
        }

        const res: WorkerResponse = {
          type: 'pass1Result',
          requestId: req.requestId,
          metadata,
          voiceNames,
          lastNonSilentBucket,
          bucketsWritten: scan.bucketsWritten,
          rawMaxAbsPeak: scan.maxAbsPeak,
          normalizationGain,
          supportsCheckpoints,
          checkpoints: scan.checkpoints,
          noteOnTimesByVoice,
        };
        workerScope.postMessage(res, transferables);
        break;
      }

      case 'scanVoice': {
        session.open(req.fileBytes, ANALYSIS_SAMPLE_RATE);
        session.startTrack(req.trackIndex);
        session.soloVoice(req.voiceIndex, req.voiceCount);
        session.setTempo(1.0);

        const scan = session.scanPeaks({
          totalMsec: req.totalMsec,
          bucketsPerSec: req.bucketsPerSec,
          silenceThreshold: req.silenceThreshold,
          captureCheckpoints: false,
        });
        session.close();

        const minArr = scan.min;
        const maxArr = scan.max;
        const len = minArr.length;
        const preGain = Math.max(0.1, req.preGain || 1);
        const hasFade = req.fadeStartMs !== null && req.fadeDurationMs > 0;
        const hasPreGain = Math.abs(preGain - 1) > 1e-4;

        let peakAbs = scan.maxAbsPeak;

        if (hasPreGain || hasFade) {
          peakAbs = 0;
          for (let i = 0; i < len; i++) {
            let scale = preGain;
            if (hasFade) {
              const tMs = (i / req.bucketsPerSec) * 1000;
              if (tMs > req.fadeStartMs!) {
                scale *= computeFadeGain(tMs, req.fadeStartMs, req.fadeDurationMs);
              }
            }
            const mn = Math.max(-32768, Math.min(32767, Math.round(minArr[i] * scale)));
            const mx = Math.max(-32768, Math.min(32767, Math.round(maxArr[i] * scale)));
            minArr[i] = mn;
            maxArr[i] = mx;
            const absVal = Math.max(Math.abs(mn), Math.abs(mx));
            if (absVal > peakAbs) peakAbs = absVal;
          }
        }

        const res: WorkerResponse = {
          type: 'scanVoiceResult',
          requestId: req.requestId,
          voiceIndex: req.voiceIndex,
          min: minArr,
          max: maxArr,
          peakAbs,
        };
        workerScope.postMessage(res, [minArr.buffer, maxArr.buffer]);
        break;
      }
    }
  } catch (error) {
    const res: WorkerResponse = {
      type: 'error',
      requestId: req.requestId,
      message: error instanceof Error ? error.message : String(error),
    };
    workerScope.postMessage(res);
  }
};

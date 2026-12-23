import {
  applyTrailingSilenceCutoff,
  computeInitialDurationPlan,
  SILENCE_AMPLITUDE_THRESHOLD,
  type DurationPolicyOptions,
} from '../gme/duration.ts';
import {
  channelColorForIndex,
  detectEngineBackend,
  getCatalogEngineTrackIndex,
  getCatalogTrackBytes,
} from '../gme/formats.ts';
import { extractRsnSpcs, isRsnFile } from '../gme/rsn-extractor.ts';
import { loadCompiledEngineWasm } from '../gme/wasm-loader.ts';
import type {
  ChannelPeaks,
  FileCatalog,
  SongAnalysis,
  TrackMetadata,
} from '../types/index.ts';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

export const WAVEFORM_BUCKETS_PER_SEC = 200;
export const SPC_CHECKPOINT_INTERVAL_MS = 25_000;

export interface AnalysisProgress {
  readonly phase: 'probe' | 'pass1' | 'voices';
  readonly completed: number;
  readonly total: number;
  readonly label: string;
}

class WorkerClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (res: WorkerResponse) => void; reject: (err: Error) => void }
  >();

  constructor() {
    this.worker = new Worker(new URL('./analysis-worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;
      this.pending.delete(msg.requestId);
      if (msg.type === 'error') {
        entry.reject(new Error(msg.message));
      } else {
        entry.resolve(msg);
      }
    };
    this.worker.onerror = (event) => {
      const err = new Error(event.message || 'Analysis worker error');
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
    };
  }

  request(build: (requestId: number) => WorkerRequest): Promise<WorkerResponse> {
    const requestId = this.nextId++;
    const req = build(requestId);
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.worker.postMessage(req);
    });
  }

  terminate(): void {
    for (const entry of this.pending.values()) {
      entry.reject(new Error('Analysis cancelled'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

/**
 * Coordinates off-thread file inspection and parallel per-channel waveform analysis
 * across both `libgme` and `libvgm` WASM engines.
 */
export class SongAnalyzer {
  private readonly poolSize: number;
  private workers: WorkerClient[] = [];
  private activeRunToken = 0;

  constructor(poolSize?: number) {
    const hw = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    this.poolSize = poolSize ?? Math.max(2, Math.min(4, hw));
  }

  private ensureWorkers(count: number): WorkerClient[] {
    while (this.workers.length < count) {
      this.workers.push(new WorkerClient());
    }
    return this.workers;
  }

  cancel(): void {
    this.activeRunToken++;
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];
  }

  async inspectFile(
    fileName: string,
    fileBytes: Uint8Array,
    onProgress?: (progress: AnalysisProgress) => void,
  ): Promise<FileCatalog> {
    if (isRsnFile(fileName, fileBytes)) {
      const spcEntries = await extractRsnSpcs(fileBytes);
      const wasmModule = await loadCompiledEngineWasm('gme');
      const [worker] = this.ensureWorkers(1);
      const res = await worker.request((requestId) => ({
        type: 'inspectBatch',
        requestId,
        backend: 'gme',
        wasmModule,
        files: spcEntries,
      }));

      if (res.type !== 'inspectResult') {
        throw new Error('Unexpected worker response during RSN archive inspection');
      }

      const first = res.tracks[0];
      return {
        fileName,
        fileBytes,
        trackFiles: spcEntries.map((e) => e.bytes),
        backend: 'gme',
        trackCount: res.trackCount,
        system: first?.system || 'Super Nintendo',
        game: first?.game || fileName.replace(/\.rsn$/i, ''),
        author: first?.author || '',
        tracks: res.tracks.map((t) => ({ ...t, hasAudio: true })),
      };
    }

    const backend = detectEngineBackend(fileName, fileBytes);
    const wasmModule = await loadCompiledEngineWasm(backend);
    const [worker] = this.ensureWorkers(1);
    const res = await worker.request((requestId) => ({
      type: 'inspect',
      requestId,
      backend,
      wasmModule,
      fileBytes,
    }));

    if (res.type !== 'inspectResult') {
      throw new Error('Unexpected worker response during file inspection');
    }

    let tracks: TrackMetadata[] = res.tracks;

    // For multi-track formats (e.g. 256-slot .hes / .kss or .nsf/.gbs with empty slots),
    // probe all tracks in parallel to detect and filter out completely silent tracks.
    if (res.trackCount > 1 && backend === 'gme') {
      const total = res.trackCount;
      const chunkSize = total > 64 ? 16 : Math.max(4, Math.ceil(total / this.poolSize));
      const chunks: Array<{ start: number; count: number }> = [];
      for (let s = 0; s < total; s += chunkSize) {
        chunks.push({ start: s, count: Math.min(chunkSize, total - s) });
      }

      const workerCount = Math.max(1, Math.min(this.poolSize, chunks.length));
      const pool = this.ensureWorkers(workerCount);
      const activeFlags = new Uint8Array(total);
      let nextChunk = 0;
      let doneTracks = 0;

      onProgress?.({
        phase: 'probe',
        completed: 0,
        total,
        label: `Scanning ${total} subsongs for audio…`,
      });

      const runProbeWorker = async (w: WorkerClient): Promise<void> => {
        while (true) {
          const idx = nextChunk++;
          if (idx >= chunks.length) return;
          const chunk = chunks[idx];
          const probeRes = await w.request((requestId) => ({
            type: 'probeTracks',
            requestId,
            backend,
            wasmModule,
            fileBytes,
            startTrack: chunk.start,
            count: chunk.count,
            probeMsec: 3_000,
            p2pThreshold: 64,
          }));
          if (probeRes.type !== 'probeTracksResult') {
            throw new Error('Unexpected worker response during track probing');
          }
          activeFlags.set(probeRes.active, probeRes.startTrack);
          doneTracks += chunk.count;
          onProgress?.({
            phase: 'probe',
            completed: doneTracks,
            total,
            label: `Scanning subsongs for audio (${doneTracks}/${total})…`,
          });
        }
      };

      await Promise.all(pool.slice(0, workerCount).map((w) => runProbeWorker(w)));

      tracks = res.tracks.map((t, i) => ({
        ...t,
        hasAudio: activeFlags[i] === 1,
      }));
    }

    const first = tracks[0];
    return {
      fileName,
      fileBytes,
      backend,
      trackCount: res.trackCount,
      system: first?.system || (backend === 'vgm' ? 'VGM' : 'Chiptune'),
      game: first?.game || fileName,
      author: first?.author || '',
      tracks,
    };
  }

  async analyzeTrack(
    catalog: FileCatalog,
    trackIndex: number,
    durationOptions: DurationPolicyOptions,
    onProgress?: (progress: AnalysisProgress) => void,
  ): Promise<SongAnalysis | null> {
    const runToken = ++this.activeRunToken;
    const backend = catalog.backend;
    const wasmModule = await loadCompiledEngineWasm(backend);
    const trackMeta: TrackMetadata | undefined = catalog.tracks[trackIndex];
    if (!trackMeta) {
      throw new Error(`Invalid subsong index ${trackIndex}`);
    }

    const initialPlan = computeInitialDurationPlan(trackMeta, durationOptions);
    onProgress?.({
      phase: 'pass1',
      completed: 0,
      total: 1,
      label: 'Pass 1: Scanning song level & silence…',
    });

    const trackFileBytes = getCatalogTrackBytes(catalog, trackIndex);
    const engineTrackIndex = getCatalogEngineTrackIndex(catalog, trackIndex);

    const [primary] = this.ensureWorkers(1);
    const pass1 = await primary.request((requestId) => ({
      type: 'pass1',
      requestId,
      backend,
      wasmModule,
      fileBytes: trackFileBytes,
      trackIndex: engineTrackIndex,
      totalMsec: initialPlan.totalDurationMs,
      bucketsPerSec: WAVEFORM_BUCKETS_PER_SEC,
      silenceThreshold: SILENCE_AMPLITUDE_THRESHOLD,
      checkpointIntervalMs: SPC_CHECKPOINT_INTERVAL_MS,
    }));

    if (runToken !== this.activeRunToken) return null;
    if (pass1.type !== 'pass1Result') {
      throw new Error('Unexpected worker response during pass 1');
    }

    const finalPlan = applyTrailingSilenceCutoff(
      initialPlan,
      pass1.lastNonSilentBucket,
      WAVEFORM_BUCKETS_PER_SEC,
    );

    const voiceCount = pass1.voiceNames.length;
    const workerCount = Math.max(1, Math.min(this.poolSize, voiceCount));
    const pool = this.ensureWorkers(workerCount);

    const results: (ChannelPeaks | null)[] = new Array(voiceCount).fill(null);
    let nextVoice = 0;
    let completed = 0;

    onProgress?.({
      phase: 'voices',
      completed: 0,
      total: voiceCount,
      label: `Analyzing channels (0/${voiceCount})…`,
    });

    const runWorkerLoop = async (worker: WorkerClient): Promise<void> => {
      while (true) {
        if (runToken !== this.activeRunToken) return;
        const voiceIndex = nextVoice++;
        if (voiceIndex >= voiceCount) return;

        const res = await worker.request((requestId) => ({
          type: 'scanVoice',
          requestId,
          backend,
          wasmModule,
          fileBytes: trackFileBytes,
          trackIndex: engineTrackIndex,
          voiceIndex,
          voiceCount,
          totalMsec: finalPlan.totalDurationMs,
          bucketsPerSec: WAVEFORM_BUCKETS_PER_SEC,
          silenceThreshold: SILENCE_AMPLITUDE_THRESHOLD,
          preGain: pass1.normalizationGain,
          fadeStartMs: finalPlan.fadeStartMs,
          fadeDurationMs: finalPlan.fadeDurationMs,
        }));

        if (runToken !== this.activeRunToken) return;
        if (res.type !== 'scanVoiceResult') {
          throw new Error('Unexpected worker response during voice scan');
        }

        const rawNoteOns = pass1.noteOnTimesByVoice?.[voiceIndex];
        const noteOnTimesMs = rawNoteOns
          ? rawNoteOns.filter((t) => t <= finalPlan.totalDurationMs)
          : undefined;

        results[voiceIndex] = {
          voiceIndex,
          name: pass1.voiceNames[voiceIndex] || `Channel ${voiceIndex + 1}`,
          color: channelColorForIndex(voiceIndex),
          min: res.min,
          max: res.max,
          peakAbs: res.peakAbs,
          isSilent: res.peakAbs < SILENCE_AMPLITUDE_THRESHOLD,
          noteOnTimesMs,
        };

        completed++;
        onProgress?.({
          phase: 'voices',
          completed,
          total: voiceCount,
          label: `Analyzing channels (${completed}/${voiceCount})…`,
        });
      }
    };

    await Promise.all(pool.slice(0, workerCount).map((w) => runWorkerLoop(w)));
    if (runToken !== this.activeRunToken) return null;

    const channels = results.filter((c): c is ChannelPeaks => c !== null);
    const bucketCount = channels.reduce((maxLen, ch) => Math.max(maxLen, ch.min.length), 0);

    // Trim checkpoints beyond the final duration (e.g. after trailing silence cutoff).
    const checkpoints = pass1.checkpoints.filter((cp) => cp.timeMs < finalPlan.totalDurationMs);

    return {
      fileName: catalog.fileName,
      backend,
      trackIndex,
      metadata: {
        ...pass1.metadata,
        trackIndex,
        song: pass1.metadata.song || trackMeta.song,
      },
      durationPlan: finalPlan,
      rawMaxAbsPeak: pass1.rawMaxAbsPeak,
      normalizationGain: pass1.normalizationGain,
      bucketsPerSec: WAVEFORM_BUCKETS_PER_SEC,
      bucketCount,
      channels,
      checkpoints,
      supportsCheckpoints: pass1.supportsCheckpoints,
    };
  }
}

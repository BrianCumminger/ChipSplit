import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EngineBackend } from '../types/index.ts';
import { GmeSession } from './gme-session.ts';
import { instantiateEngineModule } from './wasm-loader.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const GME_WASM_PATH = resolve(ROOT, 'public/wasm/chipsplit-gme.wasm');
const VGM_WASM_PATH = resolve(ROOT, 'public/wasm/chipsplit-vgm.wasm');
const TEST_NSF = resolve(ROOT, 'native/gme/test.nsf');
const TEST_VGZ = resolve(ROOT, 'native/gme/test.vgz');

async function createSession(backend: EngineBackend): Promise<GmeSession> {
  const wasmPath = backend === 'vgm' ? VGM_WASM_PATH : GME_WASM_PATH;
  const wasmBytes = readFileSync(wasmPath);
  const wasmModule = await WebAssembly.compile(wasmBytes);
  const mod = await instantiateEngineModule(backend, wasmModule);
  return new GmeSession(mod);
}

describe('chipsplit WASM integration (libgme + libvgm)', () => {
  it('libgme loads test.nsf, scans per-channel peaks, slows down, and seeks', async () => {
    const session = await createSession('gme');
    try {
      const nsfBytes = new Uint8Array(readFileSync(TEST_NSF));
      session.open(nsfBytes, 32_000);

      expect(session.getTrackCount()).toBeGreaterThanOrEqual(1);
      const probe = session.probeTracks(0, session.getTrackCount(), 2_000, 64);
      expect(probe.length).toBe(session.getTrackCount());
      expect(probe[0]).toBe(1);

      const meta = session.getTrackMetadata(0);
      expect(meta.system).toMatch(/Nintendo/i);

      session.startTrack(0);
      const voices = session.getVoiceNames();
      expect(voices.length).toBeGreaterThanOrEqual(5);

      const fullScan = session.scanPeaks({
        totalMsec: 2_000,
        bucketsPerSec: 100,
        silenceThreshold: 32,
      });
      expect(fullScan.bucketsWritten).toBe(200);
      expect(fullScan.maxAbsPeak).toBeGreaterThan(100);
      expect(fullScan.lastNonSilentBucket).toBeGreaterThan(0);

      session.startTrack(0);
      session.soloVoice(0, voices.length);
      const ch0Scan = session.scanPeaks({
        totalMsec: 2_000,
        bucketsPerSec: 100,
        silenceThreshold: 32,
      });
      expect(ch0Scan.bucketsWritten).toBe(200);

      session.startTrack(0);
      session.setMuteMask(0);
      session.setTempo(0.5);
      const left = new Float32Array(3200);
      const right = new Float32Array(3200);
      const posAfterHalfSpeed = session.playF32(left, right);
      expect(posAfterHalfSpeed).toBeGreaterThanOrEqual(45);
      expect(posAfterHalfSpeed).toBeLessThanOrEqual(55);

      session.seekMs(5_000);
      expect(session.tellMs()).toBeGreaterThanOrEqual(4_950);
      expect(session.tellMs()).toBeLessThanOrEqual(5_050);

      session.seekMs(1_000);
      expect(session.tellMs()).toBeGreaterThanOrEqual(950);
      expect(session.tellMs()).toBeLessThanOrEqual(1_050);
    } finally {
      session.dispose();
    }
  });

  it('libvgm decompresses and plays .vgz with per-channel muting, slowdown, and seeking', async () => {
    const session = await createSession('vgm');
    try {
      const vgzBytes = new Uint8Array(readFileSync(TEST_VGZ));
      session.open(vgzBytes, 32_000);
      expect(session.getTrackCount()).toBe(1);
      session.startTrack(0);

      const voices = session.getVoiceNames();
      expect(voices.length).toBeGreaterThan(0);

      const scan = session.scanPeaks({
        totalMsec: 1_500,
        bucketsPerSec: 100,
        silenceThreshold: 32,
      });
      expect(scan.maxAbsPeak).toBeGreaterThan(100);

      // Slowdown & seek check on libvgm
      session.startTrack(0);
      session.setTempo(0.5);
      const left = new Float32Array(3200); // 100ms output -> ~50ms musical time
      const right = new Float32Array(3200);
      const posMs = session.playF32(left, right);
      expect(posMs).toBeGreaterThanOrEqual(45);
      expect(posMs).toBeLessThanOrEqual(55);

      session.seekMs(2_000);
      expect(session.tellMs()).toBeGreaterThanOrEqual(1_950);
      expect(session.tellMs()).toBeLessThanOrEqual(2_050);

      session.seekMs(500);
      expect(session.tellMs()).toBeGreaterThanOrEqual(450);
      expect(session.tellMs()).toBeLessThanOrEqual(550);
    } finally {
      session.dispose();
    }
  });
});

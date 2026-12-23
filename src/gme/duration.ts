import type { DurationPlan, TrackMetadata } from '../types/index.ts';

export const DEFAULT_SONG_DURATION_MS = 180_000; // 3 minutes
export const DEFAULT_FADEOUT_MS = 10_000; // 10 seconds
export const SECOND_LOOP_OVERHANG_MS = 4_000; // "a few seconds into the 2nd loop"
export const SILENCE_CUTOFF_MIN_TAIL_MS = 4_000; // require >= 4s of silence at end before cutting
export const SILENCE_CUTOFF_PAD_MS = 2_500; // leave 2.5s of trailing silence after last sound
export const SILENCE_AMPLITUDE_THRESHOLD = 32; // ~ -60 dB on 16-bit PCM

export interface DurationPolicyOptions {
  /** Fallback song duration in ms when file has no duration/loop metadata (default: 180_000). */
  readonly defaultDurationMs: number;
  /** Optional explicit user override length in ms (bypasses file metadata). */
  readonly customDurationMs?: number | null;
}

/**
 * Computes the initial render/scan plan from a track's metadata before scanning audio.
 *
 * Rules:
 * - If user explicitly specifies a custom duration, honor it (with a 10s fadeout at the end).
 * - If the track has loop metadata (`loopLengthMs > 0`), play intro + 1st loop + a few seconds
 *   into the 2nd loop, followed by a 10-second fadeout.
 * - Else if the track has a metadata length (`lengthMs > 0`), play to `lengthMs` then 10-second fadeout.
 * - Else fall back to `defaultDurationMs` (default 3 minutes) with a 10-second fadeout at the end.
 */
export function computeInitialDurationPlan(
  meta: Pick<TrackMetadata, 'lengthMs' | 'introLengthMs' | 'loopLengthMs'>,
  options: DurationPolicyOptions,
): DurationPlan {
  const defaultMs = Math.max(5_000, Math.round(options.defaultDurationMs || DEFAULT_SONG_DURATION_MS));

  if (options.customDurationMs != null && options.customDurationMs > 0) {
    const total = Math.max(5_000, Math.round(options.customDurationMs));
    const fadeDuration = Math.min(DEFAULT_FADEOUT_MS, Math.floor(total * 0.25));
    return {
      totalDurationMs: total,
      fadeStartMs: Math.max(0, total - fadeDuration),
      fadeDurationMs: fadeDuration,
      source: 'custom',
      trimmedSilence: false,
      lastSoundMs: null,
    };
  }

  if (meta.loopLengthMs > 0) {
    const intro = Math.max(0, meta.introLengthMs);
    const overhang = Math.min(SECOND_LOOP_OVERHANG_MS, Math.max(1_500, Math.round(meta.loopLengthMs * 0.5)));
    const fadeStart = intro + meta.loopLengthMs + overhang;
    const fadeDuration = DEFAULT_FADEOUT_MS;
    return {
      totalDurationMs: fadeStart + fadeDuration,
      fadeStartMs: fadeStart,
      fadeDurationMs: fadeDuration,
      source: 'loop',
      trimmedSilence: false,
      lastSoundMs: null,
    };
  }

  if (meta.lengthMs > 0) {
    const fadeStart = meta.lengthMs;
    const fadeDuration = DEFAULT_FADEOUT_MS;
    return {
      totalDurationMs: fadeStart + fadeDuration,
      fadeStartMs: fadeStart,
      fadeDurationMs: fadeDuration,
      source: 'metadata',
      trimmedSilence: false,
      lastSoundMs: null,
    };
  }

  const fadeDuration = Math.min(DEFAULT_FADEOUT_MS, Math.floor(defaultMs * 0.25));
  return {
    totalDurationMs: defaultMs,
    fadeStartMs: Math.max(0, defaultMs - fadeDuration),
    fadeDurationMs: fadeDuration,
    source: 'default',
    trimmedSilence: false,
    lastSoundMs: null,
  };
}

/**
 * Applies trailing-silence truncation after Pass 1 scans the full mix.
 *
 * If all channels go completely silent for at least `SILENCE_CUTOFF_MIN_TAIL_MS` until the end
 * of the scanned duration (e.g., a short fanfare in an `.nsf` file), cuts the song off
 * `SILENCE_CUTOFF_PAD_MS` into the silence and disables fadeout.
 */
export function applyTrailingSilenceCutoff(
  initialPlan: DurationPlan,
  lastNonSilentBucket: number,
  bucketsPerSec: number,
): DurationPlan {
  if (lastNonSilentBucket < 0) {
    return {
      ...initialPlan,
      totalDurationMs: Math.min(initialPlan.totalDurationMs, 5_000),
      fadeStartMs: null,
      fadeDurationMs: 0,
      trimmedSilence: true,
      lastSoundMs: 0,
    };
  }

  const lastSoundMs = Math.ceil(((lastNonSilentBucket + 1) / bucketsPerSec) * 1000);
  const trailingSilenceMs = initialPlan.totalDurationMs - lastSoundMs;

  if (trailingSilenceMs >= SILENCE_CUTOFF_MIN_TAIL_MS) {
    const trimmedDurationMs = Math.min(
      initialPlan.totalDurationMs,
      Math.max(1_000, lastSoundMs + SILENCE_CUTOFF_PAD_MS),
    );
    return {
      ...initialPlan,
      totalDurationMs: trimmedDurationMs,
      fadeStartMs: null,
      fadeDurationMs: 0,
      trimmedSilence: true,
      lastSoundMs,
    };
  }

  return {
    ...initialPlan,
    lastSoundMs,
  };
}

/**
 * Computes smooth perceptual gain multiplier (0..1) for a given musical timestamp.
 * Uses a squared falloff so the fade sounds linear to human ears and matches visual waveform fading.
 */
export function computeFadeGain(
  songTimeMs: number,
  fadeStartMs: number | null,
  fadeDurationMs: number,
): number {
  if (fadeStartMs == null || fadeDurationMs <= 0 || songTimeMs <= fadeStartMs) {
    return 1;
  }
  const progress = (songTimeMs - fadeStartMs) / fadeDurationMs;
  if (progress >= 1) {
    return 0;
  }
  const remaining = 1 - progress;
  return remaining * remaining;
}

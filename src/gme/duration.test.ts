import { describe, expect, it } from 'vitest';
import {
  applyTrailingSilenceCutoff,
  computeFadeGain,
  computeInitialDurationPlan,
  DEFAULT_FADEOUT_MS,
  DEFAULT_SONG_DURATION_MS,
  SECOND_LOOP_OVERHANG_MS,
  SILENCE_CUTOFF_PAD_MS,
} from './duration.ts';

describe('computeInitialDurationPlan', () => {
  it('uses default 3 minute duration when track has no metadata', () => {
    const plan = computeInitialDurationPlan(
      { lengthMs: -1, introLengthMs: -1, loopLengthMs: -1 },
      { defaultDurationMs: DEFAULT_SONG_DURATION_MS },
    );

    expect(plan.source).toBe('default');
    expect(plan.totalDurationMs).toBe(180_000);
    expect(plan.fadeStartMs).toBe(170_000);
    expect(plan.fadeDurationMs).toBe(DEFAULT_FADEOUT_MS);
  });

  it('plays intro + 1 loop + overhang into 2nd loop + 10s fadeout when loop metadata exists', () => {
    const plan = computeInitialDurationPlan(
      { lengthMs: -1, introLengthMs: 12_000, loopLengthMs: 40_000 },
      { defaultDurationMs: DEFAULT_SONG_DURATION_MS },
    );

    expect(plan.source).toBe('loop');
    expect(plan.fadeStartMs).toBe(12_000 + 40_000 + SECOND_LOOP_OVERHANG_MS);
    expect(plan.fadeDurationMs).toBe(10_000);
    expect(plan.totalDurationMs).toBe(12_000 + 40_000 + SECOND_LOOP_OVERHANG_MS + 10_000);
  });

  it('uses metadata length + 10s fadeout when only total length is present (e.g. SPC ID666)', () => {
    const plan = computeInitialDurationPlan(
      { lengthMs: 95_000, introLengthMs: -1, loopLengthMs: -1 },
      { defaultDurationMs: DEFAULT_SONG_DURATION_MS },
    );

    expect(plan.source).toBe('metadata');
    expect(plan.fadeStartMs).toBe(95_000);
    expect(plan.fadeDurationMs).toBe(10_000);
    expect(plan.totalDurationMs).toBe(105_000);
  });

  it('honors explicit custom duration override', () => {
    const plan = computeInitialDurationPlan(
      { lengthMs: 95_000, introLengthMs: 5_000, loopLengthMs: 30_000 },
      { defaultDurationMs: 180_000, customDurationMs: 240_000 },
    );

    expect(plan.source).toBe('custom');
    expect(plan.totalDurationMs).toBe(240_000);
    expect(plan.fadeStartMs).toBe(230_000);
  });
});

describe('applyTrailingSilenceCutoff', () => {
  it('truncates a short fanfare a few seconds into trailing silence', () => {
    const initial = computeInitialDurationPlan(
      { lengthMs: -1, introLengthMs: -1, loopLengthMs: -1 },
      { defaultDurationMs: 180_000 },
    );
    // Last sound at 6.0s (bucket 1199 at 200 buckets/sec)
    const trimmed = applyTrailingSilenceCutoff(initial, 1199, 200);

    expect(trimmed.trimmedSilence).toBe(true);
    expect(trimmed.totalDurationMs).toBe(6_000 + SILENCE_CUTOFF_PAD_MS);
    expect(trimmed.fadeStartMs).toBeNull();
    expect(trimmed.fadeDurationMs).toBe(0);
  });

  it('keeps full duration and fadeout when sound continues near the end', () => {
    const initial = computeInitialDurationPlan(
      { lengthMs: -1, introLengthMs: -1, loopLengthMs: -1 },
      { defaultDurationMs: 180_000 },
    );
    // Sound still active at 179.5s
    const result = applyTrailingSilenceCutoff(initial, 35_899, 200);

    expect(result.trimmedSilence).toBe(false);
    expect(result.totalDurationMs).toBe(180_000);
    expect(result.fadeStartMs).toBe(170_000);
  });
});

describe('computeFadeGain', () => {
  it('returns 1 before fadeStart, smoothly decreases during fade, and 0 after end', () => {
    expect(computeFadeGain(10_000, 20_000, 10_000)).toBe(1);
    expect(computeFadeGain(20_000, 20_000, 10_000)).toBe(1);
    expect(computeFadeGain(25_000, 20_000, 10_000)).toBeCloseTo(0.25, 5);
    expect(computeFadeGain(30_000, 20_000, 10_000)).toBe(0);
    expect(computeFadeGain(35_000, 20_000, 10_000)).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import {
  computeNormalizationGain,
  findLastNonSilentBucketNormalized,
  formatGainDb,
  formatPeakDbfs,
  NORMALIZE_MAX_GAIN,
  NORMALIZE_TARGET_PEAK,
} from './normalize.ts';

describe('computeNormalizationGain', () => {
  it('returns 1.0 for pure silence or sub-floor signals', () => {
    expect(computeNormalizationGain(0)).toBe(1.0);
    expect(computeNormalizationGain(10)).toBe(1.0);
  });

  it('returns 1.0 when peak is already near full scale', () => {
    expect(computeNormalizationGain(30_000)).toBe(1.0);
    expect(computeNormalizationGain(26_500)).toBe(1.0);
  });

  it('boosts quiet songs cleanly toward target peak', () => {
    const gain = computeNormalizationGain(6_881);
    expect(gain).toBeCloseTo(NORMALIZE_TARGET_PEAK / 6_881, 3);
    expect(formatGainDb(gain)).toBe('+12.0 dB');
  });

  it('caps boost at NORMALIZE_MAX_GAIN for extremely faint signals', () => {
    expect(computeNormalizationGain(200)).toBe(NORMALIZE_MAX_GAIN);
  });
});

describe('formatPeakDbfs', () => {
  it('formats peak amplitudes in dBFS cleanly', () => {
    expect(formatPeakDbfs(0)).toBe('-∞ dB');
    expect(formatPeakDbfs(32_767)).toBe('0.0 dB');
    expect(formatPeakDbfs(32_768)).toBe('0.0 dB');
    expect(formatPeakDbfs(16_384)).toBe('-6.0 dB');
  });
});

describe('findLastNonSilentBucketNormalized', () => {
  it('detects quiet audio activity once normalization pre-gain is applied', () => {
    const min = new Int16Array([0, -10, -10, 0, 0]);
    const max = new Int16Array([0, 10, 10, 0, 0]);
    expect(findLastNonSilentBucketNormalized(min, max, 1.0, 32)).toBe(-1);
    expect(findLastNonSilentBucketNormalized(min, max, 4.0, 32)).toBe(2);
  });
});

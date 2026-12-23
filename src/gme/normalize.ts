export const NORMALIZE_TARGET_PEAK = 27_524; // ~ -1.5 dB on 16-bit full scale (32767)
export const NORMALIZE_MIN_SIGNAL = 16; // Below this is treated as pure silence / DC noise
export const NORMALIZE_MAX_GAIN = 12.0; // Cap at ~ +21.6 dB to avoid boosting noise floors
export const NORMALIZE_MIN_APPLY_GAIN = 1.08; // Ignore tiny boosts (< ~0.7 dB)

/**
 * Computes a safe peak-normalization pre-gain multiplier from a track's full-mix
 * maximum absolute 16-bit peak amplitude (0..32767).
 */
export function computeNormalizationGain(rawMaxAbsPeak: number): number {
  if (!Number.isFinite(rawMaxAbsPeak) || rawMaxAbsPeak < NORMALIZE_MIN_SIGNAL) {
    return 1.0;
  }
  const rawGain = NORMALIZE_TARGET_PEAK / rawMaxAbsPeak;
  if (rawGain < NORMALIZE_MIN_APPLY_GAIN) {
    return 1.0;
  }
  return Math.min(NORMALIZE_MAX_GAIN, rawGain);
}

/**
 * Formats a linear gain multiplier as a decibel string, e.g. "+6.0 dB" or "0.0 dB".
 */
export function formatGainDb(gain: number): string {
  if (!Number.isFinite(gain) || gain <= 0) return '0.0 dB';
  const db = 20 * Math.log10(gain);
  if (Math.abs(db) < 0.05) return '0.0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

/**
 * Formats a 16-bit absolute peak amplitude (0..32768) in dBFS, e.g. "-6.0 dB", "0.0 dB", or "-∞ dB".
 */
export function formatPeakDbfs(peakAbs: number): string {
  if (!Number.isFinite(peakAbs) || peakAbs <= 0) return '-∞ dB';
  const db = Math.min(0, 20 * Math.log10(peakAbs / 32767));
  if (Math.abs(db) < 0.05) return '0.0 dB';
  return `${db.toFixed(1)} dB`;
}

/**
 * Finds the last bucket whose normalized amplitude meets or exceeds `silenceThreshold`.
 * Returns -1 if every bucket is below threshold.
 */
export function findLastNonSilentBucketNormalized(
  min: Int16Array,
  max: Int16Array,
  preGain: number,
  silenceThreshold: number,
): number {
  const len = Math.min(min.length, max.length);
  for (let i = len - 1; i >= 0; i--) {
    const absPeak = Math.max(Math.abs(min[i]), Math.abs(max[i])) * preGain;
    if (absPeak >= silenceThreshold) {
      return i;
    }
  }
  return -1;
}

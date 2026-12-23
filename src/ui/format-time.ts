export function formatTimeMs(ms: number, includeTenths = false): string {
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const base = `${minutes}:${String(seconds).padStart(2, '0')}`;
  if (!includeTenths) {
    return base;
  }
  const tenths = Math.floor((clamped % 1000) / 100);
  return `${base}.${tenths}`;
}

/**
 * Parses a duration string like "3:00", "2:30", or "180" (seconds) into milliseconds.
 * Returns null if invalid.
 */
export function parseDurationInputMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0 || secs >= 60) {
      return null;
    }
    const ms = Math.round((mins * 60 + secs) * 1000);
    return ms >= 5_000 ? ms : null;
  }

  const secs = Number(trimmed);
  if (!Number.isFinite(secs) || secs < 5) return null;
  return Math.round(secs * 1000);
}

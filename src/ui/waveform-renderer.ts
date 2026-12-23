import type { ChannelPeaks, DurationPlan } from '../types/index.ts';
import { formatTimeMs } from './format-time.ts';

export interface TimelineViewport {
  readonly durationMs: number;
  readonly pixelsPerSecond: number;
  readonly scrollLeftPx: number;
  readonly playheadMs: number;
  readonly returnAnchorMs: number | null;
  readonly fadeStartMs: number | null;
  readonly fadeDurationMs: number;
}

const NICE_TICK_SECONDS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];

function chooseTickStepSec(pixelsPerSecond: number): number {
  const minLabelSpacingPx = 76;
  for (const step of NICE_TICK_SECONDS) {
    if (step * pixelsPerSecond >= minLabelSpacingPx) {
      return step;
    }
  }
  return 120;
}

function syncCanvasResolution(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
} | null {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const targetW = Math.floor(width * dpr);
  const targetH = Math.floor(height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width, height };
}

/**
 * Renders the top timeline ruler with adaptive time ticks, fadeout zone shading,
 * and playhead indicator triangle.
 */
export function renderTimeRuler(
  canvas: HTMLCanvasElement,
  viewport: TimelineViewport,
): void {
  const surface = syncCanvasResolution(canvas);
  if (!surface) return;
  const { ctx, width, height } = surface;

  ctx.fillStyle = '#1b1f2b';
  ctx.fillRect(0, 0, width, height);

  const { durationMs, pixelsPerSecond, scrollLeftPx, playheadMs, returnAnchorMs, fadeStartMs } = viewport;
  if (durationMs <= 0 || pixelsPerSecond <= 0) return;

  const contentEndX = (durationMs / 1000) * pixelsPerSecond - scrollLeftPx;

  // Shade past-end region subtly when song fits inside viewport.
  if (contentEndX < width) {
    ctx.fillStyle = '#12151d';
    ctx.fillRect(Math.max(0, contentEndX), 0, width - Math.max(0, contentEndX), height);
  }

  // Highlight fadeout region on ruler.
  if (fadeStartMs !== null && fadeStartMs < durationMs) {
    const fadeX1 = (fadeStartMs / 1000) * pixelsPerSecond - scrollLeftPx;
    const fadeX2 = contentEndX;
    const left = Math.max(0, fadeX1);
    const right = Math.min(width, fadeX2);
    if (right > left) {
      ctx.fillStyle = 'rgba(240, 180, 70, 0.14)';
      ctx.fillRect(left, 0, right - left, height);
    }
  }

  const majorStepSec = chooseTickStepSec(pixelsPerSecond);
  const minorDivs = majorStepSec >= 10 ? 5 : 4;
  const minorStepSec = majorStepSec / minorDivs;

  const startSec = Math.max(0, Math.floor(scrollLeftPx / pixelsPerSecond / minorStepSec) * minorStepSec);
  const endSec = Math.min(durationMs / 1000, (scrollLeftPx + width) / pixelsPerSecond + minorStepSec);

  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textBaseline = 'top';

  const maxTicks = 2000;
  let count = 0;
  for (let s = startSec; s <= endSec && count < maxTicks; s += minorStepSec, count++) {
    const x = Math.round(s * pixelsPerSecond - scrollLeftPx) + 0.5;
    if (x < -2 || x > width + 2) continue;

    const isMajor = Math.abs(s / majorStepSec - Math.round(s / majorStepSec)) < 1e-4;
    ctx.strokeStyle = isMajor ? '#4a546d' : '#2a3040';
    ctx.beginPath();
    ctx.moveTo(x, isMajor ? height - 10 : height - 5);
    ctx.lineTo(x, height);
    ctx.stroke();

    if (isMajor) {
      ctx.fillStyle = '#9aa6bf';
      const label = formatTimeMs(Math.round(s * 1000), majorStepSec < 1);
      ctx.fillText(label, x + 4, 4);
    }
  }

  // End-of-track boundary line
  if (contentEndX >= 0 && contentEndX <= width) {
    ctx.strokeStyle = '#505b78';
    ctx.beginPath();
    ctx.moveTo(Math.round(contentEndX) + 0.5, 0);
    ctx.lineTo(Math.round(contentEndX) + 0.5, height);
    ctx.stroke();
  }

  // Return-on-Pause anchor indicator (medium gray dashed line, shown only during playback)
  if (returnAnchorMs !== null) {
    const anchorX = (returnAnchorMs / 1000) * pixelsPerSecond - scrollLeftPx;
    if (anchorX >= -1 && anchorX <= width + 1) {
      const snappedX = Math.round(anchorX) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 160, 184, 0.85)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(snappedX, 0);
      ctx.lineTo(snappedX, height);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Playhead triangle
  const playheadX = (playheadMs / 1000) * pixelsPerSecond - scrollLeftPx;
  if (playheadX >= -8 && playheadX <= width + 8) {
    ctx.fillStyle = '#ff5c6c';
    ctx.beginPath();
    ctx.moveTo(playheadX - 5, 0);
    ctx.lineTo(playheadX + 5, 0);
    ctx.lineTo(playheadX, 9);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#ff5c6c';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, 8);
    ctx.lineTo(playheadX, height);
    ctx.stroke();
    ctx.lineWidth = 1;
  }
}

/**
 * Renders a single channel's waveform slice for the visible horizontal viewport.
 * Supports both full expanded track height and compact Cakewalk-style collapsed strips.
 */
export function renderTrackWaveform(
  canvas: HTMLCanvasElement,
  channel: ChannelPeaks,
  bucketsPerSec: number,
  viewport: TimelineViewport,
  options: {
    readonly collapsed: boolean;
    readonly effectivelyMuted: boolean;
    readonly durationPlan: DurationPlan;
  },
): void {
  const surface = syncCanvasResolution(canvas);
  if (!surface) return;
  const { ctx, width, height } = surface;

  // Track background
  ctx.fillStyle = options.collapsed ? '#12151f' : '#131722';
  ctx.fillRect(0, 0, width, height);

  const { durationMs, pixelsPerSecond, scrollLeftPx, playheadMs, returnAnchorMs, fadeStartMs } = viewport;
  if (durationMs <= 0 || pixelsPerSecond <= 0) return;

  const contentEndX = (durationMs / 1000) * pixelsPerSecond - scrollLeftPx;
  if (contentEndX < width) {
    ctx.fillStyle = '#0e1017';
    ctx.fillRect(Math.max(0, contentEndX), 0, width - Math.max(0, contentEndX), height);
  }

  // Subtle vertical time grid lines aligned with ruler
  const majorStepSec = chooseTickStepSec(pixelsPerSecond);
  const startSec = Math.max(0, Math.floor(scrollLeftPx / pixelsPerSecond / majorStepSec) * majorStepSec);
  const endSec = Math.min(durationMs / 1000, (scrollLeftPx + width) / pixelsPerSecond + majorStepSec);
  ctx.strokeStyle = '#1c2130';
  for (let s = startSec; s <= endSec; s += majorStepSec) {
    const x = Math.round(s * pixelsPerSecond - scrollLeftPx) + 0.5;
    if (x < 0 || x > width) continue;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  // Fadeout shading
  if (fadeStartMs !== null && fadeStartMs < durationMs) {
    const fadeLeft = Math.max(0, (fadeStartMs / 1000) * pixelsPerSecond - scrollLeftPx);
    const fadeRight = Math.min(width, contentEndX);
    if (fadeRight > fadeLeft) {
      ctx.fillStyle = 'rgba(240, 180, 70, 0.06)';
      ctx.fillRect(fadeLeft, 0, fadeRight - fadeLeft, height);
    }
  }

  // Center 0 dB line
  const midY = height * 0.5;
  ctx.strokeStyle = '#23293a';
  ctx.beginPath();
  ctx.moveTo(0, Math.round(midY) + 0.5);
  ctx.lineTo(Math.min(width, Math.max(0, contentEndX)), Math.round(midY) + 0.5);
  ctx.stroke();

  // Draw waveform peaks from Int16 min/max buckets
  const minArr = channel.min;
  const maxArr = channel.max;
  const totalBuckets = minArr.length;

  if (totalBuckets > 0) {
    // Normalize softly per channel so quiet voices (e.g. NES triangle / soft SNES pads) remain legible,
    // while avoiding exaggerating near-zero noise floors.
    const refScale = Math.max(channel.peakAbs * 1.06, 4096);
    const halfAmpPx = Math.max(2, (height - (options.collapsed ? 6 : 10)) * 0.5);

    ctx.fillStyle = channel.color;
    ctx.globalAlpha = options.effectivelyMuted ? 0.24 : options.collapsed ? 0.65 : 0.92;

    const maxDrawX = Math.min(width, Math.ceil(contentEndX));
    const bucketsPerPx = bucketsPerSec / pixelsPerSecond;

    for (let x = 0; x < maxDrawX; x++) {
      const bStartFloat = (scrollLeftPx + x) * bucketsPerPx;
      const bEndFloat = (scrollLeftPx + x + 1) * bucketsPerPx;
      let b0 = Math.floor(bStartFloat);
      let b1 = Math.ceil(bEndFloat);
      if (b0 >= totalBuckets) break;
      if (b0 < 0) b0 = 0;
      if (b1 <= b0) b1 = b0 + 1;
      if (b1 > totalBuckets) b1 = totalBuckets;

      let lo = 32767;
      let hi = -32768;
      for (let b = b0; b < b1; b++) {
        const mn = minArr[b];
        const mx = maxArr[b];
        if (mn < lo) lo = mn;
        if (mx > hi) hi = mx;
      }

      if (lo > hi) continue;
      const yTop = midY - (hi / refScale) * halfAmpPx;
      const yBot = midY - (lo / refScale) * halfAmpPx;
      const barH = Math.max(1, yBot - yTop);
      ctx.fillRect(x, yTop, 1, barH);
    }

    ctx.globalAlpha = 1;
  }

  // End-of-track boundary
  if (contentEndX >= 0 && contentEndX <= width) {
    ctx.strokeStyle = '#3b445c';
    ctx.beginPath();
    ctx.moveTo(Math.round(contentEndX) + 0.5, 0);
    ctx.lineTo(Math.round(contentEndX) + 0.5, height);
    ctx.stroke();
  }

  // Return-on-Pause anchor line across tracks (shown during playback once playhead moves away)
  const playheadX = (playheadMs / 1000) * pixelsPerSecond - scrollLeftPx;
  if (returnAnchorMs !== null) {
    const anchorX = (returnAnchorMs / 1000) * pixelsPerSecond - scrollLeftPx;
    if (anchorX >= -1 && anchorX <= width + 1 && Math.abs(anchorX - playheadX) >= 1) {
      const snappedX = Math.round(anchorX) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 160, 184, 0.65)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(snappedX, 0);
      ctx.lineTo(snappedX, height);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Playhead line
  if (playheadX >= -1 && playheadX <= width + 1) {
    ctx.strokeStyle = '#ff5c6c';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, height);
    ctx.stroke();
    ctx.lineWidth = 1;
  }
}

export function clientXToTimeMs(
  element: HTMLElement,
  clientX: number,
  viewport: TimelineViewport,
): number {
  const rect = element.getBoundingClientRect();
  const localX = clientX - rect.left;
  const totalPx = Math.max(0, viewport.scrollLeftPx + localX);
  const ms = (totalPx / viewport.pixelsPerSecond) * 1000;
  return Math.max(0, Math.min(viewport.durationMs, ms));
}

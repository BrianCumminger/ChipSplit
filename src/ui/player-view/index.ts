import appLicenseText from '../../../LICENSE?raw';
import gpl2LicenseText from '../../../native/gme/license.gpl2.txt?raw';
import lgpl21LicenseText from '../../../native/gme/license.txt?raw';
import { SongAnalyzer } from '../../analysis/analyzer.ts';
import beginningIcon from '../../assets/icons/beginning.svg?raw';
import playIcon from '../../assets/icons/play.svg?raw';
import type { GmeAudioPlayer } from '../../audio/player.ts';
import { DEFAULT_SONG_DURATION_MS } from '../../gme/duration.ts';
import {
  FILE_INPUT_ACCEPT,
  getCatalogEngineTrackIndex,
  getCatalogTrackBytes,
} from '../../gme/formats.ts';
import { formatGainDb, NORMALIZE_MIN_SIGNAL } from '../../gme/normalize.ts';
import type {
  ChannelPeaks,
  FileCatalog,
  SongAnalysis,
  TrackUiState,
} from '../../types/index.ts';
import { APP_VERSION } from '../../version.ts';
import { attachGlobalDropOverlay, buildFormatGridHtml } from '../drop-overlay.ts';
import { formatTimeMs, parseDurationInputMs } from '../format-time.ts';
import { SubsongPickerDialog } from '../subsong-dialog.ts';
import { mountTemplate } from '../template.ts';
import {
  clientXToTimeMs,
  renderTimeRuler,
  renderTrackWaveform,
  type TimelineViewport,
} from '../waveform-renderer.ts';
import aboutHtml from './about.html?raw';
import licensesHtml from './licenses.html?raw';
import playerViewHtml from './player-view.html?raw';

interface TrackRowBinding {
  readonly voiceIndex: number;
  readonly channel: ChannelPeaks;
  readonly rowEl: HTMLElement;
  readonly collapseBtn: HTMLButtonElement;
  readonly ledEl: HTMLElement | null;
  readonly muteBtn: HTMLButtonElement;
  readonly soloBtn: HTMLButtonElement;
  readonly vuFillEl: HTMLElement;
  readonly vuPeakEl: HTMLElement;
  readonly waveWrap: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  vuLevel: number;
  vuPeakHold: number;
  vuPeakHoldUntil: number;
  ledActive: boolean;
}

export interface MountPlayerViewOptions {
  readonly player: GmeAudioPlayer;
  readonly analyzer: SongAnalyzer;
}

const MIN_HZOOM = 2;
const MAX_HZOOM = 220;
const MIN_VZOOM = 44;
const MAX_VZOOM = 220;
const RETURN_ON_PAUSE_STORAGE_KEY = 'chipsplit:return-on-pause';

export function mountPlayerView(
  container: HTMLElement,
  options: MountPlayerViewOptions,
): void {
  mountTemplate(container, playerViewHtml);

  const { player, analyzer } = options;

  const q = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const el = container.querySelector<T>(selector);
    if (!el) throw new Error(`Missing player-view element: ${selector}`);
    return el;
  };

  // DOM references
  const headerMetaEl = document.querySelector<HTMLElement>('[data-header-meta]');
  const openFileBtn = q<HTMLButtonElement>('[data-action="open-file"]');
  const openFileEmptyBtn = q<HTMLButtonElement>('[data-action="open-file-empty"]');
  const fileInput = q<HTMLInputElement>('[data-file-input]');
  fileInput.accept = FILE_INPUT_ACCEPT;
  const openHelpBtn = q<HTMLButtonElement>('[data-action="open-help"]');

  const subsongControlsEl = q('[data-subsong-controls]');
  const subsongsBtn = q<HTMLButtonElement>('[data-subsongs-btn]');
  const prevSubsongBtn = q<HTMLButtonElement>('[data-action="prev-subsong"]');
  const nextSubsongBtn = q<HTMLButtonElement>('[data-action="next-subsong"]');
  const songTitleEl = q('[data-song-title]');

  const lengthLabelEl = q('[data-length-label]');
  const lengthInput = q<HTMLInputElement>('[data-length-input]');
  const applyLengthBtn = q<HTMLButtonElement>('[data-action="apply-length"]');
  const resetLengthBtn = q<HTMLButtonElement>('[data-reset-length-btn]');

  const normalizeToggle = q<HTMLInputElement>('[data-normalize-toggle]');
  const normalizeLabelEl = q('[data-normalize-label]');
  const volumeSlider = q<HTMLInputElement>('[data-volume-slider]');
  const volumeReadout = q('[data-volume-readout]');

  const seekStartBtn = q<HTMLButtonElement>('[data-action="seek-start"]');
  const togglePlayBtn = q<HTMLButtonElement>('[data-action="toggle-play"]');
  const playheadReadout = q('[data-playhead-readout]');

  const speedPresetBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-speed-preset]'));
  const speedSlider = q<HTMLInputElement>('[data-speed-slider]');
  const speedReadout = q('[data-speed-readout]');
  const followCheck = q<HTMLInputElement>('[data-follow-playhead]');
  const returnOnPauseCheck = q<HTMLInputElement>('[data-return-on-pause]');

  // Restore persisted "Return on Pause" preference
  try {
    returnOnPauseCheck.checked = window.localStorage.getItem(RETURN_ON_PAUSE_STORAGE_KEY) === '1';
  } catch {
    // Ignore storage errors in restricted browser contexts.
  }
  returnOnPauseCheck.addEventListener('change', () => {
    try {
      window.localStorage.setItem(
        RETURN_ON_PAUSE_STORAGE_KEY,
        returnOnPauseCheck.checked ? '1' : '0',
      );
    } catch {
      // Ignore storage errors.
    }
    scheduleRender();
  });

  const expandAllBtn = q<HTMLButtonElement>('[data-action="expand-all"]');
  const collapseAllBtn = q<HTMLButtonElement>('[data-action="collapse-all"]');
  const silentToggleBtn = q<HTMLButtonElement>('[data-silent-toggle-btn]');

  const workspaceEl = q('[data-workspace]');
  const emptyStateEl = q('[data-empty-state]');
  const emptyFormatsEl = q('[data-empty-formats]');
  emptyFormatsEl.innerHTML = buildFormatGridHtml();

  const rulerRowEl = q('[data-ruler-row]');
  const clearMsBtn = q<HTMLButtonElement>('[data-action="clear-ms"]');
  const rulerWrapEl = q('[data-ruler-wrap]');
  const rulerCanvas = q<HTMLCanvasElement>('[data-ruler-canvas]');

  const tracksScrollEl = q('[data-tracks-scroll]');
  const tracksListEl = q('[data-tracks-list]');

  const bottomBarEl = q('[data-bottom-bar]');
  const channelSummaryEl = q('[data-channel-summary]');
  const hscrollContainer = q('[data-hscroll-container]');
  const hscrollContent = q('[data-hscroll-content]');
  const hzoomSlider = q<HTMLInputElement>('[data-hzoom-slider]');
  const fitHZoomBtn = q<HTMLButtonElement>('[data-action="fit-hzoom"]');
  const vzoomSlider = q<HTMLInputElement>('[data-vzoom-slider]');
  const fitVZoomBtn = q<HTMLButtonElement>('[data-action="fit-vzoom"]');

  const analysisOverlayEl = q('[data-analysis-overlay]');
  const analysisTitleEl = q('[data-analysis-title]');
  const analysisFillEl = q('[data-analysis-fill]');
  const analysisLabelEl = q('[data-analysis-label]');
  const cancelAnalysisBtn = q<HTMLButtonElement>('[data-action="cancel-analysis"]');

  const statusTextEl = q('[data-status-text]');
  const cursorReadoutEl = q('[data-cursor-readout]');

  const subsongDialogEl = q<HTMLDialogElement>('[data-subsong-dialog]');
  const subsongDialog = new SubsongPickerDialog({
    dialog: subsongDialogEl,
    player,
  });

  // About & Keyboard Shortcuts Dialog + Third-Party Licences Sub-Dialog
  const helpDialog = q<HTMLDialogElement>('[data-help-dialog]');
  const helpVersionEl = q('[data-help-version]');
  const helpAboutEl = q('[data-help-about]');
  const openLicensesBtn = q<HTMLButtonElement>('[data-action="open-licenses"]');
  const helpCloseBtn = q<HTMLButtonElement>('[data-help-close]');
  helpVersionEl.textContent = `build ${APP_VERSION}`;
  mountTemplate(helpAboutEl, aboutHtml);

  const licensesDialog = q<HTMLDialogElement>('[data-licenses-dialog]');
  const licensesBodyEl = q('[data-licenses-body]');
  const licensesCloseBtn = q<HTMLButtonElement>('[data-licenses-close]');
  mountTemplate(licensesBodyEl, licensesHtml);
  const appLicenseEl = licensesBodyEl.querySelector<HTMLElement>('[data-app-license-text]');
  if (appLicenseEl) {
    appLicenseEl.textContent = appLicenseText.trim();
  }
  const lgpl21El = licensesBodyEl.querySelector<HTMLElement>('[data-lgpl21-license-text]');
  if (lgpl21El) {
    lgpl21El.textContent = lgpl21LicenseText.trim();
  }
  const gpl2El = licensesBodyEl.querySelector<HTMLElement>('[data-gpl2-license-text]');
  if (gpl2El) {
    gpl2El.textContent = gpl2LicenseText.trim();
  }

  openHelpBtn.addEventListener('click', () => {
    helpDialog.showModal();
  });
  helpCloseBtn.addEventListener('click', () => helpDialog.close());
  openLicensesBtn.addEventListener('click', () => {
    licensesDialog.showModal();
  });
  licensesCloseBtn.addEventListener('click', () => licensesDialog.close());

  for (const dlg of [helpDialog, licensesDialog]) {
    dlg.addEventListener('click', (event) => {
      if (event.target === dlg) {
        dlg.close();
      }
    });
  }

  const isAnyModalOpen = (): boolean =>
    isPreviewDialogOpen || subsongDialogEl.open || helpDialog.open || licensesDialog.open;

  // Inject transport SVGs (matched to FF1MusicEditor)
  seekStartBtn.innerHTML = beginningIcon;
  togglePlayBtn.innerHTML = playIcon;

  // Application view state
  let currentCatalog: FileCatalog | null = null;
  let currentAnalysis: SongAnalysis | null = null;
  let defaultDurationMs = DEFAULT_SONG_DURATION_MS;
  let customDurationMs: number | null = null;

  let pixelsPerSecond = 18;
  let scrollLeftPx = 0;
  let trackHeightPx = 92;
  let showSilentTracks = false;
  let currentSpeed = 1.0;
  let playheadMs = 0;
  let playAnchorMs = 0;
  let isPlaying = false;
  let isPreviewDialogOpen = false;
  let isScrubbing = false;
  let syncingHScroll = false;
  let lastWorkletPosMs = 0;
  let lastWorkletPosAt = 0;
  let meterRafId: number | null = null;
  let lastMeterFrameAt = 0;

  const trackUiStates = new Map<number, TrackUiState>();
  let trackBindings: TrackRowBinding[] = [];

  const VU_MIN_DB = -48;

  const amplitudeToMeterFraction = (absPeak: number): number => {
    if (absPeak <= 0) return 0;
    const db = 20 * Math.log10(absPeak / 32767);
    if (db <= VU_MIN_DB) return 0;
    if (db >= 0) return 1;
    return (db - VU_MIN_DB) / -VU_MIN_DB;
  };

  const sampleChannelInstantPeak = (channel: ChannelPeaks, timeMs: number, bucketsPerSec: number): number => {
    const len = channel.min.length;
    if (len === 0) return 0;
    const center = Math.floor((timeMs / 1000) * bucketsPerSec);
    // Look over a ~20ms window ending at the playhead so short percussive hits register cleanly.
    const start = Math.max(0, center - 3);
    const end = Math.min(len - 1, center);
    let best = 0;
    for (let i = start; i <= end; i++) {
      const a = Math.max(Math.abs(channel.min[i]), Math.abs(channel.max[i]));
      if (a > best) best = a;
    }
    return best;
  };

  const NOTE_ON_FLASH_MS = 110;

  /** Returns the timestamp of the latest hardware note-on <= timeMs, or -1 if none. */
  const findLatestNoteOnMs = (times: Int32Array, timeMs: number): number => {
    let lo = 0;
    let hi = times.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = times[mid];
      if (t <= timeMs) {
        ans = t;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  };

  const resetAllMeters = () => {
    for (const b of trackBindings) {
      b.vuLevel = 0;
      b.vuPeakHold = 0;
      b.vuPeakHoldUntil = 0;
      if (b.ledEl && b.ledActive) {
        b.ledActive = false;
        b.ledEl.classList.remove('is-active');
      }
      b.vuFillEl.style.clipPath = 'inset(0 100% 0 0)';
      b.vuPeakEl.style.opacity = '0';
    }
  };

  const stepMeters = (now: number) => {
    meterRafId = null;
    if (!currentAnalysis || trackBindings.length === 0) return;

    const dtMs = lastMeterFrameAt > 0 ? Math.min(100, Math.max(1, now - lastMeterFrameAt)) : 16;
    lastMeterFrameAt = now;

    // Smoothly interpolate playhead between 30 Hz worklet updates while playing.
    let sampleMs = playheadMs;
    if (isPlaying && !isScrubbing && lastWorkletPosAt > 0) {
      const elapsed = Math.max(0, now - lastWorkletPosAt);
      const interp = lastWorkletPosMs + elapsed * currentSpeed;
      sampleMs = Math.min(currentAnalysis.durationPlan.totalDurationMs, interp);
      playheadMs = sampleMs;
      renderAllCanvases();
      playheadReadout.textContent = `${formatTimeMs(playheadMs, true)} / ${formatTimeMs(currentAnalysis.durationPlan.totalDurationMs, true)}`;
    }

    const activeSample = isPlaying || isScrubbing;
    const decayPerMs = 0.0028; // ~350ms full-scale falloff
    const peakDecayPerMs = 0.0014;
    let anyResidual = false;

    for (const b of trackBindings) {
      const rawPeak = activeSample
        ? sampleChannelInstantPeak(b.channel, sampleMs, currentAnalysis.bucketsPerSec)
        : 0;
      const targetLevel = amplitudeToMeterFraction(rawPeak);

      if (targetLevel >= b.vuLevel) {
        b.vuLevel = targetLevel;
      } else {
        b.vuLevel = Math.max(0, b.vuLevel - decayPerMs * dtMs);
      }

      if (b.vuLevel >= b.vuPeakHold) {
        b.vuPeakHold = b.vuLevel;
        b.vuPeakHoldUntil = now + 380;
      } else if (now > b.vuPeakHoldUntil) {
        b.vuPeakHold = Math.max(b.vuLevel, b.vuPeakHold - peakDecayPerMs * dtMs);
      }

      if (b.ledEl && b.channel.noteOnTimesMs) {
        const latestNoteOn = activeSample ? findLatestNoteOnMs(b.channel.noteOnTimesMs, sampleMs) : -1;
        const flashWindowMs = NOTE_ON_FLASH_MS * currentSpeed;
        const isNoteOnActive =
          latestNoteOn >= 0 && sampleMs - latestNoteOn <= flashWindowMs;
        if (isNoteOnActive !== b.ledActive) {
          b.ledActive = isNoteOnActive;
          b.ledEl.classList.toggle('is-active', isNoteOnActive);
        }
      }

      const rightInsetPct = ((1 - b.vuLevel) * 100).toFixed(1);
      b.vuFillEl.style.clipPath = `inset(0 ${rightInsetPct}% 0 0)`;

      if (b.vuPeakHold > 0.02) {
        b.vuPeakEl.style.left = `${(b.vuPeakHold * 100).toFixed(1)}%`;
        b.vuPeakEl.style.opacity = '0.9';
        anyResidual = true;
      } else {
        b.vuPeakEl.style.opacity = '0';
      }

      if (b.vuLevel > 0.002 || b.ledActive) {
        anyResidual = true;
      }
    }

    if (isPlaying || isScrubbing || anyResidual) {
      meterRafId = requestAnimationFrame(stepMeters);
    } else {
      lastMeterFrameAt = 0;
    }
  };

  const ensureMeterLoop = () => {
    if (meterRafId === null) {
      lastMeterFrameAt = performance.now();
      meterRafId = requestAnimationFrame(stepMeters);
    }
  };

  let renderScheduled = false;
  const scheduleRender = () => {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      renderAllCanvases();
    });
  };

  const setStatus = (text: string, isError = false) => {
    statusTextEl.textContent = text;
    statusTextEl.classList.toggle('is-error', isError);
  };

  const getViewport = (): TimelineViewport => ({
    durationMs: currentAnalysis?.durationPlan.totalDurationMs ?? 0,
    pixelsPerSecond,
    scrollLeftPx,
    playheadMs,
    returnAnchorMs: returnOnPauseCheck.checked && isPlaying ? playAnchorMs : null,
    fadeStartMs: currentAnalysis?.durationPlan.fadeStartMs ?? null,
    fadeDurationMs: currentAnalysis?.durationPlan.fadeDurationMs ?? 0,
  });

  const computeEffectiveMuteState = (): {
    mutedVoices: Uint8Array;
    anySolo: boolean;
    anyMutedOrSoloed: boolean;
  } => {
    if (!currentAnalysis) {
      return { mutedVoices: new Uint8Array(0), anySolo: false, anyMutedOrSoloed: false };
    }
    let anySolo = false;
    let anyMutedOrSoloed = false;
    for (const ch of currentAnalysis.channels) {
      const st = trackUiStates.get(ch.voiceIndex);
      if (st?.soloed) anySolo = true;
      if (st?.muted || st?.soloed) anyMutedOrSoloed = true;
    }

    const mutedVoices = new Uint8Array(currentAnalysis.channels.length);
    for (const ch of currentAnalysis.channels) {
      const st = trackUiStates.get(ch.voiceIndex);
      const audible = anySolo ? Boolean(st?.soloed && !st?.muted) : !st?.muted;
      mutedVoices[ch.voiceIndex] = audible ? 0 : 1;
    }
    return { mutedVoices, anySolo, anyMutedOrSoloed };
  };

  const syncMuteSoloToAudioAndDom = () => {
    const { mutedVoices, anySolo, anyMutedOrSoloed } = computeEffectiveMuteState();
    player.setMutedVoices(mutedVoices);
    clearMsBtn.hidden = !anyMutedOrSoloed;

    for (const binding of trackBindings) {
      const st = trackUiStates.get(binding.voiceIndex) ?? {
        muted: false,
        soloed: false,
        collapsed: false,
      };
      const effectivelyMuted = anySolo ? !(st.soloed && !st.muted) : st.muted;
      binding.muteBtn.classList.toggle('is-muted', st.muted);
      binding.soloBtn.classList.toggle('is-soloed', st.soloed);
      binding.rowEl.classList.toggle('is-effectively-muted', effectivelyMuted);
      binding.rowEl.classList.toggle('is-collapsed', st.collapsed);
      binding.collapseBtn.textContent = st.collapsed ? '▸' : '▾';
      binding.collapseBtn.title = st.collapsed ? 'Expand track' : 'Collapse track';
    }

    scheduleRender();
  };

  const updateHorizontalScrollMetrics = () => {
    if (!currentAnalysis) return;
    const viewW = rulerWrapEl.clientWidth || hscrollContainer.clientWidth || 600;
    const totalPx = Math.max(1, Math.ceil((currentAnalysis.durationPlan.totalDurationMs / 1000) * pixelsPerSecond));
    const maxScroll = Math.max(0, totalPx - viewW);
    const trackW = hscrollContainer.clientWidth || viewW;
    hscrollContent.style.width = `${Math.ceil(trackW + maxScroll)}px`;
    scrollLeftPx = Math.max(0, Math.min(maxScroll, scrollLeftPx));
    if (Math.abs(hscrollContainer.scrollLeft - scrollLeftPx) > 1) {
      syncingHScroll = true;
      hscrollContainer.scrollLeft = scrollLeftPx;
      syncingHScroll = false;
    }
  };

  const setHorizontalZoom = (nextPps: number, anchorClientX?: number) => {
    if (!currentAnalysis) return;
    const clamped = Math.max(MIN_HZOOM, Math.min(MAX_HZOOM, nextPps));
    const oldPps = pixelsPerSecond;
    if (Math.abs(clamped - oldPps) < 0.01) return;

    const rulerRect = rulerWrapEl.getBoundingClientRect();
    const viewW = rulerRect.width || 600;
    const playheadSec = playheadMs / 1000;
    const prevPlayheadX = playheadSec * oldPps - scrollLeftPx;

    if (anchorClientX !== undefined) {
      const mouseAnchorX = Math.max(0, Math.min(viewW, anchorClientX - rulerRect.left));
      const timeUnderMouseSec = (scrollLeftPx + mouseAnchorX) / oldPps;
      pixelsPerSecond = clamped;
      scrollLeftPx = Math.max(0, timeUnderMouseSec * clamped - mouseAnchorX);

      // Keep playhead within the resulting viewport if mouse-anchored zoom would push it out
      const newPlayheadX = playheadSec * clamped - scrollLeftPx;
      if (newPlayheadX < 24) {
        scrollLeftPx = Math.max(0, playheadSec * clamped - 24);
      } else if (newPlayheadX > viewW - 24) {
        scrollLeftPx = Math.max(0, playheadSec * clamped - (viewW - 24));
      }
    } else {
      // Anchor zoom on the playhead's current on-screen X (or ~35% from left if offscreen)
      const anchorX =
        prevPlayheadX >= 24 && prevPlayheadX <= viewW - 24 ? prevPlayheadX : viewW * 0.35;
      pixelsPerSecond = clamped;
      scrollLeftPx = Math.max(0, playheadSec * clamped - anchorX);
    }

    hzoomSlider.value = String(Math.round(clamped));
    updateHorizontalScrollMetrics();
    scheduleRender();
  };

  const fitHorizontalZoom = () => {
    if (!currentAnalysis) return;
    const width = rulerWrapEl.clientWidth || Math.max(400, workspaceEl.clientWidth - 230);
    const durationSec = Math.max(1, currentAnalysis.durationPlan.totalDurationMs / 1000);
    const targetPps = Math.max(MIN_HZOOM, Math.min(MAX_HZOOM, (width - 12) / durationSec));
    pixelsPerSecond = targetPps;
    scrollLeftPx = 0;
    hzoomSlider.value = String(Math.round(targetPps));
    updateHorizontalScrollMetrics();
    scheduleRender();
  };

  const setVerticalZoom = (heightPx: number) => {
    const clamped = Math.max(MIN_VZOOM, Math.min(MAX_VZOOM, Math.round(heightPx)));
    trackHeightPx = clamped;
    vzoomSlider.value = String(clamped);
    container.style.setProperty('--track-height', `${clamped}px`);
    scheduleRender();
  };

  const fitVerticalZoom = () => {
    const visibleCount = trackBindings.length;
    if (visibleCount <= 0) return;
    let collapsedCount = 0;
    for (const b of trackBindings) {
      if (trackUiStates.get(b.voiceIndex)?.collapsed) collapsedCount++;
    }
    const expandedCount = visibleCount - collapsedCount;
    if (expandedCount <= 0) return;
    const availH = tracksScrollEl.clientHeight || Math.max(200, workspaceEl.clientHeight - 62);
    const remainingH = Math.max(MIN_VZOOM, availH - collapsedCount * 30);
    const idealPx = Math.floor(remainingH / expandedCount);
    setVerticalZoom(idealPx);
  };

  const renderAllCanvases = () => {
    if (!currentAnalysis) return;
    const viewport = getViewport();
    renderTimeRuler(rulerCanvas, viewport);

    const { anySolo } = computeEffectiveMuteState();
    for (const binding of trackBindings) {
      const st = trackUiStates.get(binding.voiceIndex) ?? {
        muted: false,
        soloed: false,
        collapsed: false,
      };
      const effectivelyMuted = anySolo ? !(st.soloed && !st.muted) : st.muted;
      renderTrackWaveform(
        binding.canvas,
        binding.channel,
        currentAnalysis.bucketsPerSec,
        viewport,
        {
          collapsed: st.collapsed,
          effectivelyMuted,
          durationPlan: currentAnalysis.durationPlan,
        },
      );
    }
  };

  const buildTrackRows = () => {
    tracksListEl.innerHTML = '';
    trackBindings = [];
    if (!currentAnalysis) return;

    const silentCount = currentAnalysis.channels.filter((c) => c.isSilent).length;
    const visibleChannels = currentAnalysis.channels.filter((c) => showSilentTracks || !c.isSilent);
    // Fallback: if ALL channels are silent, show them so the user isn't staring at a blank list.
    const channelsToRender = visibleChannels.length > 0 ? visibleChannels : currentAnalysis.channels;

    if (silentCount > 0) {
      silentToggleBtn.hidden = false;
      silentToggleBtn.textContent = showSilentTracks
        ? `Hide Silent (${silentCount})`
        : `Show Silent (${silentCount})`;
      silentToggleBtn.classList.toggle('is-active', showSilentTracks);
    } else {
      silentToggleBtn.hidden = true;
    }

    const activeCount = currentAnalysis.channels.length - silentCount;
    channelSummaryEl.textContent = silentCount > 0
      ? `Channels (${activeCount}/${currentAnalysis.channels.length})`
      : `Channels (${currentAnalysis.channels.length})`;

    const frag = document.createDocumentFragment();

    for (const channel of channelsToRender) {
      const state = trackUiStates.get(channel.voiceIndex) ?? {
        muted: false,
        soloed: false,
        collapsed: false,
      };
      trackUiStates.set(channel.voiceIndex, state);

      const row = document.createElement('div');
      row.className = 'track-row';
      if (state.collapsed) row.classList.add('is-collapsed');
      if (channel.isSilent) row.classList.add('is-silent-channel');

      const header = document.createElement('div');
      header.className = 'track-header';

      const colorBar = document.createElement('div');
      colorBar.className = 'track-color-bar';
      colorBar.style.background = channel.color;

      const topRow = document.createElement('div');
      topRow.className = 'track-header-top';

      const collapseBtn = document.createElement('button');
      collapseBtn.type = 'button';
      collapseBtn.className = 'btn btn-ghost btn-collapse';
      collapseBtn.textContent = state.collapsed ? '▸' : '▾';
      collapseBtn.title = state.collapsed ? 'Expand track' : 'Collapse track';

      let ledEl: HTMLElement | null = null;
      if (channel.noteOnTimesMs !== undefined) {
        ledEl = document.createElement('span');
        ledEl.className = 'track-led';
        ledEl.style.setProperty('--led-color', channel.color);
        ledEl.title = 'Hardware note-on trigger';
      }

      const nameEl = document.createElement('span');
      nameEl.className = 'track-name';
      nameEl.textContent = channel.name;
      nameEl.title = channel.name;

      const tagEl = document.createElement('span');
      tagEl.className = 'track-tag';
      tagEl.textContent = channel.isSilent ? 'silent' : `CH ${channel.voiceIndex + 1}`;

      if (ledEl) {
        topRow.append(collapseBtn, ledEl, nameEl, tagEl);
      } else {
        topRow.append(collapseBtn, nameEl, tagEl);
      }

      const controlsRow = document.createElement('div');
      controlsRow.className = 'track-header-controls';

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'btn btn-ms btn-mute';
      muteBtn.textContent = 'M';
      muteBtn.title = `Mute ${channel.name}`;

      const soloBtn = document.createElement('button');
      soloBtn.type = 'button';
      soloBtn.className = 'btn btn-ms btn-solo';
      soloBtn.textContent = 'S';
      soloBtn.title = `Solo ${channel.name}`;

      const vuEl = document.createElement('div');
      vuEl.className = 'track-vu';
      vuEl.title = `${channel.name} live level (-48 dB to 0 dB)`;

      const vuFillEl = document.createElement('div');
      vuFillEl.className = 'track-vu-fill';

      const vuPeakEl = document.createElement('div');
      vuPeakEl.className = 'track-vu-peak';

      vuEl.append(vuFillEl, vuPeakEl);
      controlsRow.append(muteBtn, soloBtn, vuEl);

      header.append(colorBar, topRow, controlsRow);

      const waveWrap = document.createElement('div');
      waveWrap.className = 'track-wave-wrap';
      const canvas = document.createElement('canvas');
      canvas.className = 'track-wave-canvas';
      waveWrap.appendChild(canvas);

      row.append(header, waveWrap);
      frag.appendChild(row);

      collapseBtn.addEventListener('click', () => {
        state.collapsed = !state.collapsed;
        syncMuteSoloToAudioAndDom();
      });

      muteBtn.addEventListener('click', () => {
        state.muted = !state.muted;
        syncMuteSoloToAudioAndDom();
      });

      soloBtn.addEventListener('click', () => {
        state.soloed = !state.soloed;
        syncMuteSoloToAudioAndDom();
      });

      wireSeekInteraction(waveWrap);

      trackBindings.push({
        voiceIndex: channel.voiceIndex,
        channel,
        rowEl: row,
        collapseBtn,
        ledEl,
        muteBtn,
        soloBtn,
        vuFillEl,
        vuPeakEl,
        waveWrap,
        canvas,
        vuLevel: 0,
        vuPeakHold: 0,
        vuPeakHoldUntil: 0,
        ledActive: false,
      });
    }

    tracksListEl.appendChild(frag);
    syncMuteSoloToAudioAndDom();
  };

  const seekAndUpdateAnchor = (ms: number, keepInView = false) => {
    if (!currentAnalysis) return;
    const clamped = Math.max(0, Math.min(currentAnalysis.durationPlan.totalDurationMs, ms));
    if (keepInView) {
      const viewW = rulerWrapEl.clientWidth || 600;
      const targetX = (clamped / 1000) * pixelsPerSecond;
      if (clamped === 0) {
        scrollLeftPx = 0;
        updateHorizontalScrollMetrics();
      } else if (targetX < scrollLeftPx || targetX > scrollLeftPx + viewW) {
        scrollLeftPx = Math.max(0, targetX - viewW * 0.15);
        updateHorizontalScrollMetrics();
      }
    }
    playheadMs = clamped;
    playAnchorMs = clamped;
    lastWorkletPosMs = clamped;
    lastWorkletPosAt = performance.now();
    updateTransportUi();
    scheduleRender();
    ensureMeterLoop();
    player.seek(clamped);
  };

  const seekFromPointer = (element: HTMLElement, clientX: number) => {
    if (!currentAnalysis) return;
    const ms = clientXToTimeMs(element, clientX, getViewport());
    seekAndUpdateAnchor(ms, false);
  };

  const wireSeekInteraction = (target: HTMLElement) => {
    target.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !currentAnalysis) return;
      isScrubbing = true;
      target.setPointerCapture(event.pointerId);
      seekFromPointer(target, event.clientX);
    });

    target.addEventListener('pointermove', (event) => {
      if (!currentAnalysis) return;
      const hoverMs = clientXToTimeMs(target, event.clientX, getViewport());
      cursorReadoutEl.textContent = `Cursor: ${formatTimeMs(hoverMs, true)}`;
      if (isScrubbing) {
        seekFromPointer(target, event.clientX);
      }
    });

    target.addEventListener('pointerup', (event) => {
      if (!isScrubbing) return;
      isScrubbing = false;
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
    });

    target.addEventListener('pointerleave', () => {
      if (!isScrubbing) {
        cursorReadoutEl.textContent = '';
      }
    });
  };

  wireSeekInteraction(rulerWrapEl);

  const updateTransportUi = () => {
    const hasSong = currentAnalysis !== null;
    const durationMs = currentAnalysis?.durationPlan.totalDurationMs ?? 0;

    seekStartBtn.disabled = !hasSong;
    togglePlayBtn.disabled = !hasSong;
    expandAllBtn.disabled = !hasSong;
    collapseAllBtn.disabled = !hasSong;

    togglePlayBtn.classList.toggle('is-playing', isPlaying);
    togglePlayBtn.title = isPlaying ? 'Pause (Space)' : 'Play (Space)';
    togglePlayBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
    playheadReadout.textContent = `${formatTimeMs(playheadMs, true)} / ${formatTimeMs(durationMs, true)}`;
  };

  const updateSpeedUi = (speed: number) => {
    lastWorkletPosMs = playheadMs;
    lastWorkletPosAt = performance.now();
    currentSpeed = speed;
    speedSlider.value = String(speed);
    speedReadout.textContent = `${speed.toFixed(2)}×`;
    for (const btn of speedPresetBtns) {
      const preset = Number(btn.dataset.speedPreset);
      btn.classList.toggle('is-active', Math.abs(preset - speed) < 0.005);
    }
  };

  const getActiveTrackIndices = (catalog: FileCatalog): number[] => {
    const active: number[] = [];
    for (let i = 0; i < catalog.tracks.length; i++) {
      if (catalog.tracks[i].hasAudio !== false) {
        active.push(i);
      }
    }
    return active.length > 0 ? active : catalog.tracks.map((_, i) => i);
  };

  const updateSongHeaderUi = () => {
    if (!currentCatalog || !currentAnalysis) {
      subsongControlsEl.hidden = true;
      songTitleEl.hidden = true;
      if (headerMetaEl) headerMetaEl.textContent = '';
      return;
    }

    const meta = currentAnalysis.metadata;
    const plan = currentAnalysis.durationPlan;

    if (currentCatalog.trackCount > 1) {
      const activeIndices = getActiveTrackIndices(currentCatalog);
      const posInActive = activeIndices.indexOf(currentAnalysis.trackIndex);
      subsongControlsEl.hidden = false;
      subsongsBtn.textContent = activeIndices.length < currentCatalog.trackCount
        ? `Subsong #${currentAnalysis.trackIndex + 1} (${activeIndices.length} active)…`
        : `Subsong ${currentAnalysis.trackIndex + 1} / ${currentCatalog.trackCount}…`;
      prevSubsongBtn.disabled = posInActive <= 0;
      nextSubsongBtn.disabled = posInActive < 0 || posInActive >= activeIndices.length - 1;
    } else {
      subsongControlsEl.hidden = true;
    }

    const titleParts = [meta.game || currentCatalog.fileName, meta.song].filter(Boolean);
    songTitleEl.textContent = titleParts.join(' — ');
    songTitleEl.title = songTitleEl.textContent;
    songTitleEl.hidden = false;

    const lengthDesc = plan.trimmedSilence
      ? 'silence trimmed'
      : plan.source === 'loop'
        ? '1 loop + 10s fade'
        : plan.source === 'metadata'
          ? 'metadata + 10s fade'
          : plan.source === 'custom'
            ? 'custom length'
            : 'default length';

    const cpDesc = currentAnalysis.supportsCheckpoints && currentAnalysis.checkpoints.length > 0
      ? ` • ${currentAnalysis.checkpoints.length} SPC seek checkpoints`
      : '';
    const engineTag = currentAnalysis.backend === 'vgm' ? 'libvgm' : 'libgme';
    const normDesc = currentAnalysis.normalizationGain > 1.001
      ? ` • Norm ${formatGainDb(currentAnalysis.normalizationGain)}`
      : '';

    if (headerMetaEl) {
      headerMetaEl.textContent = `${meta.system || 'Chiptune'} (${engineTag}) • ${formatTimeMs(plan.totalDurationMs, true)} (${lengthDesc})${normDesc}${cpDesc}`;
    }

    normalizeLabelEl.textContent = currentAnalysis.normalizationGain > 1.001
      ? `Normalize (${formatGainDb(currentAnalysis.normalizationGain)})`
      : 'Normalize';

    lengthLabelEl.textContent = customDurationMs !== null ? 'Custom Len' : 'Default Len';
    lengthInput.value = formatTimeMs(customDurationMs ?? defaultDurationMs);
    lengthInput.classList.remove('is-invalid');
    resetLengthBtn.hidden = customDurationMs === null;
  };

  const getActivePreGain = (analysis: SongAnalysis | null): number => {
    if (!analysis || !normalizeToggle.checked) return 1;
    return analysis.normalizationGain;
  };

  const loadAnalysisIntoPlayer = async (
    catalog: FileCatalog,
    analysis: SongAnalysis,
    autoPlay: boolean,
  ) => {
    const { mutedVoices } = computeEffectiveMuteState();
    await player.load({
      backend: catalog.backend,
      fileBytes: getCatalogTrackBytes(catalog, analysis.trackIndex),
      trackIndex: getCatalogEngineTrackIndex(catalog, analysis.trackIndex),
      durationMs: analysis.durationPlan.totalDurationMs,
      fadeStartMs: analysis.durationPlan.fadeStartMs,
      fadeDurationMs: analysis.durationPlan.fadeDurationMs,
      mutedVoices,
      speed: currentSpeed,
      preGain: getActivePreGain(analysis),
      checkpoints: analysis.checkpoints,
      autoPlay,
    });
  };

  const openAndAnalyzeTrack = async (
    catalog: FileCatalog,
    trackIndex: number,
    optionsOverride?: { preserveUiState?: boolean },
  ) => {
    player.pause();
    analysisOverlayEl.hidden = false;
    analysisTitleEl.textContent = `Analyzing ${catalog.tracks[trackIndex]?.song || `Track ${trackIndex + 1}`}…`;
    analysisFillEl.style.width = '5%';
    analysisLabelEl.textContent = 'Starting analysis…';
    setStatus(`Analyzing ${catalog.fileName} (track ${trackIndex + 1})…`);

    try {
      const analysis = await analyzer.analyzeTrack(
        catalog,
        trackIndex,
        {
          defaultDurationMs,
          customDurationMs,
        },
        (progress) => {
          analysisLabelEl.textContent = progress.label;
          const pct = progress.phase === 'pass1'
            ? 20
            : 25 + Math.round((progress.completed / Math.max(1, progress.total)) * 75);
          analysisFillEl.style.width = `${pct}%`;
        },
      );

      analysisOverlayEl.hidden = true;
      if (!analysis) {
        setStatus('Analysis cancelled.');
        return;
      }

      currentCatalog = catalog;
      currentAnalysis = analysis;
      playheadMs = 0;
      playAnchorMs = 0;
      lastWorkletPosMs = 0;
      lastWorkletPosAt = 0;
      isPlaying = false;
      resetAllMeters();

      if (!optionsOverride?.preserveUiState) {
        trackUiStates.clear();
        showSilentTracks = false;
      }

      emptyStateEl.hidden = true;
      rulerRowEl.hidden = false;
      tracksScrollEl.hidden = false;
      bottomBarEl.hidden = false;

      updateSongHeaderUi();
      buildTrackRows();
      updateTransportUi();
      if (!optionsOverride?.preserveUiState) {
        fitVerticalZoom();
      }
      fitHorizontalZoom();

      await loadAnalysisIntoPlayer(catalog, analysis, false);

      const hiddenSilent = analysis.channels.filter((c) => c.isSilent).length;
      if (analysis.rawMaxAbsPeak < NORMALIZE_MIN_SIGNAL) {
        setStatus(
          `Loaded ${analysis.metadata.song || catalog.fileName}, but no audio signal was detected (the file may be silent or use an unemulated chip/external sample ROM).`,
          true,
        );
      } else {
        const silentNote = hiddenSilent > 0 ? ` (${hiddenSilent} silent channel${hiddenSilent === 1 ? '' : 's'} hidden)` : '';
        const trimNote = analysis.durationPlan.trimmedSilence ? ' • trimmed trailing silence' : '';
        const gainNote = analysis.normalizationGain > 1.001
          ? ` • normalized ${formatGainDb(analysis.normalizationGain)}`
          : '';
        setStatus(
          `Loaded ${analysis.metadata.song || catalog.fileName} — ${analysis.channels.length - hiddenSilent} active channels${silentNote}${gainNote}${trimNote}.`,
        );
      }
    } catch (error) {
      analysisOverlayEl.hidden = true;
      setStatus(
        error instanceof Error ? `Failed to analyze track: ${error.message}` : 'Analysis failed.',
        true,
      );
    }
  };

  const handleOpenFile = async (file: File) => {
    setStatus(`Reading ${file.name}…`);
    let showedProbeOverlay = false;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const catalog = await analyzer.inspectFile(file.name, bytes, (progress) => {
        if (progress.phase === 'probe' && progress.total > 16) {
          showedProbeOverlay = true;
          analysisOverlayEl.hidden = false;
          analysisTitleEl.textContent = `Scanning ${file.name}…`;
          analysisLabelEl.textContent = progress.label;
          const pct = Math.round((progress.completed / Math.max(1, progress.total)) * 100);
          analysisFillEl.style.width = `${pct}%`;
        }
      });

      if (showedProbeOverlay) {
        analysisOverlayEl.hidden = true;
      }

      if (catalog.trackCount <= 0) {
        setStatus(`No playable tracks found in ${file.name}.`, true);
        return;
      }

      const activeIndices = getActiveTrackIndices(catalog);
      if (catalog.trackCount === 1 || activeIndices.length === 1) {
        customDurationMs = null;
        await openAndAnalyzeTrack(catalog, activeIndices[0] ?? 0);
        return;
      }

      // Multi-track file: open subsong picker with live preview!
      player.pause();
      isPreviewDialogOpen = true;
      const chosenTrack = await subsongDialog.open(catalog, activeIndices[0] ?? 0);
      isPreviewDialogOpen = false;

      if (chosenTrack !== null) {
        customDurationMs = null;
        await openAndAnalyzeTrack(catalog, chosenTrack);
      } else if (currentCatalog && currentAnalysis) {
        // Restore previously loaded track into the audio engine after cancelling preview.
        await loadAnalysisIntoPlayer(currentCatalog, currentAnalysis, false);
        setStatus('Subsong selection cancelled.');
      } else {
        setStatus('Ready — drop a chiptune file anywhere or click Open File.');
      }
    } catch (error) {
      if (showedProbeOverlay) {
        analysisOverlayEl.hidden = true;
      }
      isPreviewDialogOpen = false;
      setStatus(
        error instanceof Error ? `Could not open ${file.name}: ${error.message}` : `Could not open ${file.name}.`,
        true,
      );
    }
  };

  // Drag & Drop overlay across entire browser window
  attachGlobalDropOverlay((file) => {
    void handleOpenFile(file);
  });

  // File picker buttons
  const triggerFilePicker = () => {
    fileInput.value = '';
    fileInput.click();
  };
  openFileBtn.addEventListener('click', triggerFilePicker);
  openFileEmptyBtn.addEventListener('click', triggerFilePicker);
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) {
      void handleOpenFile(file);
    }
  });

  // Subsong picker reopen + prev/next buttons
  subsongsBtn.addEventListener('click', async () => {
    if (!currentCatalog || !currentAnalysis) return;
    player.pause();
    isPreviewDialogOpen = true;
    const chosen = await subsongDialog.open(currentCatalog, currentAnalysis.trackIndex);
    isPreviewDialogOpen = false;
    if (chosen !== null && chosen !== currentAnalysis.trackIndex) {
      customDurationMs = null;
      await openAndAnalyzeTrack(currentCatalog, chosen);
    } else {
      // Reload current track into worklet in case user previewed something else.
      await loadAnalysisIntoPlayer(currentCatalog, currentAnalysis, false);
      if (playheadMs > 0) player.seek(playheadMs);
    }
  });

  prevSubsongBtn.addEventListener('click', () => {
    if (!currentCatalog || !currentAnalysis) return;
    const activeIndices = getActiveTrackIndices(currentCatalog);
    const pos = activeIndices.indexOf(currentAnalysis.trackIndex);
    if (pos <= 0) return;
    customDurationMs = null;
    void openAndAnalyzeTrack(currentCatalog, activeIndices[pos - 1]);
  });

  nextSubsongBtn.addEventListener('click', () => {
    if (!currentCatalog || !currentAnalysis) return;
    const activeIndices = getActiveTrackIndices(currentCatalog);
    const pos = activeIndices.indexOf(currentAnalysis.trackIndex);
    if (pos < 0 || pos >= activeIndices.length - 1) return;
    customDurationMs = null;
    void openAndAnalyzeTrack(currentCatalog, activeIndices[pos + 1]);
  });

  // Render length apply / reset
  const applyDurationInput = () => {
    const parsed = parseDurationInputMs(lengthInput.value);
    if (parsed === null) {
      lengthInput.classList.add('is-invalid');
      setStatus('Invalid duration. Enter mm:ss (e.g. 3:00) or seconds >= 5.', true);
      return;
    }
    lengthInput.classList.remove('is-invalid');
    lengthInput.value = formatTimeMs(parsed);

    if (!currentAnalysis || !currentCatalog) {
      defaultDurationMs = parsed;
      setStatus(`Default render length set to ${formatTimeMs(parsed)}.`);
      return;
    }

    const meta = currentAnalysis.metadata;
    const hasFileLength = meta.loopLengthMs > 0 || meta.lengthMs > 0;
    if (hasFileLength) {
      customDurationMs = parsed;
    } else {
      defaultDurationMs = parsed;
      customDurationMs = null;
    }
    void openAndAnalyzeTrack(currentCatalog, currentAnalysis.trackIndex, { preserveUiState: true });
  };

  applyLengthBtn.addEventListener('click', applyDurationInput);
  lengthInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      applyDurationInput();
    }
  });

  resetLengthBtn.addEventListener('click', () => {
    if (!currentCatalog || !currentAnalysis) return;
    customDurationMs = null;
    void openAndAnalyzeTrack(currentCatalog, currentAnalysis.trackIndex, { preserveUiState: true });
  });

  // Normalization toggle & master volume
  normalizeToggle.addEventListener('change', () => {
    player.setPreGain(getActivePreGain(currentAnalysis));
  });

  volumeSlider.addEventListener('input', () => {
    const pct = Number(volumeSlider.value);
    volumeReadout.textContent = `${pct}%`;
    player.setMasterGain(pct / 100);
  });

  // Transport buttons
  const togglePlayback = () => {
    if (!currentAnalysis) return;
    if (isPlaying) {
      player.pause();
      if (returnOnPauseCheck.checked) {
        const viewW = rulerWrapEl.clientWidth || 600;
        const anchorPx = (playAnchorMs / 1000) * pixelsPerSecond;
        const currentAnchorX = anchorPx - scrollLeftPx;
        if (currentAnchorX < 0 || currentAnchorX > viewW) {
          scrollLeftPx = Math.max(0, anchorPx - viewW * 0.25);
          updateHorizontalScrollMetrics();
        }
        playheadMs = playAnchorMs;
        lastWorkletPosMs = playAnchorMs;
        lastWorkletPosAt = performance.now();
        player.seek(playAnchorMs);
        updateTransportUi();
        scheduleRender();
      }
    } else {
      playAnchorMs = playheadMs;
      void player.play();
    }
  };

  togglePlayBtn.addEventListener('click', togglePlayback);

  seekStartBtn.addEventListener('click', () => {
    if (!currentAnalysis) return;
    seekAndUpdateAnchor(0, true);
  });

  // Speed presets & slider
  for (const btn of speedPresetBtns) {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.speedPreset);
      updateSpeedUi(val);
      player.setSpeed(val);
    });
  }

  speedSlider.addEventListener('input', () => {
    const val = Number(speedSlider.value);
    updateSpeedUi(val);
    player.setSpeed(val);
  });

  // Track collapse / expand / silent / reset M/S
  expandAllBtn.addEventListener('click', () => {
    for (const st of trackUiStates.values()) {
      st.collapsed = false;
    }
    syncMuteSoloToAudioAndDom();
  });

  collapseAllBtn.addEventListener('click', () => {
    for (const st of trackUiStates.values()) {
      st.collapsed = true;
    }
    syncMuteSoloToAudioAndDom();
  });

  silentToggleBtn.addEventListener('click', () => {
    showSilentTracks = !showSilentTracks;
    buildTrackRows();
  });

  clearMsBtn.addEventListener('click', () => {
    for (const st of trackUiStates.values()) {
      st.muted = false;
      st.soloed = false;
    }
    syncMuteSoloToAudioAndDom();
  });

  // Horizontal scroll & zoom
  hscrollContainer.addEventListener('scroll', () => {
    if (syncingHScroll) return;
    scrollLeftPx = hscrollContainer.scrollLeft;
    scheduleRender();
  });

  hzoomSlider.addEventListener('input', () => {
    setHorizontalZoom(Number(hzoomSlider.value));
  });

  fitHZoomBtn.addEventListener('click', () => {
    fitHorizontalZoom();
  });

  for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-hzoom-step]')) {
    btn.addEventListener('click', () => {
      const dir = Number(btn.dataset.hzoomStep);
      const factor = dir > 0 ? 1.35 : 1 / 1.35;
      setHorizontalZoom(pixelsPerSecond * factor);
    });
  }

  // Global vertical height zoom
  vzoomSlider.addEventListener('input', () => {
    setVerticalZoom(Number(vzoomSlider.value));
  });

  fitVZoomBtn.addEventListener('click', () => {
    fitVerticalZoom();
  });

  for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-vzoom-step]')) {
    btn.addEventListener('click', () => {
      const dir = Number(btn.dataset.vzoomStep);
      setVerticalZoom(trackHeightPx + dir * 16);
    });
  }

  // Wheel shortcuts on workspace: Ctrl+Wheel = H-Zoom, Alt+Wheel = V-Zoom, Shift+Wheel = H-Scroll
  workspaceEl.addEventListener(
    'wheel',
    (event) => {
      if (!currentAnalysis) return;
      if (event.ctrlKey) {
        event.preventDefault();
        const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
        setHorizontalZoom(pixelsPerSecond * factor, event.clientX);
      } else if (event.altKey) {
        event.preventDefault();
        setVerticalZoom(trackHeightPx + (event.deltaY < 0 ? 12 : -12));
      } else if (event.shiftKey) {
        event.preventDefault();
        hscrollContainer.scrollLeft += event.deltaY;
      }
    },
    { passive: false },
  );

  // Cancel in-flight analysis
  cancelAnalysisBtn.addEventListener('click', () => {
    analyzer.cancel();
    analysisOverlayEl.hidden = true;
    setStatus('Analysis cancelled.');
  });

  // Release focus from range sliders, checkboxes, and buttons after pointer clicks so
  // Space always plays/pauses instead of focusing or re-triggering a toolbar control.
  container.addEventListener('pointerup', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.type === 'range') {
      target.blur();
    }
  });
  container.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && (target.type === 'range' || target.type === 'checkbox')) {
      target.blur();
    }
  });
  container.addEventListener('click', (event) => {
    const target = event.target;
    if (event.detail > 0 && target instanceof HTMLElement) {
      const btn = target.closest('button');
      if (btn) btn.blur();
    }
  });

  // Keyboard shortcuts
  const isTextInputFocused = (el: Element | null): boolean => {
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      return true;
    }
    if (el instanceof HTMLInputElement) {
      return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type);
    }
    return false;
  };

  window.addEventListener('keydown', (event) => {
    if (isAnyModalOpen() || !currentAnalysis) return;
    const active = document.activeElement;
    if (isTextInputFocused(active)) {
      return;
    }

    if (event.key === ' ') {
      event.preventDefault();
      if (active instanceof HTMLElement && active !== document.body) {
        active.blur();
      }
      togglePlayback();
    } else if (event.key === 'Home') {
      event.preventDefault();
      seekAndUpdateAnchor(0, true);
    } else if (event.key === 'End') {
      event.preventDefault();
      seekAndUpdateAnchor(Math.max(0, currentAnalysis.durationPlan.totalDurationMs - 1000), true);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const dir = event.key === 'ArrowLeft' ? -1 : 1;
      const step = event.ctrlKey
        ? (event.shiftKey ? 1_000 : 5_000)
        : Math.max(1000 / pixelsPerSecond, 1000 / 60);
      const nextMs = Math.max(
        0,
        Math.min(currentAnalysis.durationPlan.totalDurationMs, playheadMs + dir * step),
      );
      seekAndUpdateAnchor(nextMs, true);
    }
  });

  // Player playback updates
  player.onChange((snapshot) => {
    if (isPreviewDialogOpen || !currentAnalysis) return;
    isPlaying = snapshot.isPlaying;
    if (!isScrubbing) {
      playheadMs = snapshot.positionMs;
      lastWorkletPosMs = snapshot.positionMs;
      lastWorkletPosAt = performance.now();
    }

    if (isPlaying) {
      ensureMeterLoop();
    }

    // Auto-scroll timeline to follow playhead
    if (isPlaying && followCheck.checked) {
      const viewW = rulerWrapEl.clientWidth;
      if (viewW > 0) {
        const playheadX = (playheadMs / 1000) * pixelsPerSecond;
        if (playheadX < scrollLeftPx || playheadX > scrollLeftPx + viewW - 40) {
          scrollLeftPx = Math.max(0, playheadX - viewW * 0.2);
          updateHorizontalScrollMetrics();
        }
      }
    }

    updateTransportUi();
    scheduleRender();
  });

  player.onError((message) => {
    setStatus(`Audio error: ${message}`, true);
  });

  // ResizeObserver keeps canvases crisp on resize
  const ro = new ResizeObserver(() => {
    updateHorizontalScrollMetrics();
    scheduleRender();
  });
  ro.observe(workspaceEl);

  // Initial UI sync
  setVerticalZoom(trackHeightPx);
  updateSpeedUi(1.0);
  updateTransportUi();
}

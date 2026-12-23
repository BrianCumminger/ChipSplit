import type { GmeAudioPlayer } from '../audio/player.ts';
import { getCatalogEngineTrackIndex, getCatalogTrackBytes } from '../gme/formats.ts';
import type { FileCatalog, TrackMetadata } from '../types/index.ts';
import { formatTimeMs } from './format-time.ts';

export interface SubsongDialogOptions {
  readonly dialog: HTMLDialogElement;
  readonly player: GmeAudioPlayer;
}

export class SubsongPickerDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly player: GmeAudioPlayer;

  private readonly titleEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly silentWrapEl: HTMLElement;
  private readonly showSilentCheck: HTMLInputElement;
  private readonly silentLabelEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly previewBtn: HTMLButtonElement;
  private readonly previewStatusEl: HTMLElement;
  private readonly openBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;

  private catalog: FileCatalog | null = null;
  private selectedIndex = 0;
  private previewingIndex: number | null = null;
  private resolveSelection: ((trackIndex: number | null) => void) | null = null;
  private unsubscribePlayer: (() => void) | null = null;

  constructor(options: SubsongDialogOptions) {
    this.dialog = options.dialog;
    this.player = options.player;

    this.titleEl = this.mustQuery('[data-subsong-title]');
    this.subtitleEl = this.mustQuery('[data-subsong-subtitle]');
    this.searchInput = this.mustQuery<HTMLInputElement>('[data-subsong-search]');
    this.silentWrapEl = this.mustQuery('[data-subsong-silent-wrap]');
    this.showSilentCheck = this.mustQuery<HTMLInputElement>('[data-subsong-show-silent]');
    this.silentLabelEl = this.mustQuery('[data-subsong-silent-label]');
    this.listEl = this.mustQuery('[data-subsong-list]');
    this.previewBtn = this.mustQuery<HTMLButtonElement>('[data-subsong-preview]');
    this.previewStatusEl = this.mustQuery('[data-subsong-preview-status]');
    this.openBtn = this.mustQuery<HTMLButtonElement>('[data-subsong-open]');
    this.cancelBtn = this.mustQuery<HTMLButtonElement>('[data-subsong-cancel]');

    this.bindEvents();
  }

  open(catalog: FileCatalog, initialTrackIndex = 0): Promise<number | null> {
    this.catalog = catalog;
    this.previewingIndex = null;
    this.searchInput.value = '';

    const silentCount = catalog.tracks.filter((t) => t.hasAudio === false).length;
    const activeCount = catalog.trackCount - silentCount;
    const allSilent = activeCount === 0;

    this.showSilentCheck.checked = allSilent;
    this.silentWrapEl.hidden = silentCount === 0;
    this.silentLabelEl.textContent = `Show silent (${silentCount})`;

    // Default selection to `initialTrackIndex` if active, otherwise first active track.
    let initial = Math.max(0, Math.min(catalog.trackCount - 1, initialTrackIndex));
    if (!allSilent && catalog.tracks[initial]?.hasAudio === false) {
      const firstActive = catalog.tracks.findIndex((t) => t.hasAudio !== false);
      if (firstActive >= 0) initial = firstActive;
    }
    this.selectedIndex = initial;

    this.titleEl.textContent = catalog.game || catalog.fileName;
    const countLabel = silentCount > 0 && !allSilent
      ? `${activeCount} active / ${catalog.trackCount} subsongs`
      : `${catalog.trackCount} subsongs`;
    const metaParts = [catalog.system, catalog.author, countLabel].filter(Boolean);
    this.subtitleEl.textContent = metaParts.join(' • ');

    this.renderList();
    this.updatePreviewUi();

    this.unsubscribePlayer?.();
    this.unsubscribePlayer = this.player.onChange((snap) => {
      if (!this.dialog.open || this.previewingIndex === null) return;
      if (!snap.isPlaying) {
        this.previewingIndex = null;
        this.updatePreviewUi();
        this.syncRowHighlight();
        return;
      }
      const track = this.catalog?.tracks[this.previewingIndex];
      const name = this.displayTrackName(track, this.previewingIndex);
      this.previewStatusEl.textContent = `Previewing #${this.previewingIndex + 1}: ${name} (${formatTimeMs(snap.positionMs)})`;
    });

    if (!this.dialog.open) {
      this.dialog.showModal();
    }

    // Focus the selected row so arrow keys & Space work right away.
    requestAnimationFrame(() => {
      this.scrollSelectedIntoView();
    });

    return new Promise<number | null>((resolve) => {
      this.resolveSelection = resolve;
    });
  }

  private bindEvents(): void {
    this.searchInput.addEventListener('input', () => {
      this.renderList();
    });

    this.showSilentCheck.addEventListener('change', () => {
      this.renderList();
    });

    this.previewBtn.addEventListener('click', () => {
      void this.togglePreview();
    });

    this.openBtn.addEventListener('click', () => {
      this.finish(this.selectedIndex);
    });

    this.cancelBtn.addEventListener('click', () => {
      this.finish(null);
    });

    this.dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      this.finish(null);
    });

    this.dialog.addEventListener('keydown', (event) => {
      if (!this.catalog) return;
      const inSearch = document.activeElement === this.searchInput;

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const visible = this.getVisibleIndices();
        if (visible.length === 0) return;
        const pos = visible.indexOf(this.selectedIndex);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextPos = pos < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, pos + delta));
        this.selectIndex(visible[nextPos], true);
      } else if (event.key === ' ' && !inSearch) {
        event.preventDefault();
        void this.togglePreview();
      } else if (event.key === 'Enter' && !inSearch) {
        event.preventDefault();
        this.finish(this.selectedIndex);
      }
    });
  }

  private getVisibleIndices(): number[] {
    if (!this.catalog) return [];
    const q = this.searchInput.value.trim().toLowerCase();
    const includeSilent = this.showSilentCheck.checked;
    const indices: number[] = [];
    for (let i = 0; i < this.catalog.tracks.length; i++) {
      const track = this.catalog.tracks[i];
      if (!includeSilent && track.hasAudio === false) {
        continue;
      }
      if (!q) {
        indices.push(i);
        continue;
      }
      const label = `${i + 1} ${this.displayTrackName(track, i)}`.toLowerCase();
      if (label.includes(q)) {
        indices.push(i);
      }
    }
    return indices;
  }

  private renderList(): void {
    this.listEl.innerHTML = '';
    if (!this.catalog) return;

    const visible = this.getVisibleIndices();
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'tempo-empty';
      empty.textContent = 'No matching subsongs.';
      this.listEl.appendChild(empty);
      return;
    }

    const padWidth = this.catalog.trackCount >= 100 ? 3 : 2;
    const frag = document.createDocumentFragment();

    for (const idx of visible) {
      const track = this.catalog.tracks[idx];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'subsong-item';
      btn.dataset.trackIndex = String(idx);
      if (idx === this.selectedIndex) btn.classList.add('is-selected');
      if (idx === this.previewingIndex) btn.classList.add('is-previewing');
      if (track.hasAudio === false) btn.classList.add('is-silent-track');

      const num = document.createElement('span');
      num.className = 'subsong-num';
      num.textContent = `#${String(idx + 1).padStart(padWidth, '0')}`;

      const title = document.createElement('span');
      title.className = 'subsong-title';
      title.textContent = this.displayTrackName(track, idx);

      const dur = document.createElement('span');
      dur.className = 'subsong-dur';
      dur.textContent = track.hasAudio === false ? 'silent' : this.formatTrackDurationHint(track);

      btn.append(num, title, dur);

      btn.addEventListener('click', () => {
        this.selectIndex(idx, false);
      });
      btn.addEventListener('dblclick', () => {
        this.selectedIndex = idx;
        this.finish(idx);
      });

      frag.appendChild(btn);
    }

    this.listEl.appendChild(frag);
  }

  private selectIndex(index: number, scrollIntoView: boolean): void {
    this.selectedIndex = index;
    this.syncRowHighlight();
    if (scrollIntoView) {
      this.scrollSelectedIntoView();
    }

    // If currently previewing, seamlessly switch the live preview to the newly selected track.
    if (this.previewingIndex !== null && this.previewingIndex !== index) {
      void this.startPreview(index);
    } else {
      this.updatePreviewUi();
    }
  }

  private async togglePreview(): Promise<void> {
    if (this.previewingIndex === this.selectedIndex) {
      this.stopPreview();
    } else {
      await this.startPreview(this.selectedIndex);
    }
  }

  private async startPreview(trackIndex: number): Promise<void> {
    if (!this.catalog) return;
    this.previewingIndex = trackIndex;
    this.updatePreviewUi();
    this.syncRowHighlight();

    try {
      await this.player.load({
        backend: this.catalog.backend,
        fileBytes: getCatalogTrackBytes(this.catalog, trackIndex),
        trackIndex: getCatalogEngineTrackIndex(this.catalog, trackIndex),
        durationMs: 0, // unlimited live preview
        fadeStartMs: null,
        fadeDurationMs: 0,
        mutedVoices: new Uint8Array(0),
        speed: 1,
        preGain: 1,
        checkpoints: [],
        autoPlay: true,
      });
    } catch (error) {
      this.previewingIndex = null;
      this.previewStatusEl.textContent =
        error instanceof Error ? `Preview error: ${error.message}` : 'Preview failed';
      this.updatePreviewUi();
      this.syncRowHighlight();
    }
  }

  private stopPreview(): void {
    if (this.previewingIndex !== null) {
      this.previewingIndex = null;
      this.player.stop();
      this.updatePreviewUi();
      this.syncRowHighlight();
    }
  }

  private updatePreviewUi(): void {
    const isPreviewing = this.previewingIndex !== null;
    this.previewBtn.classList.toggle('is-playing', isPreviewing);
    this.previewBtn.textContent = isPreviewing ? '■ Stop Preview' : '▶ Preview Selected';

    if (!isPreviewing && this.catalog) {
      const track = this.catalog.tracks[this.selectedIndex];
      const name = this.displayTrackName(track, this.selectedIndex);
      this.previewStatusEl.textContent = `Selected #${this.selectedIndex + 1}: ${name} — Space to preview, Enter to open`;
    }
  }

  private syncRowHighlight(): void {
    const rows = this.listEl.querySelectorAll<HTMLButtonElement>('.subsong-item');
    for (const row of rows) {
      const idx = Number(row.dataset.trackIndex);
      row.classList.toggle('is-selected', idx === this.selectedIndex);
      row.classList.toggle('is-previewing', idx === this.previewingIndex);
    }
  }

  private scrollSelectedIntoView(): void {
    const active = this.listEl.querySelector<HTMLElement>('.subsong-item.is-selected');
    active?.scrollIntoView({ block: 'nearest' });
  }

  private finish(selectedTrackIndex: number | null): void {
    this.stopPreview();
    this.unsubscribePlayer?.();
    this.unsubscribePlayer = null;
    if (this.dialog.open) {
      this.dialog.close();
    }
    const resolve = this.resolveSelection;
    this.resolveSelection = null;
    resolve?.(selectedTrackIndex);
  }

  private displayTrackName(track: TrackMetadata | undefined, index: number): string {
    if (track?.song) return track.song;
    return `Track ${index + 1}`;
  }

  private formatTrackDurationHint(track: TrackMetadata): string {
    if (track.loopLengthMs > 0) {
      const intro = Math.max(0, track.introLengthMs);
      return `loop ${formatTimeMs(intro + track.loopLengthMs)}`;
    }
    if (track.lengthMs > 0) {
      return formatTimeMs(track.lengthMs);
    }
    return '';
  }

  private mustQuery<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = this.dialog.querySelector<T>(selector);
    if (!el) throw new Error(`Missing subsong dialog element: ${selector}`);
    return el;
  }
}

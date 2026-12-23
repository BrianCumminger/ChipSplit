export interface DisplayFormatBadge {
  readonly label: string;
  readonly tooltip: string;
}

/**
 * Purely cosmetic list of supported-format badges shown in the empty state
 * and drag-and-drop overlay. Editing or grouping entries here does not affect
 * file-picker filters or emulator backend routing in `src/gme/formats.ts`.
 */
export const DISPLAY_FORMATS: readonly DisplayFormatBadge[] = [
  { label: '.nsf / .nsfe', tooltip: 'NES / Famicom' },
  { label: '.spc / .rsn', tooltip: 'Super Nintendo (SNES) & SPC RAR Archives' },
  { label: '.gbs', tooltip: 'Game Boy / Game Boy Color' },
  { label: '.vgm / .vgz', tooltip: 'VGM (multi-format)' },
  { label: '.s98', tooltip: 'PC-88 / PC-98 / X68000 (S98)' },
  { label: '.dro', tooltip: 'DOSBox Raw OPL (AdLib / Sound Blaster)' },
  { label: '.gym', tooltip: 'Sega Genesis / Mega Drive' },
  { label: '.hes', tooltip: 'PC Engine / TurboGrafx-16' },
  { label: '.ay', tooltip: 'ZX Spectrum / Amstrad CPC' },
  { label: '.sap', tooltip: 'Atari XL/XE (POKEY)' },
  { label: '.kss', tooltip: 'MSX / Master System (KSS)' },
];

export interface DropOverlayController {
  destroy(): void;
}

export function buildFormatGridHtml(): string {
  return DISPLAY_FORMATS.map(
    (fmt) => `<span class="format-chip" title="${fmt.tooltip}">${fmt.label}</span>`,
  ).join('');
}

/**
 * Installs a window-wide drag & drop handler with a prominent overlay popup
 * informing the user that files can be dropped here and listing supported formats.
 */
export function attachGlobalDropOverlay(onFileDropped: (file: File) => void): DropOverlayController {
  const overlay = document.createElement('div');
  overlay.className = 'drop-overlay';
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="drop-popup">
      <h2>Drop Chiptune File to Open</h2>
      <p>
        Drag and drop any supported chiptune file onto this window to load and split its channels.
      </p>
      <div class="format-grid">
        ${buildFormatGridHtml()}
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  let dragDepth = 0;

  const isFileDrag = (event: DragEvent): boolean => {
    const types = event.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  };

  const handleDragEnter = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth++;
    overlay.hidden = false;
  };

  const handleDragOver = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    overlay.hidden = false;
  };

  const handleDragLeave = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      overlay.hidden = true;
    }
  };

  const handleDrop = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      onFileDropped(file);
    }
  };

  const handleWindowBlur = () => {
    dragDepth = 0;
    overlay.hidden = true;
  };

  window.addEventListener('dragenter', handleDragEnter);
  window.addEventListener('dragover', handleDragOver);
  window.addEventListener('dragleave', handleDragLeave);
  window.addEventListener('drop', handleDrop);
  window.addEventListener('blur', handleWindowBlur);

  return {
    destroy() {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
      window.removeEventListener('blur', handleWindowBlur);
      overlay.remove();
    },
  };
}

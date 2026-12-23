import type { EngineBackend, FileCatalog } from '../types/index.ts';

export interface SupportedFormat {
  readonly ext: string;
  readonly system: string;
  readonly multiTrack: boolean;
}

export const SUPPORTED_FORMATS: readonly SupportedFormat[] = [
  { ext: '.nsf', system: 'NES / Famicom', multiTrack: true },
  { ext: '.nsfe', system: 'NES Extended (with track names/lengths)', multiTrack: true },
  { ext: '.spc', system: 'Super Nintendo (SNES)', multiTrack: false },
  { ext: '.rsn', system: 'Super Nintendo SPC Archive (RAR)', multiTrack: true },
  { ext: '.gbs', system: 'Game Boy / Game Boy Color', multiTrack: true },
  { ext: '.vgm', system: 'VGM (Genesis, MSX/SCC, Arcade, OPL, 40+ chips)', multiTrack: false },
  { ext: '.vgz', system: 'Compressed VGM (gzip, 40+ chips)', multiTrack: false },
  { ext: '.s98', system: 'PC-88 / PC-98 / X68000 (S98)', multiTrack: false },
  { ext: '.dro', system: 'DOSBox Raw OPL (AdLib / Sound Blaster)', multiTrack: false },
  { ext: '.gym', system: 'Sega Genesis / Mega Drive (GYM)', multiTrack: false },
  { ext: '.hes', system: 'PC Engine / TurboGrafx-16', multiTrack: true },
  { ext: '.ay', system: 'ZX Spectrum / Amstrad CPC', multiTrack: true },
  { ext: '.sap', system: 'Atari XL/XE (POKEY)', multiTrack: true },
  { ext: '.kss', system: 'MSX / Master System (KSS)', multiTrack: true },
];

export const SUPPORTED_EXTENSIONS: readonly string[] = SUPPORTED_FORMATS.map((f) => f.ext);

export const FILE_INPUT_ACCEPT = SUPPORTED_EXTENSIONS.join(',');

export function getFileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return '';
  return fileName.slice(dot).toLowerCase();
}

export function isLikelySupportedFile(fileName: string): boolean {
  const ext = getFileExtension(fileName);
  return SUPPORTED_EXTENSIONS.includes(ext);
}

/**
 * Selects the appropriate emulator backend (`libvgm` for VGM/VGZ, `libgme` for all others).
 */
export function detectEngineBackend(fileName: string, fileBytes?: Uint8Array): EngineBackend {
  const ext = getFileExtension(fileName);
  if (ext === '.vgm' || ext === '.vgz' || ext === '.s98' || ext === '.dro') {
    return 'vgm';
  }
  if (fileBytes && fileBytes.byteLength >= 4) {
    // Uncompressed "Vgm " header
    if (
      fileBytes[0] === 0x56 &&
      fileBytes[1] === 0x67 &&
      fileBytes[2] === 0x6d &&
      fileBytes[3] === 0x20
    ) {
      return 'vgm';
    }
    // "S98" header
    if (
      fileBytes[0] === 0x53 &&
      fileBytes[1] === 0x39 &&
      fileBytes[2] === 0x38
    ) {
      return 'vgm';
    }
    // "DBRAWOPL" header (.dro)
    if (
      fileBytes.byteLength >= 8 &&
      fileBytes[0] === 0x44 &&
      fileBytes[1] === 0x42 &&
      fileBytes[2] === 0x52 &&
      fileBytes[3] === 0x41 &&
      fileBytes[4] === 0x57 &&
      fileBytes[5] === 0x4f &&
      fileBytes[6] === 0x50 &&
      fileBytes[7] === 0x4c
    ) {
      return 'vgm';
    }
    // Gzip header (typically .vgz or gzipped .s98)
    if (fileBytes[0] === 0x1f && fileBytes[1] === 0x8b && ext === '') {
      return 'vgm';
    }
  }
  return 'gme';
}

export function getCatalogTrackBytes(catalog: FileCatalog, trackIndex: number): Uint8Array {
  if (catalog.trackFiles) {
    const entry = catalog.trackFiles[trackIndex];
    if (!entry) {
      throw new Error(`Missing archive track data for index ${trackIndex}`);
    }
    return entry;
  }
  return catalog.fileBytes;
}

export function getCatalogEngineTrackIndex(catalog: FileCatalog, trackIndex: number): number {
  return catalog.trackFiles ? 0 : trackIndex;
}

/** High-contrast per-channel waveform palette designed for the dark studio theme. */
export const CHANNEL_PALETTE: readonly string[] = [
  '#4f8cff', // blue (Sq1)
  '#ff9248', // orange (Sq2)
  '#3fd48a', // green (Tri)
  '#d277ff', // violet (Noise)
  '#ff6b8b', // rose (DMC / Voice 5)
  '#38d0e0', // cyan
  '#f0c94d', // gold
  '#9be05a', // lime
  '#7aa2ff', // periwinkle
  '#ff8566', // coral
  '#56e3b6', // mint
  '#e68cff', // orchid
];

export function channelColorForIndex(index: number): string {
  return CHANNEL_PALETTE[index % CHANNEL_PALETTE.length];
}

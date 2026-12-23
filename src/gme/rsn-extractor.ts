import { createExtractorFromData } from 'node-unrar-js';
import unrarWasmUrl from 'node-unrar-js/esm/js/unrar.wasm?url';
import { getFileExtension } from './formats.ts';

export interface ExtractedSpcEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

let cachedUnrarWasm: Promise<ArrayBuffer> | null = null;

function loadUnrarWasmBinary(): Promise<ArrayBuffer> {
  if (!cachedUnrarWasm) {
    cachedUnrarWasm = (async () => {
      const response = await fetch(unrarWasmUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch unrar.wasm (${response.status} ${response.statusText})`);
      }
      return response.arrayBuffer();
    })();
  }
  return cachedUnrarWasm;
}

/**
 * Detects whether a file is an `.rsn` (RAR archive of SNES `.spc` files)
 * by extension or RAR4/RAR5 magic bytes (`Rar!\x1A\x07`).
 */
export function isRsnFile(fileName: string, fileBytes?: Uint8Array): boolean {
  if (getFileExtension(fileName) === '.rsn') {
    return true;
  }
  if (fileBytes && fileBytes.byteLength >= 6) {
    return (
      fileBytes[0] === 0x52 && // 'R'
      fileBytes[1] === 0x61 && // 'a'
      fileBytes[2] === 0x72 && // 'r'
      fileBytes[3] === 0x21 && // '!'
      fileBytes[4] === 0x1a &&
      fileBytes[5] === 0x07
    );
  }
  return false;
}

function baseNameWithoutExt(entryPath: string): string {
  const normalized = entryPath.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  return base.replace(/\.spc$/i, '');
}

/**
 * Extracts all `.spc` files from an `.rsn` (RAR) archive into memory,
 * sorted in natural numeric filename order.
 */
export async function extractRsnSpcs(
  rsnBytes: Uint8Array,
  wasmBinaryOverride?: ArrayBuffer,
): Promise<ExtractedSpcEntry[]> {
  const wasmBinary = wasmBinaryOverride ?? (await loadUnrarWasmBinary());
  const dataBuf = rsnBytes.buffer.slice(
    rsnBytes.byteOffset,
    rsnBytes.byteOffset + rsnBytes.byteLength,
  ) as ArrayBuffer;

  const extractor = await createExtractorFromData({
    wasmBinary,
    data: dataBuf,
  });

  const extracted = extractor.extract();
  const entries: ExtractedSpcEntry[] = [];

  for (const file of extracted.files) {
    if (file.fileHeader.flags.directory) continue;
    const rawName = file.fileHeader.name;
    if (!rawName.toLowerCase().endsWith('.spc')) continue;
    if (!file.extraction || file.extraction.byteLength === 0) continue;

    // Copy into a fresh standalone Uint8Array so it's safely transferable/reusable.
    const bytes = new Uint8Array(file.extraction.byteLength);
    bytes.set(file.extraction);
    entries.push({
      name: baseNameWithoutExt(rawName),
      bytes,
    });
  }

  if (entries.length === 0) {
    throw new Error('No .spc files were found inside this .rsn archive.');
  }

  entries.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
  );

  return entries;
}

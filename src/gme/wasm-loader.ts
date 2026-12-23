import type { EngineBackend } from '../types/index.ts';
import createChipSplitGme, { type ChipSplitEngineModule } from './generated/chipsplit-gme.js';
import createChipSplitVgm from './generated/chipsplit-vgm.js';

const cachedModules = new Map<EngineBackend, Promise<WebAssembly.Module>>();

const WASM_PATHS: Record<EngineBackend, string> = {
  gme: 'wasm/chipsplit-gme.wasm',
  vgm: 'wasm/chipsplit-vgm.wasm',
};

/**
 * Fetches and compiles the requested WASM engine (`gme` or `vgm`) once on the main thread.
 * The compiled `WebAssembly.Module` can be structured-cloned into Web Workers and
 * AudioWorkletGlobalScope with zero re-fetching or re-compilation.
 */
export function loadCompiledEngineWasm(backend: EngineBackend): Promise<WebAssembly.Module> {
  let promise = cachedModules.get(backend);
  if (!promise) {
    promise = (async () => {
      const relPath = WASM_PATHS[backend];
      const url = new URL(relPath, document.baseURI).href;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch ${relPath} (${response.status} ${response.statusText})`);
      }
      const bytes = await response.arrayBuffer();
      return WebAssembly.compile(bytes);
    })();
    cachedModules.set(backend, promise);
  }
  return promise;
}

export function loadCompiledGmeWasm(): Promise<WebAssembly.Module> {
  return loadCompiledEngineWasm('gme');
}

/**
 * Instantiates a fresh, independent WASM engine (`gme` or `vgm`) from a pre-compiled module.
 * Safe in Window, DedicatedWorkerGlobalScope, and AudioWorkletGlobalScope.
 */
export async function instantiateEngineModule(
  backend: EngineBackend,
  wasmModule: WebAssembly.Module,
): Promise<ChipSplitEngineModule> {
  const factory = backend === 'vgm' ? createChipSplitVgm : createChipSplitGme;
  return factory({
    instantiateWasm(imports, receiveInstance) {
      void WebAssembly.instantiate(wasmModule, imports).then((instance) => {
        receiveInstance(instance, wasmModule);
      });
      return {};
    },
  });
}

export function instantiateGmeModule(
  wasmModule: WebAssembly.Module,
): Promise<ChipSplitEngineModule> {
  return instantiateEngineModule('gme', wasmModule);
}

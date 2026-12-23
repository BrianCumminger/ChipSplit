import type {
  ChipSplitEngineModule,
  CreateChipSplitEngineOptions,
} from './chipsplit-gme.js';

declare function createChipSplitVgm(
  options?: CreateChipSplitEngineOptions,
): Promise<ChipSplitEngineModule>;

export default createChipSplitVgm;

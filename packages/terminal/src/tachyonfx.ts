import { readFileSync } from 'node:fs';
import { TachyonEngine } from './tachyon-engine.ts';

export { MAX_WRITE_UNITS, type WriteSweep } from './tachyon-engine.ts';

let compiled: WebAssembly.Module | undefined;

export class TachyonEffects extends TachyonEngine {
  constructor() {
    super(compiled ??= new WebAssembly.Module(readFileSync(new URL('./tachyonfx.wasm', import.meta.url))));
  }
}

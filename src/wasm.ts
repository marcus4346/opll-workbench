import { AUDIO_RATE, VOICES, type Chip } from './opll.ts';
import { WorkbenchError } from './messages.ts';

interface CoreExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  workbench_new: (clock: number, rate: number, type: number) => number;
  workbench_delete: (handle: number) => void;
  workbench_write: (handle: number, address: number, value: number) => void;
  workbench_mute: (handle: number, mask: number) => void;
  workbench_buffer: () => number;
  workbench_render: (handle: number, frames: number) => void;
  workbench_envelope: (handle: number, slot: number) => number;
}

export class Core {
  private readonly wasm: CoreExports;
  private readonly bufferOffset: number;
  private samples: Float32Array;
  private handle = 0;

  constructor(module: WebAssembly.Module) {
    this.wasm = new WebAssembly.Instance(module).exports as unknown as CoreExports;
    this.wasm._initialize?.();
    this.bufferOffset = this.wasm.workbench_buffer();
    this.samples = new Float32Array(this.wasm.memory.buffer, this.bufferOffset, 512 * (VOICES + 1));
  }

  reset(clock: number, chip: Chip) {
    if (this.handle) this.wasm.workbench_delete(this.handle);
    this.handle = this.wasm.workbench_new(clock, AUDIO_RATE, chip === 'VRC7' ? 1 : 0);
    if (!this.handle) throw new WorkbenchError('wasmInit');
    if (this.samples.buffer !== this.wasm.memory.buffer) {
      this.samples = new Float32Array(this.wasm.memory.buffer, this.bufferOffset, this.samples.length);
    }
  }

  write(address: number, value: number) { this.wasm.workbench_write(this.handle, address, value); }
  mute(mask: number) { this.wasm.workbench_mute(this.handle, mask); }

  render(frames: number) {
    this.wasm.workbench_render(this.handle, frames);
    return this.samples;
  }

  envelope(slot: number) { return this.wasm.workbench_envelope(this.handle, slot); }
}

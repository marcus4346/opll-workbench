import { Engine, type Command } from './engine.ts';
import { Core } from './wasm.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
type WorkletOptions = { processorOptions: { module: WebAssembly.Module } };

class SynthesisProcessor extends AudioWorkletProcessor {
  private readonly engine: Engine;
  private elapsed = 0;

  constructor(options: WorkletOptions) {
    super();
    this.engine = new Engine(new Core(options.processorOptions.module));
    this.port.onmessage = ({ data }: MessageEvent<Command>) => this.engine.command(data);
    this.sendSnapshot();
  }

  private sendSnapshot() {
    const snapshot = this.engine.snapshot();
    this.port.postMessage(snapshot, [
      snapshot.registers.buffer, snapshot.revisions.buffer, snapshot.drums.buffer,
      snapshot.scope.buffer, snapshot.envelopes.buffer,
    ]);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    const output = outputs[0]?.[0];
    if (!output) return true;
    this.engine.render(output);
    this.elapsed += output.length;
    const interval = sampleRate / this.engine.refresh;
    if (this.elapsed >= interval) {
      this.elapsed %= interval;
      this.sendSnapshot();
    }
    return true;
  }
}

registerProcessor('opll-workbench', SynthesisProcessor);

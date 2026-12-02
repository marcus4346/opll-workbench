import { Engine, type Command } from './engine.ts';
import { UI_REFRESH_LIMIT, type DisabledVoices } from './opll.ts';
import { Core } from './wasm.ts';
import type { RegisterState, SessionState } from './register-state.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
type WorkletOptions = {
  processorOptions: {
    module: WebAssembly.Module; session: SessionState; imported: RegisterState | null;
    gain: number; scopeLength: number; disabledVoices: DisabledVoices;
  };
};

class SynthesisProcessor extends AudioWorkletProcessor {
  private readonly engine: Engine;
  private elapsed = 0;

  constructor(options: WorkletOptions) {
    super();
    const { module, session, imported, gain, scopeLength, disabledVoices } = options.processorOptions;
    this.engine = new Engine(new Core(module), session, disabledVoices);
    this.engine.command({ kind: 'gain', gain });
    this.engine.command({ kind: 'scope-window', samples: scopeLength });
    if (imported) this.engine.command({ kind: 'import', state: imported });
    this.port.onmessage = ({ data }: MessageEvent<Command>) => this.engine.command(data);
    this.sendSnapshot();
  }

  private sendSnapshot() {
    const snapshot = this.engine.snapshot();
    this.port.postMessage(snapshot, [
      snapshot.registers.buffer, snapshot.revisions.buffer, snapshot.changedBits.buffer, snapshot.drums.buffer,
      snapshot.scope.buffer, snapshot.envelopes.buffer,
    ]);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    const output = outputs[0]?.[0];
    if (!output) return true;
    this.engine.render(output);
    this.elapsed += output.length;
    const interval = sampleRate / UI_REFRESH_LIMIT;
    if (this.elapsed >= interval) {
      this.elapsed %= interval;
      this.sendSnapshot();
    }
    return true;
  }
}

registerProcessor('opll-workbench', SynthesisProcessor);

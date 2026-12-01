import { previewEnvelope, type EnvelopeRequest } from './envelope.ts';
import { Core } from './wasm.ts';

let core: Core | undefined;

self.onmessage = ({ data }: MessageEvent<EnvelopeRequest>) => {
  if (data.module) core = new Core(data.module);
  if (!core) return;
  const result = previewEnvelope(core, data);
  self.postMessage(result, { transfer: [result.mod.buffer, result.car.buffer] });
};

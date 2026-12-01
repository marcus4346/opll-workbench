import { AUDIO_RATE, noteRegisters, type Chip } from './opll.ts';
import { Core } from './wasm.ts';

export interface EnvelopeRequest {
  id: number;
  module?: WebAssembly.Module;
  patch: number[];
  clock: number;
  chip: Chip;
  fnum: number;
  block: number;
  flags: number;
  gateMs: number;
}
export interface EnvelopeResult { id: number; gateMs: number; mod: Uint8Array; car: Uint8Array }
let core: Core | undefined;

self.onmessage = ({ data }: MessageEvent<EnvelopeRequest>) => {
  if (data.module) core = new Core(data.module);
  if (!core) return;
  core.reset(data.clock, data.chip);
  data.patch.forEach((byte, address) => core!.write(address, byte));
  const pitch = data.fnum ? data : noteRegisters(60, data.clock);
  const key = (data.flags & 32) | (pitch.block << 1) | (pitch.fnum >> 8);
  core.write(0x10, pitch.fnum & 255);
  core.write(0x20, key | 16);
  const length = data.gateMs + 850;
  const mod = new Uint8Array(length);
  const car = new Uint8Array(length);
  for (let ms = 0; ms < length; ms++) {
    if (ms === data.gateMs) core.write(0x20, key);
    const frames = Math.floor((ms + 1) * AUDIO_RATE / 1000) - Math.floor(ms * AUDIO_RATE / 1000);
    core.render(frames);
    mod[ms] = core.envelope(0) & 127;
    car[ms] = core.envelope(1) & 127;
  }
  self.postMessage({ id: data.id, gateMs: data.gateMs, mod, car }, { transfer: [mod.buffer, car.buffer] });
};

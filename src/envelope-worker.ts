import { AUDIO_RATE, type Chip } from './opll.ts';
import { Core } from './wasm.ts';

export interface EnvelopeRequest {
  id: number;
  module?: WebAssembly.Module;
  sound: { kind: 'custom'; patch: number[] } |
    { kind: 'preset'; instrument: number } |
    { kind: 'drum'; channel: number; mask: number };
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
  const { sound } = data;
  const channel = sound.kind === 'drum' ? sound.channel : 0;
  if (sound.kind === 'custom') sound.patch.forEach((byte, address) => core!.write(address, byte));
  if (sound.kind === 'preset') core.write(0x30 + channel, sound.instrument << 4);
  if (sound.kind === 'drum') core.write(0x0e, 32);
  const key = (data.flags & 32) | (data.block << 1) | (data.fnum >> 8);
  core.write(0x10 + channel, data.fnum & 255);
  core.write(0x20 + channel, sound.kind === 'drum' ? key : key | 16);
  if (sound.kind === 'drum') core.write(0x0e, 32 | sound.mask);
  const length = data.gateMs + 850;
  const mod = new Uint8Array(length);
  const car = new Uint8Array(length);
  for (let ms = 0; ms < length; ms++) {
    if (ms === data.gateMs) {
      if (sound.kind === 'drum') core.write(0x0e, 32);
      else core.write(0x20 + channel, key);
    }
    const frames = Math.floor((ms + 1) * AUDIO_RATE / 1000) - Math.floor(ms * AUDIO_RATE / 1000);
    core.render(frames);
    mod[ms] = core.envelope(channel * 2) & 127;
    car[ms] = core.envelope(channel * 2 + 1) & 127;
  }
  self.postMessage({ id: data.id, gateMs: data.gateMs, mod, car }, { transfer: [mod.buffer, car.buffer] });
};

import { AUDIO_RATE, type Chip } from './opll.ts';
import type { Core } from './wasm.ts';

export const ENVELOPE_HOLD_MAX_MS = 60_000;
const RELEASE_LIMIT_MS = 60_000;
export const ENVELOPE_AXIS_MAX_MS = ENVELOPE_HOLD_MAX_MS + RELEASE_LIMIT_MS;
const ENVELOPE_MUTE = 127;

export interface EnvelopeRequest {
  id: number;
  module?: WebAssembly.Module;
  sound: { kind: 'custom'; patch: number[] } |
    { kind: 'preset'; instrument: number } |
    { kind: 'drum'; channel: number; mask: number; slot: number | null };
  clock: number;
  chip: Chip;
  fnum: number;
  block: number;
  flags: number;
  gateMs: number;
}

export interface EnvelopeResult {
  id: number;
  gateMs: number;
  endMs: number;
  limited: boolean;
  mod: Uint8Array;
  car: Uint8Array;
}

export function previewEnvelope(core: Core, data: EnvelopeRequest): EnvelopeResult {
  core.reset(data.clock, data.chip);
  const { sound, gateMs } = data;
  const drum = sound.kind === 'drum' ? sound : undefined;
  const channel = drum?.channel ?? 0;
  const firstSlot = channel * 2;
  if (sound.kind === 'custom') sound.patch.forEach((byte, address) => core.write(address, byte));
  if (sound.kind === 'preset') core.write(0x30, sound.instrument << 4);
  if (drum) core.write(0x0e, 32);
  const key = (data.flags & 32) | (data.block << 1) | (data.fnum >> 8);
  core.write(0x10 + channel, data.fnum & 255);
  core.write(0x20 + channel, drum ? key : key | 16);
  if (drum) core.write(0x0e, 32 | drum.mask);

  const limit = gateMs + RELEASE_LIMIT_MS;
  const mod = new Uint8Array(limit + 1);
  const car = new Uint8Array(limit + 1);
  mod[0] = car[0] = ENVELOPE_MUTE;
  // For an FM pair the carrier determines when the output ends. A percussion
  // voice with a single slot uses that slot's envelope.
  const audible = drum?.slot === 0 ? mod : car;
  let endMs = limit;
  for (let ms = 1; ms <= limit; ms++) {
    if (ms === gateMs + 1) {
      if (drum) core.write(0x0e, 32);
      else core.write(0x20 + channel, key);
    }
    const frames = Math.floor(ms * AUDIO_RATE / 1000) - Math.floor((ms - 1) * AUDIO_RATE / 1000);
    core.render(frames);
    mod[ms] = core.envelope(firstSlot) & ENVELOPE_MUTE;
    car[ms] = core.envelope(firstSlot + 1) & ENVELOPE_MUTE;
    if (ms >= gateMs && audible[ms] === ENVELOPE_MUTE) {
      endMs = ms;
      break;
    }
  }
  return {
    id: data.id, gateMs, endMs, limited: endMs === limit && audible[endMs] < ENVELOPE_MUTE,
    mod: mod.slice(0, endMs + 1), car: car.slice(0, endMs + 1),
  };
}

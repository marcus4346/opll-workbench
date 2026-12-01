import { AUDIO_RATE, CLOCK_MAX, CLOCK_MIN, type Chip } from './opll.ts';
import { WorkbenchError } from './messages.ts';

export interface Song {
  name: string;
  chip: Chip;
  clock: number;
  total: number;
  loop: { event: number; sample: number } | null;
  events: Uint32Array;
  otherChips: boolean;
  dual: boolean;
}

export async function readVgm(file: Blob, name?: string) {
  const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  let buffer: ArrayBuffer;
  try {
    buffer = signature[0] === 0x1f && signature[1] === 0x8b
      ? await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      : await file.arrayBuffer();
  } catch {
    throw new WorkbenchError('vgmReadError');
  }
  return parseVgm(buffer, name);
}

function foreignLength(command: number) {
  if ((command >= 0x30 && command < 0x40) || command === 0x4f || command === 0x50) return 2;
  if ((command >= 0x40 && command <= 0x5f) || (command >= 0xa0 && command <= 0xbf)) return 3;
  if (command >= 0xc0 && command <= 0xdf) return 4;
  if (command >= 0xe0) return 5;
  if (command >= 0x90 && command <= 0x95) return [5, 5, 6, 11, 2, 5][command - 0x90];
  return 0;
}

export function parseVgm(buffer: ArrayBuffer, name = 'VGM') : Song {
  const data = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (data.length < 0x40 || view.getUint32(0) !== 0x56676d20) throw new WorkbenchError('vgmHeaderError');
  const version = view.getUint32(8, true);
  const declaredEnd = view.getUint32(4, true);
  const end = declaredEnd ? declaredEnd + 4 : data.length;
  const clockField = view.getUint32(0x10, true);
  const clock = clockField & 0x3fffffff;
  const chip: Chip = version >= 0x151 && (clockField >>> 31) ? 'VRC7' : 'YM2413';
  const dual = Boolean(clockField & 0x40000000);
  if (clock < CLOCK_MIN || clock > CLOCK_MAX) throw new WorkbenchError('vgmClockError');
  const dataOffset = version >= 0x150 ? view.getUint32(0x34, true) : 0;
  const start = dataOffset ? dataOffset + 0x34 : 0x40;
  if (start < 0x40 || start >= end || end > data.length) throw new WorkbenchError('vgmRangeError');
  const loopOffset = view.getUint32(0x1c, true);
  const loopPosition = loopOffset ? loopOffset + 0x1c : -1;
  const events: number[] = [];
  let loop: Song['loop'] = null;
  let otherChips = false;
  let prevEnd = false;
  let sample = 0;
  let wait60 = 735;
  let wait50 = 882;

  for (let pos = start; pos < end;) {
    if (pos === loopPosition) loop = { event: events.length, sample };
    const command = data[pos];
    const requireBytes = (length: number) => {
      if (pos + length > end) throw new WorkbenchError('vgmShortCommand');
      return length;
    };

    if (command === 0x66) { prevEnd = true; break; }
    if (command === 0x51) {
      requireBytes(3);
      events.push(sample, data[pos + 1], data[pos + 2]);
      pos += 3;
    } else if (command === 0x61) {
      requireBytes(3);
      sample += view.getUint16(pos + 1, true);
      pos += 3;
    } else if (command === 0x62 || command === 0x63) {
      sample += command === 0x62 ? wait60 : wait50;
      pos++;
    } else if (command === 0x64) {
      requireBytes(4);
      const target = data[pos + 1];
      if (target === 0x62) wait60 = view.getUint16(pos + 2, true);
      else if (target === 0x63) wait50 = view.getUint16(pos + 2, true);
      pos += 4;
    } else if (command >= 0x70 && command <= 0x8f) {
      sample += (command & 15) + (command < 0x80 ? 1 : 0);
      otherChips ||= command >= 0x80;
      pos++;
    } else if (command === 0x67) {
      requireBytes(7);
      if (data[pos + 1] !== 0x66) throw new WorkbenchError('vgmBlockError');
      pos += requireBytes(7 + (view.getUint32(pos + 3, true) & 0x7fffffff));
    } else if (command === 0x68) {
      otherChips = true;
      pos += requireBytes(12);
    } else {
      const length = foreignLength(command);
      if (!length) throw new WorkbenchError('vgmCommandError', { command: '0x' + command.toString(16) });
      otherChips ||= command !== 0xa1;
      pos += requireBytes(length);
    }
    if (sample > 0xffffffff) throw new WorkbenchError('vgmTimeError');
  }
  if (!prevEnd) throw new WorkbenchError('vgmEndError');
  if (!events.length) throw new WorkbenchError('vgmNoWrites');
  return { name, chip, clock, total: sample, loop: loop && loop.sample < sample ? loop : null,
    events: Uint32Array.from(events), otherChips, dual };
}

export const durationLabel = (samples: number) => {
  const seconds = Math.max(0, Math.floor(samples / AUDIO_RATE));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
};

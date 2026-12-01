import { DEFAULT_CLOCK, noteRegisters } from './opll.ts';
import { parseVgm } from './vgm.ts';

export function demoSong() {
  const commands: number[] = [];
  const write = (address: number, value: number) => commands.push(0x51, address, value);
  const wait = (samples: number) => commands.push(0x61, samples & 255, samples >> 8);
  const pitch = (channel: number, note: number) => {
    const { fnum, block } = noteRegisters(note, DEFAULT_CLOCK);
    const high = (block << 1) | (fnum >> 8);
    write(0x10 + channel, fnum & 255);
    write(0x20 + channel, 16 | high);
    return high;
  };
  const sequence = [60, 64, 67, 72, 69, 67, 64, 62, 57, 60, 64, 69, 67, 64, 62, 60];
  write(0x30, 0x33);
  write(0x31, 0x44);
  write(0x32, 0xc7);
  const loop = commands.length;
  sequence.forEach((note, index) => {
    if (index === 0) write(0x0e, 0);
    if (index === 4) {
      write(0x16, 0x20); write(0x17, 0x50); write(0x18, 0xc0);
      write(0x26, 0x05); write(0x27, 0x05); write(0x28, 0x01);
      write(0x36, 2); write(0x37, 0x44); write(0x38, 0x44);
      write(0x0e, 32);
    }
    const channel = index % 3;
    const high = pitch(channel, note);
    if (index >= 4) write(0x0e, 32 | (index % 2 ? 1 | 8 : 16));
    wait(12348);
    if (index >= 4) write(0x0e, 32);
    write(0x20 + channel, high);
    wait(5292);
  });
  commands.push(0x66);
  const data = new Uint8Array(0x40 + commands.length);
  const header = new DataView(data.buffer);
  header.setUint32(0, 0x56676d20);
  header.setUint32(4, data.length - 4, true);
  header.setUint32(8, 0x150, true);
  header.setUint32(0x10, DEFAULT_CLOCK, true);
  header.setUint32(0x1c, 0x40 + loop - 0x1c, true);
  header.setUint32(0x34, 12, true);
  data.set(commands, 0x40);
  return parseVgm(data.buffer, 'OPLL Demo');
}

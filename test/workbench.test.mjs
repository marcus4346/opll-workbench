import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, SCOPE_LENGTH } from '../src/engine.ts';
import { Core } from '../src/wasm.ts';
import { DEFAULT_CLOCK, DRUMS, frequency, noteRegisters, readFnum, VOICES } from '../src/opll.ts';
import { parseVgm, readVgm } from '../src/vgm.ts';
import { demoSong } from '../src/demo.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../public/emu2413.wasm', import.meta.url)));
const create = () => new Engine(new Core(module));
const max = data => data.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
const gate = (engine, channel) => (engine.registers[0x20 + channel] & 16) !== 0;
const press = (engine, id, note, down = true) => engine.command({ kind: 'note', id, note, down, preferred: 0 });
const write = (engine, address, value) => engine.command({ kind: 'field', address, mask: 255, shift: 0, value });

function fixture(commands, { clock = DEFAULT_CLOCK, loop = -1 } = {}) {
  const data = new Uint8Array(64 + commands.length);
  const header = new DataView(data.buffer);
  header.setUint32(0, 0x56676d20);
  header.setUint32(4, data.length - 4, true);
  header.setUint32(8, 0x171, true);
  header.setUint32(0x10, clock, true);
  header.setUint32(0x34, 12, true);
  if (loop >= 0) header.setUint32(0x1c, 64 + loop - 0x1c, true);
  data.set(commands, 64);
  return data;
}

test('WASM renders melody audio, a per-voice trace and distinct operator envelopes', () => {
  const engine = create();
  const buffer = new Float32Array(3072);
  engine.render(buffer);
  assert.equal(max(buffer), 0);
  press(engine, 'V', 60);
  engine.render(buffer);
  const snapshot = engine.snapshot();
  assert.ok(max(buffer) > 0.003);
  assert.ok(max(snapshot.scope.slice(0, SCOPE_LENGTH)) > 0.03);
  assert.equal(max(snapshot.scope.slice(SCOPE_LENGTH)), 0);
  assert.notEqual(snapshot.envelopes[0], snapshot.envelopes[1]);
});

test('split F-Number preserves BLOCK, SUS, KEY and reaches both bounds', () => {
  const engine = create();
  write(engine, 0x20, 0x3c);
  engine.command({ kind: 'fnum', channel: 0, value: 511 });
  assert.equal(readFnum(engine.registers, 0), 511);
  assert.equal(engine.registers[0x20], 0x3d);
  engine.command({ kind: 'fnum', channel: 0, amount: 1 });
  assert.equal(readFnum(engine.registers, 0), 511);
  engine.command({ kind: 'fnum', channel: 0, amount: -512 });
  assert.equal(engine.registers[0x20], 0x3c);
  assert.equal(readFnum(engine.registers, 0), 0);
  const a4 = noteRegisters(69, DEFAULT_CLOCK);
  assert.ok(Math.abs(frequency(a4.fnum, a4.block, DEFAULT_CLOCK) - 440) < 1);
});

test('channel stealing ignores the displaced note release and reuses empty channels', () => {
  const engine = create();
  for (let i = 0; i < 9; i++) press(engine, 'key' + i, 60 + i);
  assert.ok(Array.from({ length: 9 }, (_, i) => gate(engine, i)).every(Boolean));
  press(engine, 'key9', 72);
  press(engine, 'key0', 60, false);
  assert.equal(gate(engine, 0), true);
  press(engine, 'key9', 72, false);
  assert.equal(gate(engine, 0), false);
  press(engine, 'key10', 74);
  assert.equal(gate(engine, 0), true);
});

test('all five drums produce individual traces and VRC7 limits voices to six', () => {
  const engine = create();
  engine.command({ kind: 'mode', rhythm: true });
  const buffer = new Float32Array(1024);
  for (const drum of DRUMS) engine.command({ kind: 'drum', voice: drum.voice, down: true });
  engine.render(buffer);
  const snapshot = engine.snapshot();
  for (const drum of DRUMS) {
    assert.ok(max(snapshot.scope.slice(drum.voice * SCOPE_LENGTH, (drum.voice + 1) * SCOPE_LENGTH)) > 0, drum.code);
  }
  assert.deepEqual(Array.from(snapshot.drums), [1, 1, 1, 1, 1]);
  engine.command({ kind: 'configure', chip: 'VRC7', clock: DEFAULT_CLOCK });
  engine.command({ kind: 'mode', rhythm: true });
  for (let i = 0; i < 8; i++) press(engine, 'vrc' + i, 60 + i);
  assert.equal(engine.registers[0x0e], 0);
  assert.ok(gate(engine, 5));
  assert.equal(gate(engine, 6), false);
  engine.render(buffer);
  assert.ok(max(buffer) > 0.002);
});

test('mirrors write the canonical register and playback stop restores manual settings', () => {
  const engine = create();
  write(engine, 0x19, 205);
  write(engine, 0x20, 11);
  assert.equal(engine.registers[0x10], 205);
  assert.equal(engine.registers[0x19], 0);
  engine.command({ kind: 'song', song: demoSong(), loop: false });
  engine.render(new Float32Array(3200));
  engine.command({ kind: 'song-stop' });
  assert.equal(engine.registers[0x10], 205);
  assert.equal(engine.registers[0x20], 11);
  assert.equal(engine.snapshot().transport, 'manual');
});

test('NTSC and PAL align manual writes at 735 and 882 frames', () => {
  const engine = create();
  for (const [rate, frames, byte] of [[60, 735, 22], [50, 882, 88]]) {
    engine.command({ kind: 'refresh', rate });
    engine.command({ kind: 'align', align: true });
    write(engine, 0x10, byte);
    engine.render(new Float32Array(frames - 1));
    assert.notEqual(engine.registers[0x10], byte);
    engine.render(new Float32Array(1));
    assert.equal(engine.registers[0x10], byte);
  }
});

test('VGZ parsing preserves mixed-chip waits, loop offsets and VRC7 header flags', async () => {
  const data = fixture([0x50, 0x80, 0x62, 0x51, 0x10, 0x24, 0x63, 0x8f, 0x51, 0x20, 0x15, 0x61, 0x30, 0, 0x66],
    { clock: (DEFAULT_CLOCK | 0x80000000) >>> 0, loop: 3 });
  const song = await readVgm(new Blob([gzipSync(data)]), 'mixed.vgz');
  assert.equal(song.chip, 'VRC7');
  assert.equal(song.clock, DEFAULT_CLOCK);
  assert.equal(song.otherChips, true);
  assert.deepEqual([...song.events], [735, 0x10, 0x24, 1632, 0x20, 0x15]);
  assert.deepEqual(song.loop, { event: 0, sample: 735 });
  assert.equal(song.total, 1680);
  assert.throws(() => parseVgm(fixture([0x51, 0x20]).buffer), /不完整/);
});

test('VGM applies writes on sample boundaries, pauses without advancing, and loops', () => {
  const engine = create();
  const song = parseVgm(fixture([0x61, 100, 0, 0x51, 0x10, 0xe9, 0x61, 100, 0, 0x66],
    { loop: 3 }).buffer);
  engine.command({ kind: 'align', align: true });
  engine.command({ kind: 'song', song, loop: true });
  engine.render(new Float32Array(100));
  assert.equal(engine.registers[0x10], 0);
  engine.render(new Float32Array(1));
  assert.equal(engine.registers[0x10], 0xe9);
  engine.command({ kind: 'song-toggle' });
  engine.render(new Float32Array(100));
  assert.equal(engine.snapshot().position, 101);
  engine.command({ kind: 'song-toggle' });
  engine.render(new Float32Array(100));
  assert.equal(engine.snapshot().position, 101);
  assert.equal(engine.snapshot().transport, 'playing');
  assert.equal(engine.snapshot().scope.length, SCOPE_LENGTH * VOICES);
});

import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, SCOPE_HISTORY, SCOPE_LENGTH } from '../src/engine.ts';
import { Core } from '../src/wasm.ts';
import { defaultRegisterState, exportRegisters, importRegisters, restoreSession, saveSession } from '../src/register-state.ts';
import { alignScope, scopeReference, scopeSample } from '../src/scope-align.ts';
import { DEFAULT_CLOCK, DRUMS, KEY_NOTES, frequency, keyboardCode, noteRegisters, readFnum, VOICES } from '../src/opll.ts';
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
  assert.ok(max(snapshot.scope.slice(0, SCOPE_HISTORY)) > 0.03);
  assert.equal(max(snapshot.scope.slice(SCOPE_HISTORY)), 0);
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
    assert.ok(max(snapshot.scope.slice(drum.voice * SCOPE_HISTORY, (drum.voice + 1) * SCOPE_HISTORY)) > 0, drum.code);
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

test('manual register writes take effect before the next render', () => {
  const engine = create();
  write(engine, 0x10, 88);
  assert.equal(engine.registers[0x10], 88);
});

test('new chip banks and manually enabled rhythm start with zero volume attenuation', () => {
  const engine = create();
  for (const [chip, end] of [['YM2413', 0x39], ['VRC7', 0x36]]) {
    engine.command({ kind: 'configure', chip });
    assert.ok(engine.registers.slice(0x30, end).every(byte => (byte & 15) === 0));
  }
  engine.command({ kind: 'configure', chip: 'YM2413' });
  engine.command({ kind: 'mode', rhythm: true });
  assert.deepEqual([...engine.registers.slice(0x36, 0x39)], [0, 0, 0]);
  assert.equal(engine.registers[0x0e], 0x20);
});

test('Shift without a physical code maps to C5 and a labeled left Shift maps to F3', () => {
  const forwarded = keyboardCode({ key: 'Shift', code: '', location: 0 });
  const left = keyboardCode({ key: 'Shift', code: 'ShiftLeft', location: 1 });
  assert.equal(KEY_NOTES[forwarded], 72);
  assert.equal(KEY_NOTES[left], 53);
  assert.equal(keyboardCode({ key: 'Shift', code: 'ShiftRight', location: 2 }), forwarded);
  assert.equal(KEY_NOTES.KeyC, 59);
  assert.equal(KEY_NOTES.KeyF, undefined);
  assert.equal(DRUMS.find(drum => drum.code === 'BD').keyboard, 'Space');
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
  assert.equal(engine.snapshot().scope.length, SCOPE_HISTORY * VOICES);
});

test('manual banks survive a reload with separate clocks, silent gates and a rhythm backup', () => {
  const engine = create();
  const storage = new Map();
  const browserStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  engine.command({ kind: 'configure', chip: 'VRC7', clock: 3500000 });
  write(engine, 0x30, 0x97);
  press(engine, 'V', 60);
  const vrc7Pitch = readFnum(engine.registers, 0);
  engine.command({ kind: 'configure', chip: 'YM2413', clock: 4000000 });
  write(engine, 0x36, 0xee);
  engine.command({ kind: 'mode', rhythm: true });
  write(engine, 0x36, 0x07);
  engine.command({ kind: 'drum-gate', voice: 9, value: true });
  press(engine, 'V', 60);
  const manual = engine.snapshot();
  assert.ok(manual.registers[0x0e] & 0x10);
  assert.ok(gate(engine, 0));
  engine.command({ kind: 'song', song: demoSong(), loop: true });
  engine.render(new Float32Array(4096));
  const playing = engine.snapshot();
  assert.deepEqual(playing.session, manual.session);
  saveSession(browserStorage, playing.session);
  const reopened = new Engine(new Core(module), restoreSession(browserStorage));
  assert.equal(reopened.clock, 4000000);
  assert.equal(reopened.registers[0x0e], 0x20);
  assert.equal(reopened.registers[0x36], 0x07);
  assert.equal(gate(reopened, 0), false);
  assert.equal(readFnum(reopened.registers, 0), readFnum(manual.registers, 0));
  reopened.command({ kind: 'mode', rhythm: false });
  assert.equal(reopened.registers[0x36], 0xee);
  reopened.command({ kind: 'configure', chip: 'VRC7' });
  assert.equal(reopened.clock, 3500000);
  assert.equal(reopened.registers[0x30], 0x97);
  assert.equal(readFnum(reopened.registers, 0), vrc7Pitch);
  assert.equal(gate(reopened, 0), false);
});

test('bulk writes obey the active chip and preserve unrelated bits in rhythm mode', () => {
  const engine = create();
  const bulk = (field, source, chip = engine.chip) => engine.command({ kind: 'bulk', chip, field, source });
  write(engine, 0x30, 0x53);
  write(engine, 0x38, 4);
  bulk('INST', 0);
  assert.equal(engine.registers[0x38], 0x54);
  engine.command({ kind: 'configure', chip: 'VRC7' });
  write(engine, 0x30, 0xc6);
  write(engine, 0x35, 4);
  bulk('INST', 0, 'YM2413');
  assert.equal(engine.registers[0x35], 4);
  bulk('INST', 0);
  assert.equal(engine.registers[0x35], 0xc4);
  engine.command({ kind: 'configure', chip: 'YM2413' });
  assert.equal(engine.registers[0x30], 0x53);
  engine.command({ kind: 'mode', rhythm: true });
  write(engine, 0x36, 0xf0);
  write(engine, 0x37, 0xb2);
  const hh = DRUMS.find(drum => drum.code === 'HH');
  bulk('VOL', hh.voice);
  for (let channel = 0; channel < 6; channel++) assert.equal(engine.registers[0x30 + channel], 0x5b);
  assert.deepEqual([...engine.registers.slice(0x36, 0x39)], [0xfb, 0xbb, 0xbb]);
  const rhythmRegisters = engine.registers.slice();
  write(engine, 0x30, 0x8b);
  write(engine, 0x20, 0x23);
  bulk('INST', 0);
  bulk('SUS', 0);
  assert.equal(engine.registers[0x35], 0x8b);
  assert.equal(engine.registers[0x25], 0x20);
  assert.deepEqual(engine.registers.slice(0x26, 0x29), rhythmRegisters.slice(0x26, 0x29));
  assert.deepEqual(engine.registers.slice(0x36, 0x39), rhythmRegisters.slice(0x36, 0x39));
});

test('drum latch survives momentary release and raw edits update the latch', () => {
  const engine = create();
  const hh = DRUMS.find(drum => drum.code === 'HH');
  const bd = DRUMS.find(drum => drum.code === 'BD');
  const mask = 1 << hh.bit;
  const hit = (id, down) => engine.command({ kind: 'drum', voice: hh.voice, id, down });
  engine.command({ kind: 'mode', rhythm: true });
  engine.command({ kind: 'drum-gate', voice: hh.voice, value: true });
  hit('keyboard', true);
  hit('pointer', true);
  hit('keyboard', false);
  engine.command({ kind: 'drum-gate', voice: hh.voice, value: false });
  assert.equal(engine.registers[0x0e], 0x20 | mask);
  hit('pointer', false);
  assert.equal(engine.registers[0x0e], 0x20);
  write(engine, 0x0e, 0x20 | mask);
  hit('keyboard', true);
  engine.command({ kind: 'drum', voice: bd.voice, id: 'bd', down: true });
  engine.command({ kind: 'release' });
  assert.equal(engine.registers[0x0e], 0x20 | mask);
  assert.equal(engine.snapshot().drumLatches, mask);
});

test('register JSON preserves captured bytes and imports into the matching bank', () => {
  const engine = create();
  write(engine, 0x30, 0x6b);
  const capture = defaultRegisterState('VRC7');
  capture.registers[0x10] = 0xaa;
  capture.registers[0x20] = 0x15;
  const file = exportRegisters(capture);
  assert.deepEqual(importRegisters(file), capture);
  assert.throws(() => importRegisters(file.replace('"VRC7"', '"YM2413"')), /地址数量/);
  assert.throws(() => importRegisters(file.replace('"AA"', '"ZZ"')), /十六进制/);
  assert.throws(() => importRegisters('{}'), /寄存器 JSON/);
  engine.command({ kind: 'song', song: demoSong(), loop: true });
  engine.command({ kind: 'import', state: importRegisters(file) });
  assert.equal(engine.snapshot().transport, 'manual');
  assert.equal(engine.chip, 'VRC7');
  assert.deepEqual(engine.registers, capture.registers);
  assert.equal(engine.snapshot().session.banks.YM2413.registers[0x30], 0x6b);
});

test('scope windows align successive phases at the center and fall back for silence', () => {
  const samples = offset => Float32Array.from({ length: SCOPE_HISTORY }, (_, index) => {
    const phase = (index + offset) * (2 * Math.PI / 128);
    return 0.2 + Math.sin(phase) + 0.7 * Math.sin(3 * phase + 0.6);
  });
  const first = samples(7);
  const initial = alignScope(first);
  const reference = scopeReference(first, initial);
  assert.ok(initial.triggered);
  for (const offset of [9, 47, 120, 209]) {
    const next = samples(offset);
    const align = alignScope(next, reference);
    assert.ok(align.triggered);
    assert.ok(Math.abs(scopeSample(next, align.start + (SCOPE_LENGTH - 1) / 2) - align.level) < 1e-6);
    assert.ok(max(scopeReference(next, align).map((sample, index) => sample - reference[index])) < 1e-4);
  }
  assert.deepEqual(alignScope(new Float32Array(SCOPE_HISTORY), reference), {
    start: SCOPE_HISTORY - SCOPE_LENGTH, level: 0, triggered: false,
  });
});

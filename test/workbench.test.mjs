import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, SCOPE_HISTORY, SCOPE_LENGTH } from '../src/engine.ts';
import { Core } from '../src/wasm.ts';
import { defaultRegisterState, exportRegisters, importRegisters, restoreSession, saveSession } from '../src/register-state.ts';
import { DEFAULT_PREFERENCES, loadPreferences, savePreferences, scopeSamples } from '../src/preferences.ts';
import { alignScope, scopeReference, scopeSample } from '../src/scope-align.ts';
import {
  CLOCK_MIN, DEFAULT_A4, DEFAULT_CLOCK, DEFAULT_KEYBOARD_DEGREE, DEFAULT_PATCH, DRUMS, KEYBOARD_OCTAVE, MAX_KEYBOARD_DEGREE,
  frequency, keyboardCode, keyboardMapping, nearestNote, noteRegisters, readBlock, readFnum, VOICES,
} from '../src/opll.ts';
import { parseVgm, readVgm } from '../src/vgm.ts';
import { demoSong } from '../src/demo.ts';
import { readOpllPresets } from '../scripts/read-opll-presets.mjs';
import { previewEnvelope } from '../src/envelope.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../public/emu2413.wasm', import.meta.url)));
const create = () => new Engine(new Core(module));
const max = data => data.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
const gate = (engine, channel) => (engine.registers[0x20 + channel] & 16) !== 0;
const press = (engine, id, note, down = true) => engine.command({ kind: 'note', id, note, down, preferred: 0 });
const write = (engine, address, value) => engine.command({ kind: 'field', address, mask: 255, shift: 0, value });
const disableVoice = (engine, voice, disabled = true) =>
  engine.command({ kind: 'voice-disabled', chip: engine.chip, voice, disabled });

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
  const mapping = keyboardMapping(DEFAULT_KEYBOARD_DEGREE, DEFAULT_CLOCK, DEFAULT_A4);
  const forwarded = keyboardCode({ key: 'Shift', code: '', location: 0 });
  const left = keyboardCode({ key: 'Shift', code: 'ShiftLeft', location: 1 });
  assert.equal(mapping.get(forwarded), 72);
  assert.equal(mapping.get(left), 53);
  assert.equal(keyboardCode({ key: 'Shift', code: 'ShiftRight', location: 2 }), forwarded);
  assert.equal(mapping.get('KeyC'), 59);
  assert.equal(mapping.has('KeyF'), false);
  assert.equal(DRUMS.find(drum => drum.code === 'BD').keyboard, 'Space');
});

test('keyboard transposition maps only existing black keys and stays within the playable range', () => {
  const map = degree => keyboardMapping(degree, DEFAULT_CLOCK, DEFAULT_A4);
  const shifted = map(DEFAULT_KEYBOARD_DEGREE + 1);
  assert.equal(shifted.get('KeyV'), 62);
  assert.equal(shifted.get('KeyF'), 61);
  assert.equal(shifted.get('KeyJ'), 66);
  assert.equal(shifted.get('Quote'), 73);
  assert.equal(shifted.has('KeyD'), false);
  assert.equal(shifted.has('KeyH'), false);
  assert.deepEqual(map(DEFAULT_KEYBOARD_DEGREE + KEYBOARD_OCTAVE + 1),
    new Map(Array.from(shifted, ([code, note]) => [code, note + 12])));
  assert.equal(map(0).get('KeyV'), 12);
  assert.equal(map(0).has('KeyC'), false);
  assert.equal(map(MAX_KEYBOARD_DEGREE).get('KeyV'), 108);
  assert.equal(map(MAX_KEYBOARD_DEGREE).has('Comma'), false);
  assert.equal(keyboardMapping(MAX_KEYBOARD_DEGREE, CLOCK_MIN, DEFAULT_A4).has('KeyV'), false);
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
  assert.throws(() => parseVgm(fixture([0x51, 0x20]).buffer), { key: 'vgmShortCommand' });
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

test('stopping VGM keeps the playback chip and recalls its silent manual bank', () => {
  const engine = create();
  engine.command({ kind: 'configure', chip: 'VRC7', clock: 3500000 });
  write(engine, 0x30, 0x97);
  press(engine, 'V', 60);
  engine.command({ kind: 'configure', chip: 'YM2413' });
  write(engine, 0x30, 0x45);
  const song = parseVgm(fixture([0x51, 0x30, 0x11, 0x51, 0x20, 0x18, 0x62, 0x66],
    { clock: (DEFAULT_CLOCK | 0x80000000) >>> 0 }).buffer);
  engine.command({ kind: 'song', song, loop: false });
  engine.render(new Float32Array(1));
  assert.equal(engine.registers[0x30], 0x11);
  assert.equal(gate(engine, 0), true);
  engine.command({ kind: 'song-toggle' });
  engine.command({ kind: 'song-stop' });
  const stopped = engine.snapshot();
  assert.equal(stopped.transport, 'manual');
  assert.equal(stopped.position, 0);
  assert.equal(stopped.session.activeChip, 'VRC7');
  assert.equal(stopped.chip, 'VRC7');
  assert.equal(stopped.clock, 3500000);
  assert.equal(stopped.registers[0x30], 0x97);
  assert.equal(stopped.session.banks.YM2413.registers[0x30], 0x45);
  assert.equal(gate(engine, 0), false);
});

test('stopping VGM keeps its last YM2413 mode and preserves the manual melody backup', () => {
  const engine = create();
  write(engine, 0x36, 0x87);
  const song = parseVgm(fixture([0x51, 0x0e, 0, 0x62, 0x51, 0x0e, 0x30, 0x51, 0x36, 0x0f, 0x62, 0x66]).buffer);
  engine.command({ kind: 'song', song, loop: false });
  engine.render(new Float32Array(736));
  assert.equal(engine.registers[0x0e], 0x30);
  const playing = engine.snapshot();
  engine.command({ kind: 'song-stop' });
  const stopped = engine.snapshot();
  assert.ok(stopped.settingsRevision > playing.settingsRevision);
  assert.equal(stopped.registers[0x0e], 0x20);
  assert.equal(stopped.registers[0x36], 0);

  const melody = parseVgm(fixture([0x51, 0x0e, 0x20, 0x62, 0x51, 0x0e, 0, 0x62, 0x66]).buffer);
  engine.command({ kind: 'song', song: melody, loop: false });
  engine.render(new Float32Array(1471));
  assert.equal(engine.snapshot().transport, 'ended');
  engine.command({ kind: 'song-stop' });
  assert.equal(engine.registers[0x0e], 0);
  assert.equal(engine.registers[0x36], 0x87);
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
  assert.throws(() => importRegisters(file.replace('"VRC7"', '"YM2413"')), { key: 'registerCountError' });
  assert.throws(() => importRegisters(file.replace('"AA"', '"ZZ"')), { key: 'registerByteError' });
  assert.throws(() => importRegisters('{}'), { key: 'registerFormat' });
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

test('application preferences restore independently and keep valid defaults', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  assert.deepEqual(loadPreferences(storage), DEFAULT_PREFERENCES);
  const custom = { gain: 200, a4: 415.5, scopeMs: 88, patchView: 'custom', language: 'zh-CN', envelopeHoldMs: 543, keyboardDegree: 31,
    disabledVoices: { YM2413: 0x2017, VRC7: 0x10 } };
  savePreferences(storage, custom);
  assert.deepEqual(loadPreferences(storage), custom);
  assert.equal(restoreSession(storage).activeChip, 'YM2413');
  savePreferences(storage, { ...custom, gain: 0, a4: -1, scopeMs: 1000, patchView: '?', envelopeHoldMs: 0, keyboardDegree: MAX_KEYBOARD_DEGREE + 1,
    disabledVoices: { YM2413: -1, VRC7: 64 } });
  assert.deepEqual(loadPreferences(storage), { ...DEFAULT_PREFERENCES, gain: 0, language: 'zh-CN' });
  savePreferences(storage, { gain: 72, language: 'zh-CN' });
  assert.deepEqual(loadPreferences(storage), { ...DEFAULT_PREFERENCES, gain: 72, language: 'zh-CN' });
  savePreferences(storage, { gain: 201 });
  assert.deepEqual(loadPreferences(storage), DEFAULT_PREFERENCES);
});

test('channel disables follow the chip and share only channels 1–6 between YM2413 modes', () => {
  const engine = new Engine(new Core(module), undefined, { YM2413: 1 | (1 << 6) | (1 << 10), VRC7: 2 });
  press(engine, 'a', 60);
  assert.equal(gate(engine, 0), false);
  assert.equal(gate(engine, 1), true);
  write(engine, 0x29, 0x3d);
  assert.equal(engine.registers[0x20], 0x2d);
  engine.command({ kind: 'mode', rhythm: true });
  write(engine, 0x20, 0x19);
  assert.equal(engine.registers[0x20], 0x09);
  write(engine, 0x0e, 0x31);
  assert.equal(engine.registers[0x0e], 0x30);
  engine.command({ kind: 'configure', chip: 'VRC7' });
  press(engine, 'b', 60);
  assert.equal(gate(engine, 0), true);
  write(engine, 0x21, 0x19);
  assert.equal(engine.registers[0x21], 0x09);
  engine.command({ kind: 'configure', chip: 'YM2413' });
  assert.equal(engine.registers[0x0e] & 32, 32);
  write(engine, 0x0e, 0x21);
  assert.equal(engine.registers[0x0e], 0x20);
  engine.command({ kind: 'mode', rhythm: false });
  write(engine, 0x26, 0x1b);
  assert.equal(engine.registers[0x26], 0x0b);
  for (let voice = 0; voice < 9; voice++) disableVoice(engine, voice);
  press(engine, 'ignored', 64);
  assert.ok(Array.from({ length: 9 }, (_, voice) => !gate(engine, voice)).every(Boolean));
});

test('disabling a sounding voice produces the same release as a manual key-off', () => {
  const engine = create();
  const reference = create();
  for (const instance of [engine, reference]) {
    press(instance, 'released', 60);
    instance.command({ kind: 'note', id: 'kept', note: 67, down: true, preferred: 1 });
    instance.render(new Float32Array(4096));
  }
  disableVoice(engine, 0);
  press(reference, 'released', 60, false);
  assert.equal(gate(engine, 0), false);
  assert.equal(gate(engine, 1), true);
  const disabled = new Float32Array(512);
  const released = new Float32Array(512);
  engine.render(disabled);
  reference.render(released);
  assert.deepEqual(disabled, released);
  const snapshot = engine.snapshot();
  assert.equal(snapshot.envelopes[1] >> 8, 3);
  assert.ok(max(snapshot.scope.subarray(0, SCOPE_HISTORY)) > 0);
  disableVoice(engine, 0, false);
  engine.render(disabled);
  reference.render(released);
  assert.deepEqual(disabled, released);
  assert.equal(gate(engine, 0), false);
});

test('a disabled drum rejects individual triggers and can still sound from a shared key', () => {
  const engine = create();
  engine.command({ kind: 'mode', rhythm: true });
  disableVoice(engine, 10);
  engine.command({ kind: 'drum', voice: 10, down: true });
  engine.command({ kind: 'drum-gate', voice: 10, value: true });
  assert.equal(engine.registers[0x0e], 0x20);
  write(engine, 0x0e, 0x21);
  assert.equal(engine.registers[0x0e], 0x20);
  write(engine, 0x27, 0x15);
  assert.equal(engine.registers[0x0e], 0x20);
  assert.equal(engine.registers[0x27], 0x15);
  engine.render(new Float32Array(512));
  const snapshot = engine.snapshot();
  assert.ok(max(snapshot.scope.subarray(10 * SCOPE_HISTORY, 11 * SCOPE_HISTORY)) > 0);
  assert.ok(max(snapshot.scope.subarray(11 * SCOPE_HISTORY, 12 * SCOPE_HISTORY)) > 0);
});

test('a shared drum key stays high for one enabled owner and is masked if both owners are disabled', () => {
  const engine = create();
  engine.command({ kind: 'mode', rhythm: true });
  write(engine, 0x27, 0x15);
  engine.render(new Float32Array(512));
  const before = engine.snapshot();
  disableVoice(engine, 10);
  const after = engine.snapshot();
  assert.equal(after.registers[0x27], 0x15);
  assert.equal(after.registers[0x0e], 0x20);
  assert.deepEqual(after.envelopes, before.envelopes);
  assert.deepEqual(after.drums, before.drums);
  disableVoice(engine, 11);
  assert.equal(engine.registers[0x27], 0x05);
  write(engine, 0x27, 0x37);
  assert.equal(engine.registers[0x27], 0x27);
  disableVoice(engine, 10, false);
  write(engine, 0x27, 0x35);
  assert.equal(engine.registers[0x27], 0x25);
  write(engine, 0x27, 0x25);
  write(engine, 0x27, 0x35);
  assert.equal(engine.registers[0x27], 0x35);
  assert.equal(engine.registers[0x0e], 0x20);
});

test('VGM preserves both shared drum gates and independent trigger writes', () => {
  for (const [address, disabled, individual] of [[0x27, 10, 0x08], [0x28, 13, 0x04]]) {
    const engine = create();
    disableVoice(engine, disabled);
    const song = parseVgm(fixture([
      0x51, 0x0e, 0x20, 0x51, address, 0x15, 0x61, 0x00, 0x02,
      0x51, 0x0e, 0x20 | individual, 0x51, address, 0x17, 0x61, 0x00, 0x02,
      0x51, address, 0x07, 0x61, 0x00, 0x02,
      0x51, 0x0e, 0x20, 0x61, 0x00, 0x02,
      0x51, address, 0x17, 0x62, 0x66,
    ]).buffer);
    engine.command({ kind: 'song', song, loop: false });
    const block = new Float32Array(512);
    engine.render(block);
    assert.equal(engine.registers[address], 0x15);
    assert.equal(engine.registers[0x0e], 0x20);
    engine.render(block);
    assert.equal(engine.registers[address], 0x17);
    assert.equal(engine.registers[0x0e], 0x20 | individual);
    engine.render(block);
    assert.equal(engine.registers[address], 0x07);
    assert.equal(engine.registers[0x0e], 0x20 | individual);
    engine.render(block);
    assert.equal(engine.registers[0x0e], 0x20);
    engine.render(new Float32Array(1));
    assert.equal(engine.registers[address], 0x17);
    assert.equal(engine.registers[0x0e], 0x20);
  }
});

test('VGM masks shared drum keys when both owners are disabled, preserving the other bits', () => {
  const engine = create();
  for (const voice of [10, 11, 12, 13]) disableVoice(engine, voice);
  const song = parseVgm(fixture([0x51, 0x0e, 0x20, 0x51, 0x27, 0x35, 0x51, 0x28, 0x17, 0x62, 0x66]).buffer);
  engine.command({ kind: 'song', song, loop: false });
  const block = new Float32Array(512);
  engine.render(block);
  assert.equal(engine.registers[0x27], 0x25);
  assert.equal(engine.registers[0x28], 0x07);
  assert.equal(engine.registers[0x0e], 0x20);
  assert.ok(block.every(sample => sample === 0));
});

test('VGM pitch writes cannot revive a disabled note before the next recorded key edge', () => {
  const engine = create();
  disableVoice(engine, 0);
  const song = parseVgm(fixture([
    0x51, 0x30, 0x10, 0x51, 0x10, 0x20, 0x51, 0x20, 0x15, 0x61, 0x00, 0x02,
    0x51, 0x20, 0x17, 0x61, 0x00, 0x02,
    0x51, 0x20, 0x07, 0x61, 0x00, 0x02,
    0x51, 0x20, 0x17, 0x61, 0x00, 0x10, 0x66,
  ]).buffer);
  engine.command({ kind: 'song', song, loop: false });
  const block = new Float32Array(512);
  engine.render(block);
  assert.equal(engine.registers[0x20], 0x05);
  assert.equal(max(block), 0);
  disableVoice(engine, 0, false);
  engine.render(block);
  assert.equal(engine.registers[0x20], 0x07);
  assert.equal(max(block), 0);
  engine.render(block);
  assert.equal(gate(engine, 0), false);
  const audible = new Float32Array(2048);
  engine.render(audible);
  assert.equal(gate(engine, 0), true);
  assert.ok(max(audible) > 0);
});

test('register snapshots retain transient VGM flips even when the byte returns to its old value', () => {
  const engine = create();
  const song = parseVgm(fixture([
    0x51, 0x10, 0x02, 0x70, 0x51, 0x19, 0x00, 0x70,
    0x51, 0x10, 0x00, 0x62, 0x66,
  ]).buffer);
  engine.command({ kind: 'song', song, loop: false });
  engine.render(new Float32Array(8));
  const changed = engine.snapshot();
  assert.equal(changed.registers[0x10], 0);
  assert.equal(changed.changedBits[0x10], 2);
  assert.equal(changed.changedBits[0x19], 0);
  assert.equal(engine.snapshot().changedBits[0x10], 0);
});

test('alternate A4 tunes new notes and labels original VGM pitches without retuning the song', () => {
  const engine = create();
  engine.command({ kind: 'note', id: 'A4', note: 69, down: true, preferred: 0, a4: 415 });
  const pitch = () => frequency(readFnum(engine.registers, 0), readBlock(engine.registers, 0), engine.clock);
  assert.ok(Math.abs(pitch() - 415) < 1);
  assert.equal(nearestNote(pitch(), 415), 69);
  const { fnum, block } = noteRegisters(69, DEFAULT_CLOCK);
  const song = parseVgm(fixture([0x51, 0x10, fnum & 255, 0x51, 0x20, 16 | (block << 1) | (fnum >> 8), 0x62, 0x66]).buffer);
  engine.command({ kind: 'song', song, loop: false });
  engine.render(new Float32Array(1));
  assert.ok(Math.abs(pitch() - 440) < 1);
  assert.equal(nearestNote(pitch(), 415), 70);
});

test('resizing the scope preserves rendering and global mute only affects the mix', () => {
  const engine = create();
  assert.equal(scopeSamples(11.6), 512);
  press(engine, 'V', 60);
  const audio = new Float32Array(16384);
  engine.render(audio);
  assert.ok(max(audio) > 0);
  for (const ms of [2, 100]) {
    const length = scopeSamples(ms);
    engine.command({ kind: 'scope-window', samples: length });
    assert.equal(engine.snapshot().scopeFrames, 0);
    engine.command({ kind: 'gain', gain: 0 });
    engine.render(audio);
    const snapshot = engine.snapshot();
    assert.equal(max(audio), 0);
    assert.equal(snapshot.scopeLength, length);
    assert.equal(snapshot.scope.length, VOICES * length * 2);
    assert.ok(max(snapshot.scope.slice(0, length * 2)) > 0);
  }
  const length = scopeSamples(100);
  const waveform = Float32Array.from({ length: length * 2 }, (_, i) => Math.sin((i + 53) * 2 * Math.PI / 2697));
  const alignment = alignScope(waveform, undefined, length);
  assert.ok(alignment.triggered);
  assert.ok(Math.abs(scopeSample(waveform, alignment.start + (length - 1) / 2) - alignment.level) < 1e-6);
});

test('master volume doubles the mix at 200 percent and clips only above full scale', () => {
  const render = (gain, count) => {
    const engine = create();
    engine.command({ kind: 'gain', gain });
    for (let channel = 0; channel < count; channel++) press(engine, 'C4-' + channel, 60);
    const output = new Float32Array(4096);
    engine.render(output);
    return { output, scope: engine.snapshot().scope };
  };
  for (const count of [1, 9]) {
    const unity = render(1, count);
    const doubled = render(2, count);
    assert.deepEqual(doubled.output, unity.output.map(sample => Math.max(-1, Math.min(1, sample * 2))));
    assert.deepEqual(doubled.scope, unity.scope);
    assert.equal(doubled.output.includes(1), count === 9);
    assert.equal(doubled.output.includes(-1), count === 9);
  }
});

test('the preset tables used by the inspector match the bundled WASM', () => {
  const banks = readOpllPresets();
  const render = (chip, instrument, patch = []) => {
    const core = new Core(module);
    core.reset(DEFAULT_CLOCK, chip);
    patch.forEach((byte, address) => core.write(address, byte));
    core.write(0x30, instrument << 4);
    core.write(0x10, 0x80);
    core.write(0x20, 0x17);
    return Array.from({ length: 4 }, () => core.render(512).slice());
  };
  for (const [chip, instrument] of [['YM2413', 14], ['VRC7', 3]]) {
    const rom = render(chip, instrument);
    assert.ok(rom.some(frame => max(frame) > 0));
    const bytes = banks[chip].slice(instrument * 8, (instrument + 1) * 8);
    assert.deepEqual(render(chip, 0, bytes), rom);
  }
});

test('auto envelope length includes slow release and reaches key-off for short drums', () => {
  const core = new Core(module);
  const base = { id: 1, clock: DEFAULT_CLOCK, chip: 'YM2413', flags: 0, gateMs: 500 };
  const patch = [...DEFAULT_PATCH];
  patch[7] = 2;
  const slow = previewEnvelope(core, {
    ...base, ...noteRegisters(60, DEFAULT_CLOCK), sound: { kind: 'custom', patch },
  });
  assert.ok(slow.endMs > slow.gateMs + 850);
  assert.equal(slow.car[slow.endMs], 127);
  assert.equal(slow.limited, false);
  const hat = previewEnvelope(core, {
    ...base, fnum: 0x150, block: 2, sound: { kind: 'drum', channel: 7, mask: 1, slot: 0 },
  });
  assert.equal(hat.endMs, 500);
  assert.ok(hat.mod.slice(0, 300).some(sample => sample < 127));
  assert.ok(hat.mod.slice(300).every(sample => sample === 127));
});

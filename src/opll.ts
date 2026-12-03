export type Chip = 'YM2413' | 'VRC7';
export type DisabledVoices = Readonly<Record<Chip, number>>;
export const AUDIO_RATE = 44100;
export const DEFAULT_A4 = 440;
export const UI_REFRESH_LIMIT = 60;
export const DEFAULT_CLOCK = 3579545;
export const CLOCK_MIN = 100000;
export const CLOCK_MAX = 10000000;
export const MELODY = 9;
export const VOICES = 14;
export const VOICE_MASKS: DisabledVoices = { YM2413: (1 << VOICES) - 1, VRC7: (1 << 6) - 1 };
export const DEFAULT_PATCH = [0x21, 0x21, 0x1c, 0x07, 0xc2, 0x91, 0x25, 0x07];
export const DRUMS = [
  { code: 'BD', bit: 4, voice: 9, channel: 6, address: 0x36, shift: 0, keyboard: 'Space', label: '', slot: null },
  { code: 'HH', bit: 0, voice: 10, channel: 7, address: 0x37, shift: 4, keyboard: 'ArrowRight', label: '→', slot: 0 },
  { code: 'SD', bit: 3, voice: 11, channel: 7, address: 0x37, shift: 0, keyboard: 'ArrowLeft', label: '←', slot: 1 },
  { code: 'TOM', bit: 2, voice: 12, channel: 8, address: 0x38, shift: 4, keyboard: 'ArrowDown', label: '↓', slot: 0 },
  { code: 'CYM', bit: 1, voice: 13, channel: 8, address: 0x38, shift: 0, keyboard: 'ArrowUp', label: '↑', slot: 1 },
] as const;

export function readDrumKey(registers: Uint8Array, drum: (typeof DRUMS)[number]) {
  return Boolean((registers[0x0e] & (1 << drum.bit)) || (registers[0x20 + drum.channel] & 16));
}

const DRUM_VOICE_MASKS = [0, 0, 0, 0, 0];
const RHYTHM_VOICE_MASKS = [0, 0, 0];
for (const { bit, channel, voice } of DRUMS) {
  DRUM_VOICE_MASKS[bit] = 1 << voice;
  RHYTHM_VOICE_MASKS[channel - 6] |= 1 << voice;
}

export function registerGateVoices(address: number, bit: number, rhythm: boolean) {
  if (address === 0x0e) return DRUM_VOICE_MASKS[bit] ?? 0;
  const channel = address - 0x20;
  if (bit !== 4 || channel < 0 || channel >= MELODY) return 0;
  return rhythm && channel >= 6 ? RHYTHM_VOICE_MASKS[channel - 6] : 1 << channel;
}
export const PALETTE = [
  '#7ae4ba', '#6ebcfc', '#ecbc6f', '#c69cf4', '#f18fa1', '#8cd2d9', '#acda79',
  '#ed9a68', '#a4a9fc', '#edab71', '#7bd4dc', '#ef8d96', '#d5afef', '#e9d478',
];
const WHITE_KEYS = ['ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', 'ShiftRight'];
const BLACK_KEYS = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
const NATURAL_PITCHES = [0, 2, 4, 5, 7, 9, 11];
export const KEYBOARD_OCTAVE = NATURAL_PITCHES.length;
export const DEFAULT_KEYBOARD_DEGREE = 4 * KEYBOARD_OCTAVE;
export const MAX_KEYBOARD_DEGREE = 8 * KEYBOARD_OCTAVE;
export const LOWEST_PIANO_NOTE = 12;

export function keyboardAnchorNote(degree: number) {
  const octave = Math.floor(degree / KEYBOARD_OCTAVE);
  return LOWEST_PIANO_NOTE + octave * 12 + NATURAL_PITCHES[degree - octave * KEYBOARD_OCTAVE];
}

export function keyboardMapping(degree: number, clock: number, a4: number) {
  const mapping = new Map<string, number>();
  const lowestDegree = degree - WHITE_KEYS.indexOf('KeyV');
  const limit = frequency(511, 7, clock);
  const playable = (note: number) => note >= LOWEST_PIANO_NOTE && noteFrequency(note, a4) <= limit;
  WHITE_KEYS.forEach((code, index) => {
    const position = lowestDegree + index;
    const note = keyboardAnchorNote(position);
    if (playable(note)) mapping.set(code, note);
    const black = BLACK_KEYS[index];
    if (black && keyboardAnchorNote(position + 1) - note === 2 && playable(note + 1)) {
      mapping.set(black, note + 1);
    }
  });
  return mapping;
}

export function keyboardCode({ key, code, location }: Pick<KeyboardEvent, 'key' | 'code' | 'location'>) {
  if (key !== 'Shift' || code === 'ShiftLeft' || code === 'ShiftRight') return code;
  if (location === 1) return 'ShiftLeft';
  // The embedded browser can forward right Shift without a code or location.
  if (location === 2 || !code || code === 'Unidentified') return 'ShiftRight';
  return code;
}

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export function frequency(fnum: number, block: number, clock: number) {
  return fnum * 2 ** block * clock / (72 * 2 ** 19);
}
export function noteFrequency(note: number, a4 = DEFAULT_A4) {
  return a4 * 2 ** ((note - 69) / 12);
}
export function nearestNote(hz: number, a4 = DEFAULT_A4) {
  return hz > 0 ? Math.round(69 + 12 * Math.log2(hz / a4)) : null;
}
export function noteName(note: number) {
  return NOTE_NAMES[((note % 12) + 12) % 12] + (Math.floor(note / 12) - 1);
}
export function noteRegisters(note: number, clock: number, a4 = DEFAULT_A4) {
  const hz = noteFrequency(note, a4);
  let block = 0;
  let fnum = Math.round(hz / frequency(1, block, clock));
  while (fnum > 511 && block < 7) {
    block++;
    fnum = Math.round(hz / frequency(1, block, clock));
  }
  return { fnum: Math.max(1, Math.min(511, fnum)), block };
}
export function canonicalAddress(address: number) {
  return (address >= 0x19 && address <= 0x3f && (address & 0xf) >= 9) ? address - 9 : address;
}
export function registerAllowed(address: number, chip: Chip) {
  const row = address >> 4;
  const column = address & 15;
  if (row === 0) return column < 8 || column === 15 || (column === 14 && chip === 'YM2413');
  return row <= 3 && column < (chip === 'YM2413' ? 9 : 6);
}
export function readFnum(registers: Uint8Array, channel: number) {
  return registers[0x10 + channel] | ((registers[0x20 + channel] & 1) << 8);
}
export function readBlock(registers: Uint8Array, channel: number) {
  return (registers[0x20 + channel] >> 1) & 7;
}
export function hex(value: number) {
  return value.toString(16).toUpperCase().padStart(2, '0');
}

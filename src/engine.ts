import {
  AUDIO_RATE, DEFAULT_CLOCK, DEFAULT_PATCH, DRUMS, VOICES, canonicalAddress,
  noteRegisters, registerAllowed, type Chip,
} from './opll.ts';
import { Core } from './wasm.ts';
import type { Song } from './vgm.ts';

export const SCOPE_LENGTH = 512;

export type Command =
  | { kind: 'configure'; chip: Chip; clock: number }
  | { kind: 'reset' }
  | { kind: 'field'; address: number; mask: number; shift: number; value: number }
  | { kind: 'delta'; address: number; mask: number; shift: number; amount: number }
  | { kind: 'toggle'; address: number; mask: number }
  | { kind: 'fnum'; channel: number; value?: number; amount?: number }
  | { kind: 'mode'; rhythm: boolean }
  | { kind: 'note'; id: string; note: number; down: boolean; preferred: number }
  | { kind: 'drum'; voice: number; down: boolean }
  | { kind: 'release' }
  | { kind: 'gate'; channel: number; value: boolean }
  | { kind: 'song'; song: Song; loop: boolean }
  | { kind: 'song-loop'; loop: boolean }
  | { kind: 'song-toggle' }
  | { kind: 'song-stop' }
  | { kind: 'refresh'; rate: number }
  | { kind: 'align'; align: boolean }
  | { kind: 'gain'; gain: number };

export type Transport = 'manual' | 'playing' | 'paused' | 'ended';

export interface Snapshot {
  chip: Chip;
  clock: number;
  registers: Uint8Array;
  revisions: Uint32Array;
  drums: Uint32Array;
  envelopes: Uint16Array;
  scope: Float32Array;
  scopeCursor: number;
  position: number;
  transport: Transport;
}

type VoiceOwner = { id: string; stamp: number };
type ManualState = { chip: Chip; clock: number; registers: Uint8Array };

export class Engine {
  private readonly core: Core;
  readonly registers = new Uint8Array(64);
  private readonly revisions = new Uint32Array(64);
  private readonly drums = new Uint32Array(5);
  private readonly scope = new Float32Array(VOICES * SCOPE_LENGTH);
  private readonly owners: (VoiceOwner | undefined)[] = Array(9).fill(undefined);
  private readonly envelopes = new Uint16Array(18);
  private scopeCursor = 0;
  private stamp = 0;
  private song: Song | null = null;
  private manualState: ManualState | null = null;
  private melodyRegisters: number[] | null = null;
  private event = 0;
  private position = 0;
  private loop = false;
  private gain = 0.64;
  private align = false;
  private untilFrame = AUDIO_RATE / 60;
  private pending: Command[] = [];
  chip: Chip = 'YM2413';
  clock = DEFAULT_CLOCK;
  refresh = 60;
  transport: Transport = 'manual';

  constructor(core: Core) {
    this.core = core;
    this.powerOn(this.chip, this.clock);
    this.initializePatch();
  }

  private powerOn(chip: Chip, clock: number) {
    this.chip = chip;
    this.clock = clock;
    this.core.reset(clock, chip);
    this.registers.fill(0);
    this.owners.fill(undefined);
    this.scope.fill(0);
    this.scopeCursor = 0;
  }

  private initializePatch() {
    DEFAULT_PATCH.forEach((byte, address) => this.write(address, byte));
    for (let ch = 0; ch < this.channelCount(); ch++) this.write(0x30 + ch, 4);
  }

  private write(address: number, data: number) {
    const effective = canonicalAddress(address);
    if (!registerAllowed(effective, this.chip)) return;
    const before = this.registers[effective];
    const byte = data & 255;
    if (effective === 0x0e && (byte & 32)) {
      DRUMS.forEach((drum, index) => {
        if (byte & (1 << drum.bit) && (!(before & 32) || !(before & (1 << drum.bit)))) this.drums[index]++;
      });
    }
    this.registers[effective] = byte;
    this.revisions[effective]++;
    this.core.write(effective, byte);
  }

  private channelCount() {
    return this.chip === 'VRC7' || this.registers[0x0e] & 32 ? 6 : 9;
  }

  private setFnum(channel: number, value: number) {
    const n = Math.max(0, Math.min(511, value));
    this.write(0x10 + channel, n & 255);
    this.write(0x20 + channel, (this.registers[0x20 + channel] & 254) | (n >> 8));
  }

  private gate(channel: number, value: boolean) {
    this.write(0x20 + channel, (this.registers[0x20 + channel] & 0xef) | (value ? 16 : 0));
  }

  private note(id: string, note: number, down: boolean, preferred: number) {
    const active = this.owners.findIndex(owner => owner?.id === id);
    if (!down) {
      if (active >= 0) {
        this.gate(active, false);
        this.owners[active] = undefined;
      }
      return;
    }
    if (active >= 0) return;

    const count = this.channelCount();
    const preferredChannel = Math.min(preferred, count - 1);
    const usable = Array.from({ length: count }, (_, index) => index);
    const available = usable.filter(index => (this.registers[0x20 + index] & 16) === 0);
    const silent = available.filter(index => (this.core.envelope(index * 2 + 1) & 127) >= 123);
    const free = silent.length ? silent : available;
    const channel = free.includes(preferredChannel) ? preferredChannel : (free[0] ??
      usable.reduce((oldest, candidate) =>
        (this.owners[candidate]?.stamp ?? 0) < (this.owners[oldest]?.stamp ?? 0) ? candidate : oldest));
    if (this.registers[0x20 + channel] & 16) this.gate(channel, false);
    const pitch = noteRegisters(note, this.clock);
    this.write(0x10 + channel, pitch.fnum & 255);
    this.write(0x20 + channel, (this.registers[0x20 + channel] & 0xe0) | 16 | (pitch.block << 1) | (pitch.fnum >> 8));
    this.owners[channel] = { id, stamp: ++this.stamp };
  }

  private drum(voice: number, down: boolean) {
    const drum = DRUMS.find(item => item.voice === voice);
    if (!drum || !(this.registers[0x0e] & 32)) return;
    const mask = 1 << drum.bit;
    if (down && this.registers[0x0e] & mask) this.write(0x0e, this.registers[0x0e] & ~mask);
    this.write(0x0e, (this.registers[0x0e] & ~mask) | (down ? mask : 0));
  }

  private mode(rhythm: boolean) {
    if (this.chip !== 'YM2413' || Boolean(this.registers[0x0e] & 32) === rhythm) return;
    const addresses = [0x16, 0x17, 0x18, 0x26, 0x27, 0x28, 0x36, 0x37, 0x38];
    if (rhythm) {
      this.melodyRegisters = addresses.map(address => this.registers[address]);
      for (let channel = 6; channel < 9; channel++) {
        this.gate(channel, false);
        this.owners[channel] = undefined;
      }
      this.write(0x0e, 0x20);
      const defaults = [0x20, 0x50, 0xc0, 0x05, 0x05, 0x01, 0x04, 0x54, 0x45];
      addresses.forEach((address, index) => this.write(address, defaults[index]));
    } else {
      this.write(0x0e, 0);
      this.melodyRegisters?.forEach((value, index) => this.write(addresses[index], index >= 3 && index <= 5 ? value & 0xef : value));
      this.melodyRegisters = null;
    }
  }

  private restore(state: ManualState) {
    this.powerOn(state.chip, state.clock);
    this.write(0x0e, state.registers[0x0e] & 32);
    for (let address = 0; address < 64; address++) {
      if (address === 0x0e || canonicalAddress(address) !== address) continue;
      const byte = address >= 0x20 && address <= 0x28 ? state.registers[address] & 0xef : state.registers[address];
      this.write(address, byte);
    }
  }

  command(command: Command) {
    if (command.kind === 'refresh') {
      this.refresh = command.rate;
      this.untilFrame = AUDIO_RATE / this.refresh;
      return;
    }
    if (command.kind === 'align') {
      this.align = command.align;
      this.untilFrame = AUDIO_RATE / this.refresh;
      if (!this.align) this.flush();
      return;
    }
    if (command.kind === 'release') {
      this.pending = this.pending.filter(write => write.kind !== 'note' && write.kind !== 'drum');
    }
    if (command.kind === 'reset') this.pending.length = 0;
    if (command.kind === 'song' || command.kind === 'configure') this.flush();
    if (this.align && this.transport === 'manual' &&
        ['field', 'delta', 'toggle', 'fnum', 'mode', 'note', 'drum', 'gate'].includes(command.kind)) {
      this.pending.push(command);
      return;
    }
    this.apply(command);
  }

  private flush() {
    for (const command of this.pending) this.apply(command);
    this.pending.length = 0;
  }

  private apply(command: Command) {
    switch (command.kind) {
      case 'gain': this.gain = command.gain; return;
      case 'song': {
        this.manualState ??= { chip: this.chip, clock: this.clock, registers: this.registers.slice() };
        this.song = command.song;
        this.loop = command.loop;
        this.position = 0;
        this.event = 0;
        this.powerOn(this.song.chip, this.song.clock);
        this.transport = 'playing';
        return;
      }
      case 'song-loop': this.loop = command.loop; return;
      case 'song-toggle':
        if (this.transport === 'playing') this.transport = 'paused';
        else if (this.transport === 'paused') this.transport = 'playing';
        return;
      case 'song-stop':
        if (this.manualState) this.restore(this.manualState);
        this.manualState = null;
        this.song = null;
        this.position = 0;
        this.transport = 'manual';
        return;
    }
    if (this.transport !== 'manual') return;

    switch (command.kind) {
      case 'configure': {
        const sameChip = this.chip === command.chip;
        const state = this.registers.slice();
        this.restore({ chip: command.chip, clock: command.clock, registers: state });
        if (!sameChip) this.melodyRegisters = null;
        return;
      }
      case 'reset':
        this.powerOn(this.chip, this.clock);
        this.melodyRegisters = null;
        this.initializePatch();
        return;
      case 'field':
      case 'delta': {
        const address = canonicalAddress(command.address);
        const old = this.registers[address];
        const value = command.kind === 'field' ? command.value : ((old & command.mask) >> command.shift) + command.amount;
        const limited = Math.max(0, Math.min(command.mask >> command.shift, value));
        this.write(address, (old & ~command.mask) | ((limited << command.shift) & command.mask));
        return;
      }
      case 'toggle': {
        const address = canonicalAddress(command.address);
        this.write(address, this.registers[address] ^ command.mask);
        return;
      }
      case 'fnum': {
        const channel = command.channel;
        const current = this.registers[0x10 + channel] | ((this.registers[0x20 + channel] & 1) << 8);
        this.setFnum(channel, command.value ?? (current + (command.amount ?? 0)));
        return;
      }
      case 'mode': this.mode(command.rhythm); return;
      case 'note': this.note(command.id, command.note, command.down, command.preferred); return;
      case 'drum': this.drum(command.voice, command.down); return;
      case 'gate':
        this.owners[command.channel] = undefined;
        this.gate(command.channel, command.value);
        return;
      case 'release':
        this.owners.forEach((owner, channel) => { if (owner) this.gate(channel, false); });
        this.owners.fill(undefined);
        if (this.registers[0x0e] & 31) this.write(0x0e, this.registers[0x0e] & 0xe0);
        return;
    }
  }

  render(output: Float32Array) {
    if (this.transport === 'paused') {
      output.fill(0);
      return;
    }
    let offset = 0;
    while (offset < output.length) {
      let count = Math.min(output.length - offset, 512);
      const frameLocked = this.transport === 'manual' && this.align;
      if (frameLocked) count = Math.min(count, this.untilFrame);
      if (this.transport === 'playing' && this.song) {
        const song = this.song;
        while (this.event < song.events.length && song.events[this.event] <= this.position) {
          this.write(song.events[this.event + 1], song.events[this.event + 2]);
          this.event += 3;
        }
        if (this.position >= song.total) {
          if (this.loop && song.loop) {
            this.position = song.loop.sample;
            this.event = song.loop.event;
            continue;
          }
          this.transport = 'ended';
          for (let channel = 0; channel < this.channelCount(); channel++) this.gate(channel, false);
          if (this.registers[0x0e] & 31) this.write(0x0e, this.registers[0x0e] & 0xe0);
        } else {
          const next = this.event < song.events.length ? song.events[this.event] : song.total;
          count = Math.min(count, next - this.position);
          this.position += count;
        }
      }
      const block = this.core.render(count);
      for (let index = 0; index < count; index++) {
        const base = index * (VOICES + 1);
        output[offset + index] = block[base] * this.gain;
        for (let voice = 0; voice < VOICES; voice++) {
          this.scope[voice * SCOPE_LENGTH + this.scopeCursor] = block[base + voice + 1];
        }
        this.scopeCursor = (this.scopeCursor + 1) % SCOPE_LENGTH;
      }
      offset += count;
      if (frameLocked) {
        this.untilFrame -= count;
        if (this.untilFrame === 0) {
          this.flush();
          this.untilFrame = AUDIO_RATE / this.refresh;
        }
      }
    }
  }

  snapshot(): Snapshot {
    for (let slot = 0; slot < this.envelopes.length; slot++) this.envelopes[slot] = this.core.envelope(slot);
    return {
      chip: this.chip, clock: this.clock, registers: this.registers.slice(),
      revisions: this.revisions.slice(), drums: this.drums.slice(), envelopes: this.envelopes.slice(),
      scope: this.scope.slice(), scopeCursor: this.scopeCursor, position: this.position, transport: this.transport,
    };
  }
}

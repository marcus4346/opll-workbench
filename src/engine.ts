import {
  AUDIO_RATE, DEFAULT_CLOCK, DRUMS, VOICES, canonicalAddress,
  noteRegisters, registerAllowed, type Chip,
} from './opll.ts';
import {
  defaultRegisterState, defaultSession, RHYTHM_CHANNEL_REGISTERS, silence,
  type RegisterState, type SessionState,
} from './register-state.ts';
import { Core } from './wasm.ts';
import type { Song } from './vgm.ts';

export const SCOPE_LENGTH = 512;
export const SCOPE_HISTORY = SCOPE_LENGTH * 2;
export type BulkField = 'INST' | 'VOL' | 'SUS';

export type Command =
  | { kind: 'configure'; chip: Chip; clock?: number }
  | { kind: 'import'; state: RegisterState }
  | { kind: 'reset' }
  | { kind: 'bulk'; chip: Chip; field: BulkField; source: number }
  | { kind: 'field'; address: number; mask: number; shift: number; value: number }
  | { kind: 'delta'; address: number; mask: number; shift: number; amount: number }
  | { kind: 'toggle'; address: number; mask: number }
  | { kind: 'fnum'; channel: number; value?: number; amount?: number }
  | { kind: 'mode'; rhythm: boolean }
  | { kind: 'note'; id: string; note: number; down: boolean; preferred: number }
  | { kind: 'drum'; voice: number; down: boolean; id?: string }
  | { kind: 'drum-gate'; voice: number; value: boolean }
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
  scopeFrames: number;
  scopeEpoch: number;
  position: number;
  transport: Transport;
  drumLatches: number;
  settingsRevision: number;
  session: SessionState;
}

type VoiceOwner = { id: string; stamp: number };

export class Engine {
  private readonly core: Core;
  readonly registers = new Uint8Array(64);
  private readonly revisions = new Uint32Array(64);
  private readonly drums = new Uint32Array(5);
  private readonly scope = new Float32Array(VOICES * SCOPE_HISTORY);
  private readonly drumHolds = new Map<string, number>();
  private readonly owners: (VoiceOwner | undefined)[] = Array(9).fill(undefined);
  private readonly envelopes = new Uint16Array(18);
  private readonly session: SessionState;
  private scopeCursor = 0;
  private scopeFrames = 0;
  private scopeEpoch = 0;
  private drumLatches = 0;
  private settingsRevision = 0;
  private stamp = 0;
  private song: Song | null = null;
  private melodyRegisters: Uint8Array | null = null;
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

  constructor(core: Core, session = defaultSession()) {
    this.core = core;
    this.session = { activeChip: session.activeChip, banks: { ...session.banks } };
    this.restore(silence(session.banks[session.activeChip]));
  }

  private powerOn(chip: Chip, clock: number) {
    this.chip = chip;
    this.clock = clock;
    this.core.reset(clock, chip);
    this.registers.fill(0);
    this.owners.fill(undefined);
    this.drumHolds.clear();
    this.drumLatches = 0;
    this.melodyRegisters = null;
    this.scope.fill(0);
    this.scopeCursor = 0;
    this.scopeFrames = 0;
    this.scopeEpoch++;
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
    return this.chip === 'VRC7' || this.rhythmMode() ? 6 : 9;
  }

  private rhythmMode() {
    return this.chip === 'YM2413' && Boolean(this.registers[0x0e] & 32);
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

  private drum(voice: number, down: boolean, id: string) {
    const drum = DRUMS.find(item => item.voice === voice);
    if (!drum || !this.rhythmMode()) return;
    const mask = 1 << drum.bit;
    if (down) {
      if (this.drumHolds.has(id)) return;
      this.drumHolds.set(id, mask);
      if (this.registers[0x0e] & mask) this.write(0x0e, this.registers[0x0e] & ~mask);
    } else {
      if (this.drumHolds.get(id) !== mask) return;
      this.drumHolds.delete(id);
    }
    this.refreshDrumGates();
  }

  private refreshDrumGates() {
    if (!this.rhythmMode()) return;
    let gates = this.drumLatches;
    for (const mask of this.drumHolds.values()) gates |= mask;
    const next = (this.registers[0x0e] & 0xe0) | gates;
    if (next !== this.registers[0x0e]) this.write(0x0e, next);
  }

  private drumGate(voice: number, value: boolean) {
    const drum = DRUMS.find(item => item.voice === voice);
    if (!drum || !this.rhythmMode()) return;
    const mask = 1 << drum.bit;
    this.drumLatches = (this.drumLatches & ~mask) | (value ? mask : 0);
    this.refreshDrumGates();
  }

  private editRegister(address: number, byte: number, mask: number) {
    if (address === 0x0e) {
      if ((byte ^ this.registers[address]) & 32) {
        this.drumHolds.clear();
        this.melodyRegisters = null;
      }
      const editedGates = mask & 31;
      this.drumLatches = (this.drumLatches & ~editedGates) | (byte & editedGates);
    }
    this.write(address, byte);
  }

  private bulk(field: BulkField, source: number) {
    const count = this.channelCount();
    const drums = field === 'VOL' && this.rhythmMode();
    const drum = drums ? DRUMS.find(item => item.voice === source) : undefined;
    if (!drum && (source < 0 || source >= count)) return;
    const address = field === 'SUS' ? 0x20 : 0x30;
    const mask = field === 'INST' ? 0xf0 : field === 'VOL' ? 0x0f : 0x20;
    const value = drum ? (this.registers[drum.address] >> drum.shift) & 15 : this.registers[address + source] & mask;
    for (let channel = 0; channel < count; channel++) {
      this.write(address + channel, (this.registers[address + channel] & ~mask) | value);
    }
    if (drums) {
      for (const drum of DRUMS) {
        this.write(drum.address, (this.registers[drum.address] & ~(15 << drum.shift)) | (value << drum.shift));
      }
    }
  }

  private mode(rhythm: boolean) {
    if (this.chip !== 'YM2413' || this.rhythmMode() === rhythm) return;
    this.drumHolds.clear();
    this.drumLatches = 0;
    if (rhythm) {
      this.melodyRegisters = Uint8Array.from(RHYTHM_CHANNEL_REGISTERS, address => this.registers[address]);
      for (let channel = 6; channel < 9; channel++) {
        this.gate(channel, false);
        this.owners[channel] = undefined;
      }
      this.write(0x0e, 0x20);
      const defaults = [0x20, 0x50, 0xc0, 0x05, 0x05, 0x01, 0x04, 0x54, 0x45];
      RHYTHM_CHANNEL_REGISTERS.forEach((address, index) => this.write(address, defaults[index]));
    } else {
      this.write(0x0e, 0);
      this.melodyRegisters?.forEach((value, index) => this.write(RHYTHM_CHANNEL_REGISTERS[index], index >= 3 && index <= 5 ? value & 0xef : value));
      this.melodyRegisters = null;
    }
  }

  private remember() {
    this.session.activeChip = this.chip;
    this.session.banks[this.chip] = {
      chip: this.chip, clock: this.clock, registers: this.registers.slice(), melodyRegisters: this.melodyRegisters,
    };
  }

  private restore(state: RegisterState) {
    this.powerOn(state.chip, state.clock);
    this.melodyRegisters = state.melodyRegisters;
    this.write(0x0e, state.registers[0x0e] & 0xe0);
    for (let address = 0; address < 64; address++) {
      if (address !== 0x0e && canonicalAddress(address) === address) this.write(address, state.registers[address]);
    }
    this.drumLatches = state.registers[0x0e] & 31;
    this.write(0x0e, state.registers[0x0e]);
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
    if (command.kind === 'song' || command.kind === 'configure' || command.kind === 'import') this.flush();
    if (this.align && this.transport === 'manual' &&
        ['field', 'delta', 'toggle', 'fnum', 'mode', 'note', 'drum', 'drum-gate', 'gate', 'bulk'].includes(command.kind)) {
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
        if (this.transport === 'manual') this.remember();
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
        if (this.transport === 'manual') return;
        this.restore(silence(this.session.banks[this.session.activeChip]));
        this.song = null;
        this.position = 0;
        this.transport = 'manual';
        return;
      case 'import':
        if (this.transport === 'manual') this.remember();
        this.restore(command.state);
        this.song = null;
        this.position = 0;
        this.transport = 'manual';
        this.settingsRevision++;
        return;
    }
    if (this.transport !== 'manual') return;

    switch (command.kind) {
      case 'configure': {
        this.remember();
        const state = this.session.banks[command.chip];
        this.restore(silence({ ...state, clock: command.clock ?? state.clock }));
        this.settingsRevision++;
        return;
      }
      case 'reset':
        this.restore({ ...defaultRegisterState(this.chip), clock: this.clock });
        this.settingsRevision++;
        return;
      case 'bulk':
        if (command.chip === this.chip) {
          this.bulk(command.field, command.source);
          this.settingsRevision++;
        }
        return;
      case 'field':
      case 'delta': {
        const address = canonicalAddress(command.address);
        const old = this.registers[address];
        const value = command.kind === 'field' ? command.value : ((old & command.mask) >> command.shift) + command.amount;
        const limited = Math.max(0, Math.min(command.mask >> command.shift, value));
        this.editRegister(address, (old & ~command.mask) | ((limited << command.shift) & command.mask), command.mask);
        this.settingsRevision++;
        return;
      }
      case 'toggle': {
        const address = canonicalAddress(command.address);
        this.editRegister(address, this.registers[address] ^ command.mask, command.mask);
        this.settingsRevision++;
        return;
      }
      case 'fnum': {
        const channel = command.channel;
        const current = this.registers[0x10 + channel] | ((this.registers[0x20 + channel] & 1) << 8);
        this.setFnum(channel, command.value ?? (current + (command.amount ?? 0)));
        this.settingsRevision++;
        return;
      }
      case 'mode':
        this.mode(command.rhythm);
        this.settingsRevision++;
        return;
      case 'note': this.note(command.id, command.note, command.down, command.preferred); return;
      case 'drum': this.drum(command.voice, command.down, command.id ?? String(command.voice)); return;
      case 'drum-gate': this.drumGate(command.voice, command.value); return;
      case 'gate':
        this.owners[command.channel] = undefined;
        this.gate(command.channel, command.value);
        return;
      case 'release':
        this.owners.forEach((owner, channel) => { if (owner) this.gate(channel, false); });
        this.owners.fill(undefined);
        this.drumHolds.clear();
        this.refreshDrumGates();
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
          this.scope[voice * SCOPE_HISTORY + this.scopeCursor] = block[base + voice + 1];
        }
        this.scopeCursor = (this.scopeCursor + 1) % SCOPE_HISTORY;
      }
      this.scopeFrames = Math.min(SCOPE_HISTORY, this.scopeFrames + count);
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
    if (this.transport === 'manual') this.remember();
    for (let slot = 0; slot < this.envelopes.length; slot++) this.envelopes[slot] = this.core.envelope(slot);
    return {
      chip: this.chip, clock: this.clock, registers: this.registers.slice(),
      revisions: this.revisions.slice(), drums: this.drums.slice(), envelopes: this.envelopes.slice(),
      scope: this.scope.slice(), scopeCursor: this.scopeCursor, scopeFrames: this.scopeFrames, scopeEpoch: this.scopeEpoch,
      position: this.position, transport: this.transport, drumLatches: this.drumLatches,
      settingsRevision: this.settingsRevision,
      session: { activeChip: this.session.activeChip, banks: { ...this.session.banks } },
    };
  }
}

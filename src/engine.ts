import {
  DEFAULT_CLOCK, DRUMS, VOICES, VOICE_MASKS, canonicalAddress,
  noteRegisters, readDrumKey, registerAllowed, registerGateVoices, type Chip, type DisabledVoices,
} from './opll.ts';
import {
  defaultRegisterState, defaultSession, RHYTHM_CHANNEL_REGISTERS, silence,
  type RegisterState, type SessionState,
} from './register-state.ts';
import { Core } from './wasm.ts';
import type { Song } from './vgm.ts';
import { DEFAULT_SCOPE_SAMPLES } from './preferences.ts';

export const SCOPE_LENGTH = DEFAULT_SCOPE_SAMPLES;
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
  | { kind: 'note'; id: string; note: number; down: boolean; preferred: number; a4?: number }
  | { kind: 'drum'; voice: number; down: boolean; id?: string }
  | { kind: 'drum-gate'; voice: number; value: boolean }
  | { kind: 'release' }
  | { kind: 'gate'; channel: number; value: boolean }
  | { kind: 'voice-disabled'; chip: Chip; voice: number; disabled: boolean }
  | { kind: 'song'; song: Song; loop: boolean }
  | { kind: 'song-loop'; loop: boolean }
  | { kind: 'song-toggle' }
  | { kind: 'song-stop' }
  | { kind: 'gain'; gain: number }
  | { kind: 'scope-window'; samples: number };

export type Transport = 'manual' | 'playing' | 'paused' | 'ended';

export interface Snapshot {
  chip: Chip;
  clock: number;
  registers: Uint8Array;
  revisions: Uint32Array;
  changedBits: Uint8Array;
  drums: Uint32Array;
  envelopes: Uint16Array;
  scope: Float32Array;
  scopeLength: number;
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

function keyedVoices(registers: Uint8Array, chip: Chip) {
  const rhythm = chip === 'YM2413' && Boolean(registers[0x0e] & 32);
  const count = rhythm || chip === 'VRC7' ? 6 : 9;
  let keyed = 0;
  for (let channel = 0; channel < count; channel++) {
    if (registers[0x20 + channel] & 16) keyed |= 1 << channel;
  }
  if (rhythm) {
    for (const drum of DRUMS) {
      if (readDrumKey(registers, drum)) keyed |= 1 << drum.voice;
    }
  }
  return keyed;
}

function drumTriggerBits(voices: number) {
  let bits = 0;
  for (const drum of DRUMS) {
    if (voices & (1 << drum.voice)) bits |= 1 << drum.bit;
  }
  return bits;
}

export class Engine {
  private readonly core: Core;
  readonly registers = new Uint8Array(64);
  private readonly revisions = new Uint32Array(64);
  private readonly changedBits = new Uint8Array(64);
  private readonly requestedRegisters = new Uint8Array(64);
  private readonly drums = new Uint32Array(5);
  private scope = new Float32Array(VOICES * SCOPE_HISTORY);
  private scopeLength = SCOPE_LENGTH;
  private readonly drumHolds = new Map<string, number>();
  private readonly owners: (VoiceOwner | undefined)[] = Array(9).fill(undefined);
  private readonly envelopes = new Uint16Array(18);
  private readonly session: SessionState;
  private readonly disabledVoices: Record<Chip, number>;
  private heldOffVoices = 0;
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
  private gain = 1;
  chip: Chip = 'YM2413';
  clock = DEFAULT_CLOCK;
  transport: Transport = 'manual';

  constructor(core: Core, session = defaultSession(), disabledVoices: DisabledVoices = { YM2413: 0, VRC7: 0 }) {
    this.core = core;
    this.session = { activeChip: session.activeChip, banks: { ...session.banks } };
    this.disabledVoices = { ...disabledVoices };
    this.restore(silence(session.banks[session.activeChip]));
  }

  private powerOn(chip: Chip, clock: number) {
    this.chip = chip;
    this.clock = clock;
    this.core.reset(clock, chip);
    this.heldOffVoices = 0;
    this.registers.fill(0);
    this.changedBits.fill(0);
    this.requestedRegisters.fill(0);
    this.owners.fill(undefined);
    this.drumHolds.clear();
    this.drumLatches = 0;
    this.melodyRegisters = null;
    this.scope.fill(0);
    this.scopeCursor = 0;
    this.scopeFrames = 0;
    this.scopeEpoch++;
  }

  private get blockedVoices() {
    return this.disabledVoices[this.chip] | this.heldOffVoices;
  }

  private write(address: number, data: number) {
    const effective = canonicalAddress(address);
    if (!registerAllowed(effective, this.chip)) return;
    const byte = data & 255;
    this.requestedRegisters[effective] = byte;
    const channelKey = effective >= 0x20 && effective <= 0x28;
    if (this.heldOffVoices && (channelKey || effective === 0x0e)) {
      this.heldOffVoices &= keyedVoices(this.requestedRegisters, this.chip);
    }
    if (effective === 0x0e || (channelKey && effective >= 0x26 && this.rhythmMode())) {
      this.forwardRhythmRegisters(effective);
    } else {
      const blocked = channelKey && (this.blockedVoices & (1 << (effective - 0x20)));
      this.writeRegister(effective, blocked ? byte & ~16 : byte);
    }
  }

  private forwardRhythmRegisters(writtenAddress?: number) {
    const source = this.requestedRegisters;
    const rhythm = Boolean(source[0x0e] & 32);
    const wasRhythm = this.rhythmMode();
    const beforeKeys = wasRhythm ? keyedVoices(this.registers, this.chip) : 0;
    const blocked = this.blockedVoices;
    let drumControl = source[0x0e] & ~drumTriggerBits(blocked);
    let transferredGates = 0;
    const sharedRegisters = [0x26, 0x27, 0x28];
    const forwarded = sharedRegisters.map(address => {
      const owners = registerGateVoices(address, 4, rhythm);
      const byte = source[address];
      if (!(byte & 16) || !(blocked & owners)) return byte;
      if (rhythm) {
        const gates = drumTriggerBits(owners & ~blocked);
        drumControl |= gates;
        if (this.registers[address] & 16) transferredGates |= gates;
      }
      return byte & ~16;
    });

    if (rhythm !== wasRhythm) {
      // A shared KEY changes owners when the mode changes. Clear blocked keys before switching.
      sharedRegisters.forEach((address, index) => {
        const byte = this.registers[address];
        if ((byte & 16) && !(forwarded[index] & 16)) this.writeRegister(address, byte & ~16);
      });
      this.writeRegister(0x0e, drumControl);
    } else if (transferredGates & ~this.registers[0x0e]) {
      // Give the allowed drum its own trigger before dropping the shared key.
      this.writeRegister(0x0e, this.registers[0x0e] | transferredGates);
    }

    sharedRegisters.forEach((address, index) => {
      if (address === writtenAddress || this.registers[address] !== forwarded[index]) {
        this.writeRegister(address, forwarded[index]);
      }
    });
    if (rhythm === wasRhythm && (writtenAddress === 0x0e || this.registers[0x0e] !== drumControl)) {
      this.writeRegister(0x0e, drumControl);
    }

    if (rhythm) {
      const triggered = keyedVoices(this.registers, this.chip) & ~beforeKeys;
      DRUMS.forEach((drum, index) => { if (triggered & (1 << drum.voice)) this.drums[index]++; });
    }
  }

  private writeRegister(effective: number, byte: number) {
    const before = this.registers[effective];
    this.registers[effective] = byte;
    this.revisions[effective]++;
    this.changedBits[effective] |= before ^ byte;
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
    this.write(0x20 + channel, (this.requestedRegisters[0x20 + channel] & 254) | (n >> 8));
  }

  private gate(channel: number, value: boolean) {
    this.write(0x20 + channel, (this.requestedRegisters[0x20 + channel] & 0xef) | (value ? 16 : 0));
  }

  private setVoiceDisabled(chip: Chip, voice: number, disabled: boolean) {
    if (!Number.isInteger(voice) || voice < 0 || voice >= VOICES) return;
    const mask = 1 << voice;
    if (!(VOICE_MASKS[chip] & mask) || Boolean(this.disabledVoices[chip] & mask) === disabled) return;
    this.disabledVoices[chip] ^= mask;
    if (chip !== this.chip) return;
    const manual = this.transport === 'manual';
    const source = this.requestedRegisters;
    const melodic = voice < 9;
    if (manual && (!melodic || voice < this.channelCount())) {
      // Ignore manual trigger requests made while a voice is disabled.
      if (melodic) source[0x20 + voice] &= ~16;
      else source[0x0e] &= ~(1 << DRUMS[voice - 9].bit);
    }
    if (!disabled) {
      // A held source must go low before it can start the voice again.
      this.heldOffVoices |= keyedVoices(source, this.chip) & mask;
      return;
    }
    this.heldOffVoices &= ~mask;
    if (voice < 9) {
      this.owners[voice] = undefined;
      const address = 0x20 + voice;
      if (voice < this.channelCount() && (this.registers[address] & 16)) {
        this.writeRegister(address, this.registers[address] & ~16);
      }
      return;
    }
    const drum = DRUMS[voice - 9];
    const trigger = 1 << drum.bit;
    this.drumLatches &= ~trigger;
    for (const [id, held] of this.drumHolds) {
      if (held === trigger) this.drumHolds.delete(id);
    }
    this.forwardRhythmRegisters();
  }

  private note(id: string, note: number, down: boolean, preferred: number, a4?: number) {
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
    const usable = Array.from({ length: count }, (_, index) => index)
      .filter(index => !(this.disabledVoices[this.chip] & (1 << index)));
    if (!usable.length) return;
    const available = usable.filter(index => (this.registers[0x20 + index] & 16) === 0);
    const silent = available.filter(index => (this.core.envelope(index * 2 + 1) & 127) >= 123);
    const free = silent.length ? silent : available;
    const channel = free.includes(preferredChannel) ? preferredChannel : (free[0] ??
      usable.reduce((oldest, candidate) =>
        (this.owners[candidate]?.stamp ?? 0) < (this.owners[oldest]?.stamp ?? 0) ? candidate : oldest));
    if (this.registers[0x20 + channel] & 16) this.gate(channel, false);
    const pitch = noteRegisters(note, this.clock, a4);
    this.write(0x10 + channel, pitch.fnum & 255);
    this.write(0x20 + channel, (this.registers[0x20 + channel] & 0xe0) | 16 | (pitch.block << 1) | (pitch.fnum >> 8));
    this.owners[channel] = { id, stamp: ++this.stamp };
  }

  private drum(voice: number, down: boolean, id: string) {
    const drum = DRUMS.find(item => item.voice === voice);
    if (!drum || !this.rhythmMode() || (this.disabledVoices[this.chip] & (1 << voice))) return;
    const mask = 1 << drum.bit;
    if (down) {
      if (this.drumHolds.has(id)) return;
      this.drumHolds.set(id, mask);
      if (this.requestedRegisters[0x0e] & mask) this.write(0x0e, this.requestedRegisters[0x0e] & ~mask);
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
    const next = (this.requestedRegisters[0x0e] & 0xe0) | gates;
    if (next !== this.requestedRegisters[0x0e]) this.write(0x0e, next);
  }

  private drumGate(voice: number, value: boolean) {
    const drum = DRUMS.find(item => item.voice === voice);
    if (!drum || !this.rhythmMode() || (this.disabledVoices[this.chip] & (1 << voice))) return;
    const mask = 1 << drum.bit;
    this.drumLatches = (this.drumLatches & ~mask) | (value ? mask : 0);
    this.refreshDrumGates();
  }

  private editRegister(address: number, byte: number, mask: number) {
    if (address === 0x0e && ((byte ^ this.registers[address]) & 32)) {
      this.drumHolds.clear();
      this.melodyRegisters = null;
    }
    this.write(address, byte);
    if (address === 0x0e) {
      const editedGates = mask & 31;
      this.drumLatches = (this.drumLatches & ~editedGates) | (byte & editedGates & ~drumTriggerBits(this.blockedVoices));
    }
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
      const defaults = [0x20, 0x50, 0xc0, 0x05, 0x05, 0x01, 0x00, 0x00, 0x00];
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
    this.write(0x0e, state.registers[0x0e]);
    this.drumLatches = this.requestedRegisters[0x0e] & 31 & ~drumTriggerBits(this.blockedVoices);
  }

  command(command: Command) {
    switch (command.kind) {
      case 'gain': this.gain = command.gain; return;
      case 'voice-disabled': this.setVoiceDisabled(command.chip, command.voice, command.disabled); return;
      case 'scope-window':
        if (command.samples === this.scopeLength) return;
        this.scopeLength = command.samples;
        this.scope = new Float32Array(VOICES * command.samples * 2);
        this.scopeCursor = 0;
        this.scopeFrames = 0;
        this.scopeEpoch++;
        return;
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
        const old = this.requestedRegisters[address];
        const value = command.kind === 'field' ? command.value : ((old & command.mask) >> command.shift) + command.amount;
        const limited = Math.max(0, Math.min(command.mask >> command.shift, value));
        this.editRegister(address, (old & ~command.mask) | ((limited << command.shift) & command.mask), command.mask);
        this.settingsRevision++;
        return;
      }
      case 'toggle': {
        const address = canonicalAddress(command.address);
        this.editRegister(address, this.requestedRegisters[address] ^ command.mask, command.mask);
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
      case 'note': this.note(command.id, command.note, command.down, command.preferred, command.a4); return;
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
    const historyLength = this.scopeLength * 2;
    let offset = 0;
    while (offset < output.length) {
      let count = Math.min(output.length - offset, 512);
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
          for (let channel = 0; channel < (this.chip === 'YM2413' ? 9 : 6); channel++) this.gate(channel, false);
          if (this.requestedRegisters[0x0e] & 31) this.write(0x0e, this.requestedRegisters[0x0e] & 0xe0);
        } else {
          const next = this.event < song.events.length ? song.events[this.event] : song.total;
          count = Math.min(count, next - this.position);
          this.position += count;
        }
      }
      const block = this.core.render(count);
      for (let index = 0; index < count; index++) {
        const base = index * (VOICES + 1);
        const sample = block[base] * this.gain;
        output[offset + index] = Math.max(-1, Math.min(1, sample));
        for (let voice = 0; voice < VOICES; voice++) {
          this.scope[voice * historyLength + this.scopeCursor] = block[base + voice + 1];
        }
        this.scopeCursor = (this.scopeCursor + 1) % historyLength;
      }
      this.scopeFrames = Math.min(historyLength, this.scopeFrames + count);
      offset += count;
    }
  }

  snapshot(): Snapshot {
    if (this.transport === 'manual') this.remember();
    for (let slot = 0; slot < this.envelopes.length; slot++) this.envelopes[slot] = this.core.envelope(slot);
    const changedBits = this.changedBits.slice();
    this.changedBits.fill(0);
    return {
      chip: this.chip, clock: this.clock, registers: this.registers.slice(),
      revisions: this.revisions.slice(), changedBits, drums: this.drums.slice(), envelopes: this.envelopes.slice(),
      scope: this.scope.slice(), scopeLength: this.scopeLength, scopeCursor: this.scopeCursor,
      scopeFrames: this.scopeFrames, scopeEpoch: this.scopeEpoch,
      position: this.position, transport: this.transport, drumLatches: this.drumLatches,
      settingsRevision: this.settingsRevision,
      session: { activeChip: this.session.activeChip, banks: { ...this.session.banks } },
    };
  }
}

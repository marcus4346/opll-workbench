import { CLOCK_MAX, CLOCK_MIN, DEFAULT_CLOCK, DEFAULT_PATCH, canonicalAddress, hex, registerAllowed, type Chip } from './opll.ts';
import { WorkbenchError } from './messages.ts';

export interface RegisterState {
  chip: Chip;
  clock: number;
  registers: Uint8Array;
  melodyRegisters: Uint8Array | null;
}

export interface SessionState {
  activeChip: Chip;
  banks: Record<Chip, RegisterState>;
}

export const RHYTHM_CHANNEL_REGISTERS = [0x16, 0x17, 0x18, 0x26, 0x27, 0x28, 0x36, 0x37, 0x38] as const;

const FILE_FORMAT = 'opll-workbench-registers';
const STORAGE_KEY = 'opll-workbench/session-v1';
const CHIPS: Chip[] = ['YM2413', 'VRC7'];

export function defaultRegisterState(chip: Chip): RegisterState {
  const registers = new Uint8Array(64);
  registers.set(DEFAULT_PATCH);
  return { chip, clock: DEFAULT_CLOCK, registers, melodyRegisters: null };
}

export function defaultSession(): SessionState {
  return { activeChip: 'YM2413', banks: { YM2413: defaultRegisterState('YM2413'), VRC7: defaultRegisterState('VRC7') } };
}

export function silence(state: RegisterState): RegisterState {
  const registers = state.registers.slice();
  registers[0x0e] &= 0xe0;
  for (let address = 0x20; address <= 0x28; address++) registers[address] &= 0xef;
  return { ...state, registers };
}

function canonicalRegisters(chip: Chip) {
  return Array.from({ length: 64 }, (_, addr) => addr)
    .filter(addr => canonicalAddress(addr) === addr && registerAllowed(addr, chip));
}

function encodeRegisters(state: RegisterState) {
  const registers = Object.fromEntries(canonicalRegisters(state.chip).map(addr => ['0x' + hex(addr), hex(state.registers[addr])]));
  return {
    chip: state.chip, clock: state.clock, registers,
    ...(state.melodyRegisters ? { melodyRegisters: Array.from(state.melodyRegisters, hex) } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isChip(value: unknown): value is Chip {
  return value === 'YM2413' || value === 'VRC7';
}

function parseByte(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{2}$/i.test(value)) throw new WorkbenchError('registerByteError');
  return Number.parseInt(value, 16);
}

function decodeRegisters(data: unknown): RegisterState {
  if (!isRecord(data) || !isChip(data.chip)) throw new WorkbenchError('registerChipError');
  const { chip, clock, registers, melodyRegisters } = data;
  if (typeof clock !== 'number' || !Number.isInteger(clock) || clock < CLOCK_MIN || clock > CLOCK_MAX) {
    throw new WorkbenchError('registerClockError');
  }
  if (!isRecord(registers)) throw new WorkbenchError('registerDataError');
  const addresses = canonicalRegisters(chip);
  if (Object.keys(registers).length !== addresses.length) throw new WorkbenchError('registerCountError');
  const bytes = new Uint8Array(64);
  for (const address of addresses) bytes[address] = parseByte(registers['0x' + hex(address)]);
  let melody: Uint8Array | null = null;
  if (melodyRegisters !== undefined) {
    if (chip !== 'YM2413' || !(bytes[0x0e] & 32) || !Array.isArray(melodyRegisters) ||
        melodyRegisters.length !== RHYTHM_CHANNEL_REGISTERS.length) {
      throw new WorkbenchError('registerBackupError');
    }
    melody = Uint8Array.from(melodyRegisters, parseByte);
  }
  return { chip, clock, registers: bytes, melodyRegisters: melody };
}

export function exportRegisters(state: RegisterState) {
  return JSON.stringify({ format: FILE_FORMAT, version: 1, ...encodeRegisters(state) }, null, 2) + '\n';
}

export function importRegisters(json: string) {
  let value: unknown;
  try { value = JSON.parse(json); }
  catch { throw new WorkbenchError('registerFormat'); }
  if (!isRecord(value) || value.format !== FILE_FORMAT || value.version !== 1) {
    throw new WorkbenchError('registerFormat');
  }
  return decodeRegisters(value);
}

export function restoreSession(storage: Pick<Storage, 'getItem'>): SessionState {
  const session = defaultSession();
  try {
    const saved: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null');
    if (!isRecord(saved) || !isRecord(saved.banks)) return session;
    if (isChip(saved.activeChip)) session.activeChip = saved.activeChip;
    for (const chip of CHIPS) {
      try {
        const state = decodeRegisters(saved.banks[chip]);
        if (state.chip === chip) session.banks[chip] = silence(state);
      } catch {
        // A damaged bank does not prevent the other chip from being restored.
      }
    }
  } catch {
    // Storage may be unavailable in some browser contexts.
  }
  return session;
}

export function saveSession(storage: Pick<Storage, 'setItem'>, session: SessionState) {
  storage.setItem(STORAGE_KEY, JSON.stringify({
    activeChip: session.activeChip,
    banks: { YM2413: encodeRegisters(session.banks.YM2413), VRC7: encodeRegisters(session.banks.VRC7) },
  }));
}

import { CLOCK_MAX, CLOCK_MIN, DEFAULT_CLOCK, DEFAULT_PATCH, canonicalAddress, hex, registerAllowed, type Chip } from './opll.ts';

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
  registers.fill(4, 0x30, chip === 'YM2413' ? 0x39 : 0x36);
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
  if (typeof value !== 'string' || !/^[0-9a-f]{2}$/i.test(value)) throw new Error('寄存器值必须是两位十六进制数');
  return Number.parseInt(value, 16);
}

function decodeRegisters(data: unknown): RegisterState {
  if (!isRecord(data) || !isChip(data.chip)) throw new Error('未识别的芯片型号');
  const { chip, clock, registers, melodyRegisters } = data;
  if (typeof clock !== 'number' || !Number.isInteger(clock) || clock < CLOCK_MIN || clock > CLOCK_MAX) {
    throw new Error('芯片主时钟超出范围');
  }
  if (!isRecord(registers)) throw new Error('缺少寄存器数据');
  const addresses = canonicalRegisters(chip);
  if (Object.keys(registers).length !== addresses.length) throw new Error('寄存器地址数量与芯片型号不符');
  const bytes = new Uint8Array(64);
  for (const address of addresses) bytes[address] = parseByte(registers['0x' + hex(address)]);
  let melody: Uint8Array | null = null;
  if (melodyRegisters !== undefined) {
    if (chip !== 'YM2413' || !(bytes[0x0e] & 32) || !Array.isArray(melodyRegisters) ||
        melodyRegisters.length !== RHYTHM_CHANNEL_REGISTERS.length) {
      throw new Error('节奏模式的旋律通道备份无效');
    }
    melody = Uint8Array.from(melodyRegisters, parseByte);
  }
  return { chip, clock, registers: bytes, melodyRegisters: melody };
}

export function exportRegisters(state: RegisterState) {
  return JSON.stringify({ format: FILE_FORMAT, version: 1, ...encodeRegisters(state) }, null, 2) + '\n';
}

export function importRegisters(json: string) {
  const value: unknown = JSON.parse(json);
  if (!isRecord(value) || value.format !== FILE_FORMAT || value.version !== 1) {
    throw new Error('需要 OPLL Workbench 导出的寄存器 JSON');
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

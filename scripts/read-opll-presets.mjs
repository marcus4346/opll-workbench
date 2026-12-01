import { readFileSync } from 'node:fs';

export function readOpllPresets() {
  const source = readFileSync(new URL('../vendor/emu2413/emu2413.c', import.meta.url), 'utf8');
  const initializer = source.match(/static uint8_t default_inst\b[^=]*=([\s\S]*?);/)?.[1];
  const banks = Array.from(initializer?.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').matchAll(/\{([^{}]+)\}/g) ?? [], ([, bank]) =>
    Array.from(bank.matchAll(/0x([\da-f]{2})\b/gi), ([, byte]) => Number.parseInt(byte, 16)));
  if (banks.length !== 3 || banks.some(bank => bank.length !== 19 * 8)) {
    throw new Error('Unexpected emu2413 preset table');
  }
  return { YM2413: banks[0], VRC7: banks[1] };
}

import type { BulkField } from './engine.ts';
import type { MessageKey } from './messages.ts';

export type FieldType = 'range' | 'segments' | 'select' | 'switch';
type FieldName<Key> = Key extends `field.${infer Name}` ? Name : never;
export interface Field {
  key: FieldName<MessageKey>;
  max: number;
  style: FieldType;
  options?: readonly string[];
}
export const MULTIPLIERS = [0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15];

export function isBulkField(key: string): key is BulkField {
  return key === 'INST' || key === 'VOL' || key === 'SUS';
}

export const FIELDS: Field[] = [
  { key: 'FNUM', max: 511, style: 'range' },
  { key: 'BLOCK', max: 7, style: 'segments' },
  { key: 'VOL', max: 15, style: 'range' },
  { key: 'INST', max: 15, style: 'select' },
  { key: 'SUS', max: 1, style: 'switch' },
  { key: 'KEY', max: 1, style: 'switch' },
  { key: 'TL', max: 63, style: 'range' },
  { key: 'FB', max: 7, style: 'range' },
];

export const OP_FIELDS: Field[] = [
  { key: 'AR', max: 15, style: 'range' },
  { key: 'DR', max: 15, style: 'range' },
  { key: 'SL', max: 15, style: 'range' },
  { key: 'RR', max: 15, style: 'range' },
  { key: 'MULT', max: 15, style: 'select', options: MULTIPLIERS.map(value => '×' + value) },
  { key: 'KSL', max: 3, style: 'segments' },
  { key: 'WAVE', max: 1, style: 'segments' },
  { key: 'AM', max: 1, style: 'switch' },
  { key: 'PM', max: 1, style: 'switch' },
  { key: 'KSR', max: 1, style: 'switch' },
  { key: 'EG', max: 1, style: 'switch' },
];

export type AddressField = { address: number; mask: number; shift: number };
export function bitField(address: number, shift: number, max: number): AddressField {
  return { address, mask: max << shift, shift };
}

export function operatorAddress(key: string, operator: number): AddressField {
  switch (key) {
    case 'AM': return bitField(operator, 7, 1);
    case 'PM': return bitField(operator, 6, 1);
    case 'EG': return bitField(operator, 5, 1);
    case 'KSR': return bitField(operator, 4, 1);
    case 'MULT': return bitField(operator, 0, 15);
    case 'KSL': return bitField(2 + operator, 6, 3);
    case 'WAVE': return bitField(3, 3 + operator, 1);
    case 'AR': return bitField(4 + operator, 4, 15);
    case 'DR': return bitField(4 + operator, 0, 15);
    case 'SL': return bitField(6 + operator, 4, 15);
    case 'RR': return bitField(6 + operator, 0, 15);
    case 'TL': return bitField(2, 0, 63);
    case 'FB': return bitField(3, 0, 7);
    default: throw new Error('Unknown operator field: ' + key);
  }
}

export const CHANNEL_SHORTCUTS = [
  ['Digit1', 'Digit2', '1', '2', 'FNUM'],
  ['Digit3', 'Digit4', '3', '4', 'BLOCK'],
  ['Digit5', 'Digit6', '5', '6', 'VOL'],
  ['Digit7', 'Digit8', '7', '8', 'TL'],
  ['Digit9', 'Digit0', '9', '0', 'FB'],
  ['Minus', 'Equal', '-', '=', 'INST'],
] as const;
export const OP_SHORTCUTS = [
  ['KeyQ', 'KeyW', 'Q', 'W', 'AR'],
  ['KeyE', 'KeyR', 'E', 'R', 'DR'],
  ['KeyT', 'KeyY', 'T', 'Y', 'SL'],
  ['KeyU', 'KeyI', 'U', 'I', 'RR'],
  ['KeyO', 'KeyP', 'O', 'P', 'MULT'],
  ['BracketLeft', 'BracketRight', '[', ']', 'KSL'],
] as const;

export const OP_SWITCHES: Record<string, string> = { Home: 'AM', End: 'PM', PageUp: 'KSR', PageDown: 'EG' };
export const OP_SWITCH_LABELS: Record<string, string> = { AM: 'Home', PM: 'End', KSR: 'PgUp', EG: 'PgDn' };

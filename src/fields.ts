import type { BulkField } from './engine.ts';
import type { Chip } from './opll.ts';

export type FieldType = 'range' | 'segments' | 'select' | 'switch';
export interface Field {
  key: string;
  label: string;
  max: number;
  style: FieldType;
  description: string;
  options?: readonly string[];
}
export const MULTIPLIERS = [0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15];
const YM2413_INSTRUMENTS = [
  '自定义', '小提琴', '吉他', '钢琴', '长笛', '单簧管', '双簧管', '小号',
  '风琴', '圆号', '合成音色', '拨弦键琴', '颤音琴', '合成贝司', '原声贝司', '电吉他',
];

// Preset numbering and English names follow the NESdev VRC7 audio table.
export const VRC7_INSTRUMENTS = [
  { zh: '自定义', en: 'Custom Patch' },
  { zh: '嗡鸣钟', en: 'Buzzy Bell' },
  { zh: '吉他', en: 'Guitar' },
  { zh: '沃利策电钢琴', en: 'Wurly' },
  { zh: '长笛', en: 'Flute' },
  { zh: '单簧管', en: 'Clarinet' },
  { zh: '合成音色', en: 'Synth' },
  { zh: '小号', en: 'Trumpet' },
  { zh: '风琴', en: 'Organ' },
  { zh: '钟铃', en: 'Bells' },
  { zh: '颤音键盘', en: 'Vibes' },
  { zh: '颤音琴', en: 'Vibraphone' },
  { zh: '合奏', en: 'Tutti' },
  { zh: '无品贝司', en: 'Fretless' },
  { zh: '合成贝司', en: 'Synth Bass' },
  { zh: '扫频音色', en: 'Sweep' },
] as const;

const INSTRUMENTS: Record<Chip, readonly string[]> = {
  YM2413: YM2413_INSTRUMENTS,
  VRC7: VRC7_INSTRUMENTS.map(instrument => instrument.zh),
};

export function instrumentName(chip: Chip, number: number) {
  return INSTRUMENTS[chip][number];
}

export const BULK_LABELS: Record<BulkField, string> = {
  INST: '乐器',
  VOL: 'VOL 衰减',
  SUS: 'SUS 松键',
};

export function isBulkField(key: string): key is BulkField {
  return Object.hasOwn(BULK_LABELS, key);
}

export const FIELDS: Field[] = [
  { key: 'FNUM', label: 'F-Number', max: 511, style: 'range',
    description: '9 位相位步进值。和 BLOCK 一起确定参考基频。提高数值会提高音高。低八位和最高位分别存于两个寄存器。' },
  { key: 'BLOCK', label: 'BLOCK', max: 7, style: 'segments',
    description: '3 位八度字段。F-Number 相同时，每增加 1，参考基频翻倍。也会影响键位电平和速率缩放。' },
  { key: 'VOL', label: 'VOL 衰减', max: 15, style: 'range',
    description: '芯片的输出衰减。0 最响，数值越大越弱。节奏模式中每个鼓有独立的衰减字段。' },
  { key: 'INST', label: '音色', max: 15, style: 'select',
    description: '0 使用芯片共享的自定义音色。1–15 选择片内预置。VRC7 使用它自己的预置表。' },
  { key: 'SUS', label: 'SUS 松键', max: 1, style: 'switch',
    description: '通道级松键延音选项。开启后使用芯片规定的固定释放速率，可延长许多音色的尾音。' },
  { key: 'KEY', label: 'KEY ON', max: 1, style: 'switch',
    description: '通道按键位。置 1 触发音符，置 0 开始松键过程。' },
  { key: 'TL', label: 'TL 电平', max: 63, style: 'range',
    description: '调制器总电平的衰减。数值越大，调制器信号越弱，通常会减少载波的边带。' },
  { key: 'FB', label: 'FB 反馈', max: 7, style: 'range',
    description: '把调制器的输出反馈到自身输入的强度。0 关闭反馈，较高值通常产生更丰富的谐波。' },
];

export const OP_FIELDS: Field[] = [
  { key: 'AR', label: 'AR 起音', max: 15, style: 'range', description: '按键后由静音走向最大包络电平的速率。数值越大通常越快，0 为零速率。' },
  { key: 'DR', label: 'DR 衰减', max: 15, style: 'range', description: '起音结束后，从最高电平下降到 SL 的速率。数值越大通常越快。' },
  { key: 'SL', label: 'SL 维持', max: 15, style: 'range', description: '衰减阶段的目标衰减量。数值越大，目标电平越低。' },
  { key: 'RR', label: 'RR 释放', max: 15, style: 'range', description: '包络的释放或持续衰减速率。具体在哪个阶段使用由 EG、SUS 和 operator 状态决定。' },
  { key: 'MULT', label: 'MULT 倍频', max: 15, style: 'select',
    options: MULTIPLIERS.map(value => '×' + value),
    description: '乘在通道参考基频上的 operator 倍率。不同编码可能对应同一倍率，界面保留每个原始编码。' },
  { key: 'KSL', label: 'KSL 电平缩放', max: 3, style: 'segments', description: '让音高影响 operator 衰减。0 关闭，其他值选择不同曲线。' },
  { key: 'WAVE', label: '波形', max: 1, style: 'segments', options: ['正弦', '半波'],
    description: '选择完整正弦波或只保留正半周期。会改变 operator 的谐波成分。' },
  { key: 'AM', label: 'AM', max: 1, style: 'switch', description: '让内部 LFO 周期性调制振幅，形成颤音或音量起伏。' },
  { key: 'PM', label: 'PM', max: 1, style: 'switch', description: '让内部 LFO 周期性调制相位增量，形成音高颤动。' },
  { key: 'KSR', label: 'KSR', max: 1, style: 'switch', description: '开启较强的键位速率缩放，使音高更明显地改变包络速率。' },
  { key: 'EG', label: 'EG 持续', max: 1, style: 'switch', description: '开启时在维持阶段保持包络电平。关闭时，按住琴键期间也可能继续衰减。' },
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

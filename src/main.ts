import './style.css';
import workletUrl from './worklet.ts?worker&url';
import { layout } from './layout.ts';
import {
  AUDIO_RATE, CLOCK_MAX, CLOCK_MIN, DRUMS, KEY_NOTES, PALETTE, UI_REFRESH_LIMIT, VOICES,
  canonicalAddress, frequency, hex, keyboardCode, nearestNote, noteFrequency, noteName,
  readBlock, readFnum, registerAllowed, type Chip,
} from './opll.ts';
import {
  CHANNEL_SHORTCUTS, FIELDS, OP_FIELDS, OP_SHORTCUTS, OP_SWITCHES, OP_SWITCH_LABELS,
  bitField, instrumentName, isBulkField, operatorAddress, type AddressField, type Field,
} from './fields.ts';
import { SCOPE_HISTORY, type Command, type Snapshot } from './engine.ts';
import {
  defaultSession, exportRegisters, importRegisters, restoreSession, saveSession,
  type RegisterState, type SessionState,
} from './register-state.ts';
import { durationLabel, readVgm, type Song } from './vgm.ts';
import { demoSong } from './demo.ts';
import { drawEnvelope, drawScope } from './graphs.ts';
import type { EnvelopeRequest, EnvelopeResult } from './envelope-worker.ts';

function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error('Missing element ' + selector);
  return element;
}
const all = <T extends HTMLElement = HTMLElement>(selector: string) => Array.from(document.querySelectorAll<T>(selector));
get('#workbench').innerHTML = layout;

function loadSession() {
  try { return restoreSession(window.localStorage); }
  catch { return defaultSession(); }
}

function initialSnapshot(session: SessionState): Snapshot {
  const { chip, clock, registers } = session.banks[session.activeChip];
  return {
    chip, clock, registers, revisions: new Uint32Array(64), drums: new Uint32Array(5),
    envelopes: new Uint16Array(18).fill(127), scope: new Float32Array(VOICES * SCOPE_HISTORY),
    scopeCursor: 0, scopeFrames: 0, scopeEpoch: 0, position: 0, transport: 'manual',
    drumLatches: registers[0x0e] & 31, settingsRevision: 0, session,
  };
}
let state = initialSnapshot(loadSession());
let stagedImport: RegisterState | null = null;
let saveTimer = 0;

function persist() {
  window.clearTimeout(saveTimer);
  saveTimer = 0;
  try { saveSession(window.localStorage, state.session); }
  catch { /* The workbench remains available when browser storage is disabled. */ }
}
window.addEventListener('pagehide', persist);
document.addEventListener('visibilitychange', () => { if (document.hidden) persist(); });

const audioStart = get<HTMLButtonElement>('#audio-start');
const audioStatus = get('#audio-status');
const notice = get('#notice');
let audio: AudioContext | undefined;
let node: AudioWorkletNode | undefined;
let starting: Promise<AudioWorkletNode> | undefined;
let modulePromise: Promise<WebAssembly.Module> | undefined;

function getModule() {
  modulePromise ??= (async () => {
    const response = await fetch(import.meta.env.BASE_URL + 'emu2413.wasm');
    if (!response.ok) throw new Error('无法读取 emu2413.wasm（HTTP ' + response.status + '）');
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch(error => {
    modulePromise = undefined;
    throw error;
  });
  return modulePromise;
}

function say(message: string) {
  notice.textContent = message;
  notice.hidden = !message;
}

function startAudio() {
  if (node && audio?.state === 'running') return Promise.resolve(node);
  if (node && audio) {
    const ready = node;
    return audio.resume().then(() => ready);
  }
  if (starting) return starting;

  audio = new AudioContext({ sampleRate: AUDIO_RATE, latencyHint: 'interactive' });
  const context = audio;
  const resumed = context.resume();
  audioStatus.textContent = '正在启动';
  audioStart.disabled = true;
  starting = (async () => {
    const [module] = await Promise.all([getModule(), context.audioWorklet.addModule(workletUrl), resumed]);
    const processor = new AudioWorkletNode(context, 'opll-workbench', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { module, session: state.session, imported: stagedImport },
    });
    stagedImport = null;
    processor.port.onmessage = ({ data }: MessageEvent<Snapshot>) => receive(data);
    processor.onprocessorerror = () => {
      processor.disconnect();
      node = undefined;
      void context.close();
      starting = undefined;
      audioStart.disabled = false;
      audioStart.hidden = false;
      audioStatus.textContent = '音频错误';
      get('#audio-dot').classList.remove('live');
      say('音频处理停止。点击启用音频可重新启动。');
    };
    processor.connect(context.destination);
    node = processor;
    audioStart.hidden = true;
    audioStatus.textContent = '音频已启用';
    get('#audio-dot').classList.add('live');
    say('');
    return processor;
  })().catch(error => {
    starting = undefined;
    void context.close();
    audioStart.disabled = false;
    audioStatus.textContent = '音频启动失败';
    say(error instanceof Error ? error.message : String(error));
    throw error;
  });
  return starting;
}

function send(command: Command) {
  if (node && audio?.state === 'running') {
    node.port.postMessage(command);
    return;
  }
  void startAudio().then(ready => ready.port.postMessage(command)).catch(() => {});
}

audioStart.addEventListener('click', () => {
  void startAudio().then(() => get('#performance').focus({ preventScroll: true })).catch(() => {});
});

let selected = 0;
let operator = 0;
let selectedRegister = 0;
let activeSignature = '';
let keyboardClock = 0;
const channelSelect = get('#channel-select');
const drumButtons = all<HTMLButtonElement>('[data-drum]');
const scopeTiles = all<HTMLButtonElement>('.scope-tile');
const scopeCanvases = scopeTiles.map(tile => tile.querySelector('canvas')!);
const rangeGate = get<HTMLSelectElement>('#envelope-gate');
const tabs = all<HTMLButtonElement>('[data-select-op]');
const registerRows = all<HTMLElement>('.reg-row[data-register]').map(element => ({
  element, address: Number(element.dataset.register),
  label: element.querySelector<HTMLButtonElement>('.reg-address')!,
  value: element.querySelector<HTMLElement>('.reg-value')!,
  bits: Array.from(element.querySelectorAll<HTMLButtonElement>('.bit')),
  oldValue: -1,
}));
const rawValue = get<HTMLInputElement>('#raw-value');
const rawForm = get<HTMLFormElement>('#raw-editor');
const drumGlow = new Float64Array(5);
const rowGlow = new Float64Array(64);
const keyboard = get('#keyboard');
const piano = new Map<number, HTMLButtonElement>();
const keyboardNames: Record<string, string> = {
  ShiftLeft: 'L⇧', ShiftRight: 'R⇧', Comma: ',', Period: '.', Slash: '/', Semicolon: ';',
};

function isRhythm() { return state.chip === 'YM2413' && Boolean(state.registers[0x0e] & 32); }
function activeVoices() {
  if (isRhythm()) return [0, 1, 2, 3, 4, 5, 9, 10, 11, 12, 13];
  return state.chip === 'VRC7' ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6, 7, 8];
}
function drumForSelection() { return DRUMS.find(drum => drum.voice === selected); }
function channel() { return drumForSelection()?.channel ?? selected; }
function voiceName(voice: number) {
  return voice < 9 ? 'CH ' + String(voice + 1).padStart(2, '0') : DRUMS[voice - 9].name;
}

function bindSelect(select: HTMLSelectElement, commit: () => void) {
  const returnFocus = () => get('#synth').focus({ preventScroll: true });
  select.addEventListener('change', () => {
    commit();
    returnFocus();
  });

  if (!CSS.supports('selector(select:open)')) return;
  let watching = false;
  const watch = () => {
    if (watching) return;
    watching = true;
    requestAnimationFrame(() => {
      if (select === document.activeElement && select.matches(':open')) requestAnimationFrame(check);
      else watching = false;
    });
  };
  const check = () => {
    if (select === document.activeElement && select.matches(':open')) {
      requestAnimationFrame(check);
      return;
    }
    watching = false;
    // Choosing the current option closes the native picker without a change event.
    if (select === document.activeElement) returnFocus();
  };
  select.addEventListener('pointerdown', event => { if (event.button === 0) watch(); });
  select.addEventListener('keydown', event => {
    if (['Enter', 'Space', 'F4'].includes(event.code) || (event.altKey && event.code === 'ArrowDown')) watch();
  });
}

interface BoundControl {
  field: Field;
  element: HTMLElement;
  operator?: number;
  tip: HTMLElement;
  badge: HTMLElement;
  inputs: HTMLInputElement[];
  options: HTMLSelectElement | null;
  buttons: HTMLButtonElement[];
  bulk: HTMLButtonElement | null;
}
const controls: BoundControl[] = all<HTMLElement>('[data-field]').map(element => {
  const operator = element.dataset.operator === undefined ? undefined : Number(element.dataset.operator);
  const field = (operator === undefined ? FIELDS : OP_FIELDS).find(item => item.key === element.dataset.field)!;
  const control = {
    field, element, operator, tip: element.querySelector<HTMLElement>('.field-tip')!, badge: element.querySelector<HTMLElement>('.key-hint')!,
    inputs: Array.from(element.querySelectorAll<HTMLInputElement>('input')),
    options: element.querySelector<HTMLSelectElement>('select'),
    buttons: Array.from(element.querySelectorAll<HTMLButtonElement>('.widget button')),
    bulk: element.querySelector<HTMLButtonElement>('[data-apply-all]'),
  };
  control.inputs.forEach(input => {
    const commit = () => {
      if (input.value === '' || !Number.isFinite(input.valueAsNumber)) {
        refreshControls();
        return;
      }
      const value = Math.max(0, Math.min(field.max, Math.round(input.valueAsNumber)));
      input.value = String(value);
      updateField(field.key, operator, value);
    };
    if (input.type === 'range') {
      input.addEventListener('input', commit);
    } else {
      let submitted = false;
      const commitOnce = () => {
        if (submitted) return;
        submitted = true;
        commit();
      };
      input.addEventListener('input', () => { submitted = false; });
      input.addEventListener('change', commitOnce);
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        commitOnce();
        input.blur();
      });
    }
  });
  const select = control.options;
  if (select) bindSelect(select, () => updateField(field.key, operator, Number(select.value)));
  control.bulk?.addEventListener('click', () => {
    if (state.transport === 'manual' && isBulkField(field.key) && fieldVisible(field.key)) {
      send({ kind: 'bulk', chip: state.chip, field: field.key, source: selected });
    }
  });
  control.buttons.forEach(button => button.addEventListener('click', () => {
    const value = field.style === 'switch' ? Number(button.getAttribute('aria-checked') !== 'true') : Number(button.dataset.value);
    updateField(field.key, operator, value);
  }));
  return control;
});

function addressFor(key: string, op?: number): AddressField | undefined {
  if (op !== undefined || key === 'TL' || key === 'FB') return operatorAddress(key, op ?? 0);
  if (key === 'VOL') {
    const drum = drumForSelection();
    return drum ? bitField(drum.address, drum.shift, 15) : bitField(0x30 + channel(), 0, 15);
  }
  if (key === 'INST') return bitField(0x30 + channel(), 4, 15);
  if (key === 'BLOCK') return bitField(0x20 + channel(), 1, 7);
  if (key === 'SUS') return bitField(0x20 + channel(), 5, 1);
  if (key === 'KEY') {
    const drum = drumForSelection();
    return drum ? bitField(0x0e, drum.bit, 1) : bitField(0x20 + channel(), 4, 1);
  }
}

function fieldVisible(key: string) { return !drumForSelection() || !['INST', 'SUS'].includes(key); }

function updateField(key: string, op: number | undefined, value: number, delta = false) {
  if (state.transport !== 'manual' || !fieldVisible(key)) return;
  if (key === 'FNUM') send({ kind: 'fnum', channel: channel(), ...(delta ? { amount: value } : { value }) });
  else if (key === 'KEY') {
    const drum = drumForSelection();
    send(drum ? { kind: 'drum-gate', voice: drum.voice, value: Boolean(value) }
      : { kind: 'gate', channel: channel(), value: Boolean(value) });
  }
  else {
    const field = addressFor(key, op);
    if (field) send(delta ? { kind: 'delta', ...field, amount: value } : { kind: 'field', ...field, value });
  }
}

function refreshControls() {
  for (const control of controls) {
    const { field, operator: op, element, tip, badge, options, inputs, buttons, bulk } = control;
    const address = addressFor(field.key, op);
    const visible = fieldVisible(field.key);
    const locked = state.transport !== 'manual';
    const drumGate = field.key === 'KEY' && drumForSelection();
    const data = address && drumGate && !locked ? state.drumLatches : address && state.registers[address.address];
    const value = address ? ((data ?? 0) & address.mask) >> address.shift : readFnum(state.registers, channel());
    element.hidden = !visible;
    if (bulk) bulk.disabled = locked;
    let registerTip = '0x' + hex(0x10 + channel()) + '[7:0] 与 0x' + hex(0x20 + channel()) + '[0]';
    if (address) {
      const highest = 31 - Math.clz32(address.mask);
      registerTip = '0x' + hex(address.address) + '[' + (highest === address.shift ? highest : highest + ':' + address.shift) + ']';
    }
    const description = drumGate ? drumGate.name + '的手动触发位。开关锁定触发位，鼓声按自身包络衰减。' : field.description;
    const fullTip = description + ' · ' + registerTip;
    if (tip.textContent !== fullTip) tip.textContent = fullTip;
    const shortcut = (op === undefined ? CHANNEL_SHORTCUTS : OP_SHORTCUTS).find(pair => pair[4] === field.key);
    const label = shortcut ? shortcut[2] + ' / ' + shortcut[3] : op !== undefined ? OP_SWITCH_LABELS[field.key] ?? '' : '';
    const keyText = op === undefined || op === operator ? label : '';
    if (badge.textContent !== keyText) badge.textContent = keyText;
    inputs.forEach(input => {
      if (input.disabled !== locked) input.disabled = locked;
      const numberEditing = input.type === 'number' && input === document.activeElement;
      if ((!numberEditing || locked) && input.value !== String(value)) input.value = String(value);
      if (input.type === 'range') input.style.setProperty('--fill', (value / field.max * 100) + '%');
    });
    if (options) {
      const bank = field.key === 'INST' ? state.chip : 'common';
      if (options.dataset.bank !== bank) {
        options.replaceChildren(...Array.from({ length: field.max + 1 }, (_, index) =>
          new Option(index + ' · ' + (field.key === 'INST' ? instrumentName(state.chip, index) : field.options?.[index]), String(index))));
        options.dataset.bank = bank;
      }
      if (options.disabled !== locked) options.disabled = locked;
      if (options.value !== String(value)) options.value = String(value);
    }
    buttons.forEach(button => {
      if (button.disabled !== locked) button.disabled = locked;
      const attr = field.style === 'switch' ? 'aria-checked' : 'aria-pressed';
      const on = field.style === 'switch' ? Boolean(value) : Number(button.dataset.value) === value;
      if (button.getAttribute(attr) !== String(on)) button.setAttribute(attr, String(on));
    });
  }
}

function selectVoice(voice: number) {
  if (!activeVoices().includes(voice)) return;
  selected = voice;
  requestRender();
}

function selectOperator(value: number) {
  operator = value;
  requestRender();
}

channelSelect.addEventListener('click', event => {
  const item = (event.target as Element).closest<HTMLElement>('[data-channel]');
  if (item) selectVoice(Number(item.dataset.channel));
});
tabs.forEach(tab => tab.addEventListener('click', () => selectOperator(Number(tab.dataset.selectOp))));
scopeTiles.forEach((tile, voice) => tile.addEventListener('click', () => selectVoice(voice)));

function renderMode() {
  const voices = activeVoices();
  if (!voices.includes(selected)) selected = voices[0];
  const signature = voices.join(',');
  if (signature !== activeSignature) {
    activeSignature = signature;
    channelSelect.replaceChildren(...voices.map(voice => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = voice < 9 ? String(voice + 1).padStart(2, '0') : DRUMS[voice - 9].code;
      button.setAttribute('aria-label', voiceName(voice));
      button.dataset.channel = String(voice);
      button.style.setProperty('--voice', PALETTE[voice]);
      return button;
    }));
    scopeTiles.forEach((tile, voice) => { tile.hidden = !voices.includes(voice); });
    get('#scope-summary').textContent = isRhythm() ? '6 路旋律 · 5 路打击乐' : voices.length + ' 路旋律';
  }
  for (const button of all<HTMLButtonElement>('[data-channel]')) button.setAttribute('aria-pressed', String(Number(button.dataset.channel) === selected));
  const hz = frequency(readFnum(state.registers, channel()), readBlock(state.registers, channel()), state.clock);
  const note = nearestNote(hz);
  const instrument = state.registers[0x30 + channel()] >> 4;
  const instLabel = drumForSelection() ? ('共享 CH ' + (channel() + 1)) : instrumentName(state.chip, instrument);
  get('#selected-summary').textContent = voiceName(selected) + ' · ' + instLabel +
    (note === null ? '' : ' · ' + noteName(note) + ' / ' + hz.toFixed(2) + ' Hz');
  tabs.forEach(tab => tab.setAttribute('aria-pressed', String(Number(tab.dataset.selectOp) === operator)));
  const locked = state.transport !== 'manual';
  all<HTMLButtonElement>('[data-chip]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.chip === state.chip));
    button.disabled = locked;
  });
  all<HTMLButtonElement>('[data-mode]').forEach(button => {
    button.setAttribute('aria-pressed', String((button.dataset.mode === 'rhythm') === isRhythm()));
    button.disabled = locked || (button.dataset.mode === 'rhythm' && state.chip === 'VRC7');
  });
  const clock = get<HTMLInputElement>('#clock');
  if (clock !== document.activeElement || locked) clock.value = String(state.clock);
  clock.disabled = locked;
  get<HTMLButtonElement>('#reset').disabled = locked;
  get('#native-rate').textContent = (state.clock / 72000).toFixed(3) + ' kHz';
  drumButtons.forEach(button => { button.disabled = !isRhythm() || locked; });
}

const activePitches = new Map<number, number[]>();
const drumKeys = new Map<string, number>(DRUMS.map(drum => [drum.keyboard, drum.voice]));

function buildKeyboard() {
  if (keyboardClock === state.clock) return;
  keyboardClock = state.clock;
  piano.clear();
  keyboard.replaceChildren();
  const limit = frequency(511, 7, state.clock);
  let white = 0;
  for (let note = 12; noteFrequency(note) <= limit; note++) {
    const pitch = noteName(note);
    const black = pitch.includes('♯');
    const key = document.createElement('button');
    key.className = 'piano-key ' + (black ? 'black' : 'white');
    key.type = 'button';
    key.tabIndex = -1;
    key.dataset.note = String(note);
    key.style.setProperty('--slot', String(white));
    key.setAttribute('aria-label', pitch);
    const mapping = Object.entries(KEY_NOTES).find(([, mapped]) => mapped === note);
    if (mapping) {
      const label = document.createElement('kbd');
      label.textContent = keyboardNames[mapping[0]] ?? mapping[0].replace('Key', '');
      key.append(label);
    }
    if (pitch.startsWith('C') && !black) {
      const name = document.createElement('span');
      name.textContent = pitch;
      key.append(name);
    }
    keyboard.append(key);
    piano.set(note, key);
    if (!black) white++;
  }
  keyboard.style.setProperty('--whites', String(white));
}

function renderPerformance(timestamp: number) {
  buildKeyboard();
  const pitches = new Map<number, number[]>();
  for (const voice of activeVoices()) {
    const key = state.registers[0x20 + voice];
    if (voice >= 9 || !(key & 16)) continue;
    const note = nearestNote(frequency(readFnum(state.registers, voice), readBlock(state.registers, voice), state.clock));
    if (note === null) continue;
    const voices = pitches.get(note) ?? [];
    voices.push(voice);
    pitches.set(note, voices);
  }
  for (const note of activePitches.keys()) {
    if (pitches.has(note)) continue;
    const key = piano.get(note);
    key?.classList.remove('sounding');
    key?.style.removeProperty('--key-color');
    key?.removeAttribute('data-voices');
  }
  activePitches.clear();
  pitches.forEach((voices, note) => {
    const key = piano.get(note);
    if (!key) return;
    const gradientStops = voices.flatMap((voice, index) =>
      [PALETTE[voice] + ' ' + index / voices.length * 100 + '%', PALETTE[voice] + ' ' + (index + 1) / voices.length * 100 + '%']);
    key.classList.add('sounding');
    key.style.setProperty('--key-color', 'linear-gradient(90deg, ' + gradientStops.join(', ') + ')');
    key.dataset.voices = voices.map(voice => voice + 1).join(',');
    activePitches.set(note, voices);
  });

  const flags = state.registers[0x0e];
  drumButtons.forEach((button, index) => {
    const on = isRhythm() && (Boolean(flags & (1 << DRUMS[index].bit)) || timestamp < drumGlow[index]);
    button.classList.toggle('sounding', on);
    button.setAttribute('aria-pressed', String(on));
  });
}

function fieldGroup(address: number, bit: number) {
  const row = address >> 4;
  const ch = address & 15;
  if (row === 1) return 'FNUM' + ch;
  if (row === 2) return bit < 1 ? 'FNUM' + ch : bit < 4 ? 'BLOCK' : bit === 4 ? 'KEY' : bit === 5 ? 'SUS' : '';
  if (row === 3) {
    if (isRhythm() && ch >= 6) {
      const drum = DRUMS.find(item => item.address === address && item.shift === (bit < 4 ? 0 : 4));
      return drum?.code ?? '';
    }
    return bit < 4 ? 'VOL' : 'INST';
  }
  if (address < 2) return bit < 4 ? 'MULT' : ['KSR', 'EG', 'PM', 'AM'][bit - 4];
  if (address === 2) return bit < 6 ? 'TL' : 'KSL';
  if (address === 3) return bit < 3 ? 'FB' : bit < 5 ? 'WAVE' : bit > 5 ? 'KSL' : '';
  if (address < 6) return bit < 4 ? 'DR' : 'AR';
  if (address < 8) return bit < 4 ? 'RR' : 'SL';
  if (address === 0x0e) return bit === 5 ? 'RHYTHM' : DRUMS.find(drum => drum.bit === bit)?.code ?? '';
  if (address === 0x0f && bit < 4) return 'TEST' + bit;
  return '';
}
function bitLabel(address: number, group: string) {
  if (address === 0x0e && group !== 'RHYTHM') return 'KEY ON · ' + group;
  if (address < 0x10) return group;
  const channel = address & 15;
  const rhythmChannel = isRhythm() && channel >= 6;
  if (rhythmChannel && address >= 0x30) return 'VOL · ' + group;
  const owner = rhythmChannel
    ? DRUMS.filter(drum => drum.channel === channel).map(drum => drum.code).join(' / ')
    : 'CH' + (channel + 1);
  return (group.startsWith('FNUM') ? 'F-Number' : group) + ' · ' + owner;
}

const groupStyle: Record<string, string> = {
  FNUM: 'pitch', BLOCK: 'pitch2', KEY: 'gate', SUS: 'gate', VOL: 'volume', INST: 'instrument',
  MULT: 'pitch', KSL: 'pitch2', TL: 'volume', FB: 'instrument', WAVE: 'instrument',
  AR: 'attack', DR: 'decay', SL: 'sustain', RR: 'release', AM: 'gate', PM: 'gate', EG: 'gate', KSR: 'gate',
  RHYTHM: 'gate', BD: 'attack', HH: 'decay', SD: 'sustain', TOM: 'release', CYM: 'instrument', TEST: 'release',
};
const testDescriptions = [
  '将包络衰减置零', '复位振幅和音高 LFO', '持续复位相位发生器', '加快内部 LFO',
];
let registerLayout = '';

function renderRegisters(timestamp: number) {
  const locked = state.transport !== 'manual';
  const layoutKey = state.chip + ':' + isRhythm() + ':' + locked;
  const rebuild = registerLayout !== layoutKey;
  registerLayout = layoutKey;
  for (const entry of registerRows) {
    const { element: row, address, bits, label } = entry;
    const effective = canonicalAddress(address);
    const valid = registerAllowed(effective, state.chip);
    const value = valid ? state.registers[effective] : 0;
    row.classList.toggle('selected-register', address === selectedRegister);
    row.classList.toggle('changed', valid && timestamp < rowGlow[effective]);
    if (!rebuild && value === entry.oldValue) continue;
    entry.oldValue = value;
    const alias = valid && address !== effective;
    row.classList.toggle('reserved', !valid);
    row.classList.toggle('alias', alias);
    const addrTitle = alias ? '0x' + hex(address) + ' → 0x' + hex(effective) : '0x' + hex(address) + (valid ? '' : ' · 保留地址');
    if (label.title !== addrTitle) label.title = addrTitle;
    const hexValue = valid ? hex(value) : '—';
    if (entry.value.textContent !== hexValue) entry.value.textContent = hexValue;
    for (const button of bits) {
      const bit = Number(button.dataset.bit);
      const next = valid ? String((value >> bit) & 1) : '·';
      if (button.textContent !== next) button.textContent = next;
      if (!rebuild) {
        if (button.dataset.group) button.setAttribute('aria-pressed', String(next === '1'));
        continue;
      }
      const group = valid ? fieldGroup(effective, bit) : '';
      const family = group.replace(/[0-9]+$/, '');
      const shortName = group ? bitLabel(effective, group) : '保留';
      const link = !group || family === 'FNUM' ? group : group + '-' + effective + (group === 'WAVE' ? '-' + bit : '');
      button.dataset.group = link;
      button.dataset.color = groupStyle[family] ?? '';
      button.disabled = !group || locked;
      if (group) button.setAttribute('aria-pressed', String(next === '1'));
      else button.removeAttribute('aria-pressed');
      const title = addrTitle + ' · bit ' + bit + ' · ' + shortName +
        (family === 'TEST' ? ' · ' + testDescriptions[bit] : '');
      if (button.title !== title) {
        button.title = title;
        button.setAttribute('aria-label', title);
      }
    }
  }
  const address = canonicalAddress(selectedRegister);
  const valid = registerAllowed(address, state.chip);
  get('#raw-address').textContent = '0x' + hex(selectedRegister);
  rawValue.disabled = locked || !valid;
  get<HTMLButtonElement>('#raw-editor button').disabled = rawValue.disabled;
  if (rawValue !== document.activeElement || locked) rawValue.value = valid ? hex(state.registers[address]) : '';
}
get('#registers').addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!button) return;
  if (button.dataset.selectRegister !== undefined) {
    selectedRegister = Number(button.dataset.selectRegister);
    requestRender();
  }
  if (button.dataset.bit !== undefined) {
    const address = Number(button.closest<HTMLElement>('[data-register]')?.dataset.register);
    selectedRegister = address;
    send({ kind: 'toggle', address, mask: 1 << Number(button.dataset.bit) });
  }
});
rawForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!rawValue.reportValidity()) return;
  send({ kind: 'field', ...bitField(selectedRegister, 0, 255), value: Number.parseInt(rawValue.value, 16) });
});
const registerImport = get<HTMLInputElement>('#register-import');
const registerFileStatus = get('#register-file-status');

function showRegisterStatus(message: string, error = false) {
  registerFileStatus.textContent = message;
  registerFileStatus.hidden = false;
  registerFileStatus.classList.toggle('error', error);
}

registerImport.addEventListener('change', async () => {
  const file = registerImport.files?.[0];
  registerImport.value = '';
  if (!file) return;
  try {
    const imported = importRegisters(await file.text());
    if (!node && !starting) {
      const session = {
        activeChip: imported.chip,
        banks: { ...state.session.banks, [imported.chip]: imported },
      };
      stagedImport = imported;
      state = initialSnapshot(session);
      persist();
      requestRender();
    } else {
      send({ kind: 'import', state: imported });
    }
    showRegisterStatus('已导入 ' + imported.chip + ' 寄存器');
  } catch (error) {
    showRegisterStatus(error instanceof Error ? '导入失败 · ' + error.message : '导入失败', true);
  }
});
get('#register-export').addEventListener('click', () => {
  const json = exportRegisters({
    chip: state.chip, clock: state.clock, registers: state.registers,
    melodyRegisters: state.transport === 'manual' ? state.session.banks[state.chip].melodyRegisters : null,
  });
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'opll-' + state.chip.toLowerCase() + '-registers.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
});
let lastGroup = '';
function linkBits(target: EventTarget | null, hovering: boolean) {
  const group = (target as HTMLElement | null)?.closest<HTMLElement>('.bit')?.dataset.group;
  if (!group || (hovering && lastGroup === group)) return;
  if (lastGroup) all<HTMLElement>('.bit.linked').forEach(bit => bit.classList.remove('linked'));
  lastGroup = hovering ? group : '';
  if (lastGroup) all<HTMLElement>('.bit[data-group="' + lastGroup + '"]').forEach(bit => bit.classList.add('linked'));
}
get('#registers').addEventListener('pointerover', event => linkBits(event.target, true));
get('#registers').addEventListener('pointerout', event => linkBits(event.target, false));
get('#registers').addEventListener('focusin', event => linkBits(event.target, true));
get('#registers').addEventListener('focusout', event => linkBits(event.target, false));

const canvasEnvelope = all<HTMLCanvasElement>('[data-adsr]');
const envelopeWorker = new Worker(new URL('./envelope-worker.ts', import.meta.url), { type: 'module' });
let envelopeReady = false;
let envelopeTimer = 0;
let envelopeId = 0;
let lastEnvelope = '';
let waitingEnvelope: EnvelopeRequest | undefined;
let busyEnvelope = false;
let envelopeResult: EnvelopeResult | undefined;
let renderedEnvelopeId: number | undefined;
let song: Song | undefined;

envelopeWorker.onmessage = ({ data }: MessageEvent<EnvelopeResult>) => {
  busyEnvelope = false;
  envelopeResult = data;
  requestRender();
  runEnvelope();
};
envelopeWorker.onerror = () => {
  busyEnvelope = false;
  say('自定义音色的包络预览发生错误。');
};

function runEnvelope() {
  if (busyEnvelope || envelopeTimer || !waitingEnvelope) return;
  envelopeTimer = window.setTimeout(async () => {
    envelopeTimer = 0;
    if (!waitingEnvelope) return;
    busyEnvelope = true;
    try {
      const module = envelopeReady ? undefined : await getModule();
      envelopeWorker.postMessage({ ...waitingEnvelope, module });
      waitingEnvelope = undefined;
      envelopeReady = true;
    } catch (error) {
      busyEnvelope = false;
      waitingEnvelope = undefined;
      lastEnvelope = '';
      say(error instanceof Error ? error.message : String(error));
    }
  }, state.transport === 'playing' ? 80 : 14);
}

function requestEnvelope() {
  const patch = Array.from(state.registers.slice(0, 8));
  const pitch = { fnum: readFnum(state.registers, channel()), block: readBlock(state.registers, channel()) };
  const gateMs = Number(rangeGate.value);
  const flags = state.registers[0x20 + channel()] & 32;
  const key = [state.chip, state.clock, flags, pitch.fnum, pitch.block, gateMs, ...patch].join(',');
  if (key === lastEnvelope) return;
  lastEnvelope = key;
  waitingEnvelope = { id: ++envelopeId, patch, clock: state.clock, chip: state.chip, ...pitch, flags, gateMs };
  runEnvelope();
}
bindSelect(rangeGate, requestEnvelope);

function renderGraphs(force = false) {
  for (const voice of activeVoices()) {
    const canvas = scopeCanvases[voice];
    drawScope(canvas, state, voice);
    const gate = voice < 9 ? Boolean(state.registers[0x20 + voice] & 16) : Boolean(state.registers[0x0e] & (1 << DRUMS[voice - 9].bit));
    const tile = scopeTiles[voice];
    tile.classList.toggle('has-gate', gate);
    tile.setAttribute('aria-pressed', String(selected === voice));
    const tag = tile.querySelector<HTMLElement>('.scope-value')!;
    const instrument = tile.querySelector<HTMLElement>('.scope-instrument')!;
    const name = voice < 9 ? instrumentName(state.chip, state.registers[0x30 + voice] >> 4) : '';
    if (name !== instrument.textContent) {
      instrument.textContent = name;
      if (name) instrument.title = name;
    }
    const hz = voice < 9 && gate ? frequency(readFnum(state.registers, voice), readBlock(state.registers, voice), state.clock) : 0;
    const note = nearestNote(hz);
    tag.textContent = voice >= 9 ? (gate ? 'ON' : '') : note !== null ? noteName(note) : '';
  }
  if (force || renderedEnvelopeId !== envelopeResult?.id) {
    renderedEnvelopeId = envelopeResult?.id;
    canvasEnvelope.forEach(canvas => {
      const op = Number(canvas.dataset.adsr);
      drawEnvelope(canvas, op === 0 ? envelopeResult?.mod : envelopeResult?.car, envelopeResult?.gateMs ?? 0, op);
    });
  }
  const states = ['起音', '衰减', '维持', '释放', '阻尼', '等待'];
  all<HTMLElement>('[data-eg]').forEach(element => {
    const op = Number(element.dataset.eg);
    const word = state.envelopes[channel() * 2 + op];
    const attenuation = word & 127;
    const label = attenuation === 127 ? '静音' : states[word >> 8] ?? '松键';
    element.textContent = label + ' · ' + attenuation;
  });
}

const file = get<HTMLInputElement>('#file');
const loop = get<HTMLInputElement>('#loop');
const play = get<HTMLButtonElement>('#play');
const stop = get<HTMLButtonElement>('#stop');
const position = get<HTMLProgressElement>('#position');
function loadSong(loaded: Song) {
  if (state.transport !== 'manual') send({ kind: 'song-stop' });
  song = loaded;
  get('#song-name').textContent = loaded.name;
  get('#song-status').textContent = loaded.chip + (loaded.otherChips ? ' · 仅播放 OPLL 声部' : '') +
    (loaded.dual ? ' · 播放第 1 颗 OPLL' : '');
  loop.checked = Boolean(loaded.loop);
  loop.disabled = !loaded.loop;
  renderPlayer();
}
file.addEventListener('change', async () => {
  const chosen = file.files?.[0];
  if (!chosen) return;
  try { loadSong(await readVgm(chosen, chosen.name)); }
  catch (error) { get('#song-status').textContent = error instanceof Error ? error.message : String(error); }
  file.value = '';
});
get('#demo').addEventListener('click', () => loadSong(demoSong()));
play.addEventListener('click', () => {
  if (state.transport === 'playing' || state.transport === 'paused') send({ kind: 'song-toggle' });
  else if (song) send({ kind: 'song', song, loop: loop.checked });
});
stop.addEventListener('click', () => send({ kind: 'song-stop' }));
loop.addEventListener('change', () => {
  if (state.transport !== 'manual') send({ kind: 'song-loop', loop: loop.checked });
});
function renderPlayer() {
  play.disabled = !song;
  stop.disabled = state.transport === 'manual';
  play.textContent = state.transport === 'playing' ? '暂停' : state.transport === 'ended' ? '重播' : '播放';
  position.max = Math.max(1, song?.total ?? 0);
  position.value = state.position;
  get('#elapsed').textContent = durationLabel(state.position);
  get('#duration').textContent = durationLabel(song?.total ?? 0);
}

all<HTMLButtonElement>('[data-chip]').forEach(button => button.addEventListener('click', () => {
  const chip = button.dataset.chip as Chip;
  if (chip !== state.chip) send({ kind: 'configure', chip });
}));
all<HTMLButtonElement>('[data-mode]').forEach(button => button.addEventListener('click', () => {
  send({ kind: 'mode', rhythm: button.dataset.mode === 'rhythm' });
}));
get<HTMLInputElement>('#clock').addEventListener('change', event => {
  const input = event.currentTarget as HTMLInputElement;
  if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) {
    input.value = String(state.clock);
    say('主时钟范围 ' + CLOCK_MIN + '–' + CLOCK_MAX + ' Hz');
    return;
  }
  if (input.valueAsNumber !== state.clock) send({ kind: 'configure', chip: state.chip, clock: input.valueAsNumber });
});
get<HTMLInputElement>('#gain').addEventListener('input', event => {
  const input = event.currentTarget as HTMLInputElement;
  get('#gain-val').textContent = input.value + '%';
  send({ kind: 'gain', gain: input.valueAsNumber / 100 });
});
get('#reset').addEventListener('click', () => send({ kind: 'reset' }));

const held = new Map<string, Command>();
const timers = new Map<string, number>();
const shortcuts = new Map<string, { key: string; amount: number; op: boolean }>();
for (const pair of CHANNEL_SHORTCUTS) {
  shortcuts.set(pair[0], { key: pair[4], amount: -1, op: false });
  shortcuts.set(pair[1], { key: pair[4], amount: 1, op: false });
}
for (const pair of OP_SHORTCUTS) {
  shortcuts.set(pair[0], { key: pair[4], amount: -1, op: true });
  shortcuts.set(pair[1], { key: pair[4], amount: 1, op: true });
}

function pressNote(id: string, note: number) {
  if (held.has(id) || state.transport !== 'manual') return;
  const preferred = selected < 9 ? selected : 0;
  held.set(id, { kind: 'note', id, note, down: false, preferred });
  send({ kind: 'note', id, note, down: true, preferred });
}
function pressDrum(id: string, voice: number) {
  if (held.has(id) || !isRhythm() || state.transport !== 'manual') return;
  held.set(id, { kind: 'drum', voice, down: false, id });
  send({ kind: 'drum', voice, down: true, id });
}
function release(id: string) {
  const command = held.get(id);
  if (command) { held.delete(id); send(command); }
}
function stopRepeat(code: string) {
  if (timers.has(code)) window.clearTimeout(timers.get(code));
  timers.delete(code);
}
function bindPointer(container: HTMLElement, selector: string, start: (id: string, target: HTMLElement) => void) {
  container.addEventListener('pointerdown', event => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(selector);
    if (!target || target.disabled || event.button !== 0) return;
    const id = 'pointer-' + event.pointerId;
    target.setPointerCapture(event.pointerId);
    start(id, target);
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    container.addEventListener(name, event => release('pointer-' + event.pointerId));
  }
  container.addEventListener('click', event => {
    if (event.detail !== 0) return;
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(selector);
    if (!target || target.disabled) return;
    const id = 'activate-' + selector;
    release(id);
    start(id, target);
    window.setTimeout(() => release(id), 140);
  });
}
bindPointer(keyboard, '[data-note]', (id, target) => pressNote(id, Number(target.dataset.note)));
bindPointer(get('#drums'), '[data-drum]', (id, target) => pressDrum(id, Number(target.dataset.drum)));

let clickedPanel: Element | null = null;
window.addEventListener('pointerdown', event => {
  clickedPanel = event.target instanceof Element ? event.target.closest('.panel[tabindex]') : null;
});
window.addEventListener('focusout', event => {
  if (event.target instanceof Element) event.target.classList.remove('hide-focus-ring');
  if (event.target === clickedPanel) clickedPanel = null;
});

window.addEventListener('keydown', event => {
  if (event.defaultPrevented || state.transport !== 'manual' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable) ||
      (target instanceof HTMLInputElement && ['text', 'number', 'file', 'search'].includes(target.type))) return;
  const code = keyboardCode(event);
  const note = KEY_NOTES[code];
  const drum = isRhythm() ? drumKeys.get(code) : undefined;
  if (typeof note === 'number' || drum !== undefined) {
    if (drum !== undefined && target instanceof HTMLElement) {
      if (target instanceof HTMLInputElement && target.type === 'range' && code.startsWith('Arrow')) return;
      if (code === 'Space' && target.closest('summary, input[type="checkbox"]')) return;
    }
    // Preserve the outline for panels reached through keyboard navigation.
    if (clickedPanel && target === clickedPanel) clickedPanel.classList.add('hide-focus-ring');
    event.preventDefault();
    if (!event.repeat) {
      if (typeof note === 'number') pressNote(code, note);
      else if (drum !== undefined) pressDrum(code, drum);
    }
  } else if (shortcuts.has(code)) {
    event.preventDefault();
    if (event.repeat || timers.has(code)) return;
    const shortcut = shortcuts.get(code)!;
    const op = shortcut.op ? operator : undefined;
    const adjust = () => updateField(shortcut.key, op, shortcut.amount, true);
    const repeat = () => {
      adjust();
      timers.set(code, window.setTimeout(repeat, 54));
    };
    adjust();
    timers.set(code, window.setTimeout(repeat, 310));
  } else if (target instanceof HTMLElement && target.closest('#synth, #performance')) {
    const key = OP_SWITCHES[code];
    if (code !== 'Insert' && !key) return;
    event.preventDefault();
    if (event.repeat) return;
    if (code === 'Insert') selectOperator(1 - operator);
    else {
      const field = operatorAddress(key, operator);
      send({ kind: 'toggle', address: field.address, mask: field.mask });
    }
  }
});
window.addEventListener('keyup', event => {
  const code = keyboardCode(event);
  release(code);
  stopRepeat(code);
});
window.addEventListener('blur', () => {
  if (held.size) send({ kind: 'release' });
  held.clear();
  for (const code of timers.keys()) stopRepeat(code);
});

const frameInterval = 1000 / UI_REFRESH_LIMIT;
let frame = 0;
let nextFrameAt = 0;
let forceRender = false;
function requestRender(force = false) {
  forceRender ||= force;
  if (!frame) frame = requestAnimationFrame(drawFrame);
}
function drawFrame(timestamp: number) {
  // Allow for timestamp rounding on displays with a nominal 60 Hz refresh.
  if (timestamp + 0.5 < nextFrameAt) {
    frame = requestAnimationFrame(drawFrame);
    return;
  }
  frame = 0;
  nextFrameAt = (timestamp - nextFrameAt >= frameInterval ? timestamp : nextFrameAt) + frameInterval;
  const force = forceRender;
  forceRender = false;
  render(force);
}
function receive(snapshot: Snapshot) {
  const now = performance.now();
  snapshot.drums.forEach((count, index) => { if (count !== state.drums[index]) drumGlow[index] = now + 110; });
  snapshot.revisions.forEach((count, address) => { if (count !== state.revisions[address]) rowGlow[address] = now + 160; });
  const shouldSave = snapshot.settingsRevision !== state.settingsRevision;
  state = snapshot;
  if (shouldSave) {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(persist, 220);
  }
  requestRender();
}
function render(force = false) {
  const now = performance.now();
  renderMode();
  refreshControls();
  renderPerformance(now);
  renderRegisters(now);
  renderPlayer();
  renderGraphs(force);
  requestEnvelope();
}
window.addEventListener('resize', () => requestRender(true));
requestRender(true);

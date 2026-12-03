import './style.css';
import workletUrl from './worklet.ts?worker&url';
import { layout } from './layout.ts';
import {
  AUDIO_RATE, CLOCK_MAX, CLOCK_MIN, DRUMS, LOWEST_PIANO_NOTE, MAX_KEYBOARD_DEGREE, PALETTE, UI_REFRESH_LIMIT, VOICES,
  canonicalAddress, frequency, hex, keyboardAnchorNote, keyboardCode, keyboardMapping, nearestNote, noteFrequency, noteName, noteRegisters,
  readBlock, readDrumKey, readFnum, registerAllowed, registerGateVoices, type Chip,
} from './opll.ts';
import {
  CHANNEL_SHORTCUTS, FIELDS, OP_FIELDS, OP_SHORTCUTS, OP_SWITCHES, OP_SWITCH_LABELS,
  bitField, isBulkField, operatorAddress, type AddressField, type Field,
} from './fields.ts';
import type { Command, Snapshot } from './engine.ts';
import {
  defaultSession, exportRegisters, importRegisters, restoreSession, saveSession, silence,
  type RegisterState, type SessionState,
} from './register-state.ts';
import { durationLabel, readVgm, type Song } from './vgm.ts';
import { demoSong } from './demo.ts';
import { drawEnvelope, drawScope } from './graphs.ts';
import type { EnvelopeRequest, EnvelopeResult } from './envelope.ts';
import {
  DEFAULT_PREFERENCES, loadPreferences, savePreferences, scopeSamples, type Preferences,
} from './preferences.ts';
import { errorText, instrumentName, localize, translate as t } from './i18n.ts';
import { WorkbenchError, type MessageKey } from './messages.ts';

declare const __EMU2413_PRESETS__: Record<Chip, number[]>;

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

function readPreferences() {
  try { return loadPreferences(window.localStorage); }
  catch { return { ...DEFAULT_PREFERENCES }; }
}

const preferences = readPreferences();
function persistPreferences() {
  try { savePreferences(window.localStorage, preferences); }
  catch { /* Settings can still be used for this visit. */ }
}

function initialSnapshot(session: SessionState): Snapshot {
  const { chip, clock, registers } = session.banks[session.activeChip];
  const scopeLength = scopeSamples(preferences.scopeMs);
  return {
    chip, clock, registers, revisions: new Uint32Array(64), changedBits: new Uint8Array(64), drums: new Uint32Array(5),
    envelopes: new Uint16Array(18).fill(127),
    scope: new Float32Array(VOICES * scopeLength * 2), scopeLength,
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
let audioStatusKey: MessageKey = 'audioIdle';
let noticeMessage: (() => string) | undefined;
let audio: AudioContext | undefined;
let node: AudioWorkletNode | undefined;
let starting: Promise<AudioWorkletNode> | undefined;
let modulePromise: Promise<WebAssembly.Module> | undefined;

function getModule() {
  modulePromise ??= (async () => {
    const response = await fetch(import.meta.env.BASE_URL + 'emu2413.wasm', { cache: 'no-cache' });
    if (!response.ok) throw new WorkbenchError('wasmFetch', { status: response.status });
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch(error => {
    modulePromise = undefined;
    throw error;
  });
  return modulePromise;
}

function setAudioStatus(key: MessageKey = audioStatusKey) {
  audioStatusKey = key;
  audioStatus.textContent = t(key);
}

function say(message?: () => string) {
  noticeMessage = message;
  notice.textContent = message?.() ?? '';
  notice.hidden = !message;
}

function startAudio() {
  if (starting) return starting;
  if (node && audio?.state === 'running') return Promise.resolve(node);
  if (node && audio) {
    const ready = node;
    return audio.resume().then(() => ready);
  }
  setAudioStatus('audioStarting');
  audioStart.disabled = true;
  starting = (async () => {
    if (!window.isSecureContext) throw new WorkbenchError('audioSecureContext');
    if (typeof AudioContext !== 'function' || typeof AudioWorkletNode !== 'function') {
      throw new WorkbenchError('audioWorkletUnavailable');
    }
    const context = audio = new AudioContext({ sampleRate: AUDIO_RATE, latencyHint: 'interactive' });
    const worklet = context.audioWorklet;
    if (typeof worklet?.addModule !== 'function') throw new WorkbenchError('audioWorkletUnavailable');
    const [module] = await Promise.all([getModule(), worklet.addModule(workletUrl), context.resume()]);
    const processor = new AudioWorkletNode(context, 'opll-workbench', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: {
        module, session: state.session, imported: stagedImport,
        gain: preferences.gain / 100, scopeLength: scopeSamples(preferences.scopeMs), disabledVoices: preferences.disabledVoices,
      },
    });
    const ready = new Promise<void>((resolve, reject) => {
      let initial = true;
      processor.port.onmessage = ({ data }: MessageEvent<Snapshot>) => {
        receive(data, initial);
        if (initial) {
          initial = false;
          resolve();
        }
      };
      processor.onprocessorerror = () => {
        processor.disconnect();
        if (initial) {
          reject(new WorkbenchError('audioRestart'));
          return;
        }
        node = undefined;
        void context.close();
        audio = undefined;
        audioStart.disabled = false;
        audioStart.hidden = false;
        setAudioStatus('audioError');
        get('#audio-dot').classList.remove('live');
        say(() => t('audioRestart'));
      };
    });
    processor.connect(context.destination);
    node = processor;
    await ready;
    stagedImport = null;
    starting = undefined;
    audioStart.hidden = true;
    setAudioStatus('audioRunning');
    get('#audio-dot').classList.add('live');
    say();
    return processor;
  })().catch(error => {
    starting = undefined;
    node = undefined;
    void audio?.close();
    audio = undefined;
    audioStart.disabled = false;
    setAudioStatus('audioFailed');
    say(() => t('errorDetail', { reason: errorText(error) }));
    throw error;
  });
  return starting;
}

function send(command: Command) {
  if (!starting && node && audio?.state === 'running') {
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
let keyboardSignature = '';
const channelSelect = get('#channel-select');
const drumButtons = all<HTMLButtonElement>('[data-drum]');
const scopeTiles = all<HTMLButtonElement>('.scope-tile');
const scopeCards = all<HTMLElement>('.scope-card');
const scopeSwitches = all<HTMLButtonElement>('.scope-enable');
const scopeCanvases = scopeTiles.map(tile => tile.querySelector('canvas')!);
const envelopeGateInput = get<HTMLInputElement>('#envelope-gate');
const envelopeAxisInput = get<HTMLInputElement>('#envelope-axis');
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
const rawAddress = get('#raw-address');
const rawWrite = get<HTMLButtonElement>('#raw-editor button');
let rawEditorContext = '';
let rawDraft: 'editing' | { revision: number } | undefined;
const drumGlow = new Float64Array(5);
const rowGlow = new Float64Array(64);
const pendingBitChanges = new Uint8Array(64);
const keyboard = get('#keyboard');
const piano = new Map<number, HTMLButtonElement>();
const keyboardSteps = all<HTMLButtonElement>('[data-keyboard-step]');
const keyboardAnchor = get('#keyboard-anchor');
const playingKeys = get('#playing-keys');
let keyboardNotes = new Map<string, number>();
let keyboardMappingSignature = '';
const keyboardNames: Record<string, string> = {
  ShiftLeft: 'L⇧', ShiftRight: 'R⇧', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'",
};

function isRhythm() { return state.chip === 'YM2413' && Boolean(state.registers[0x0e] & 32); }
function voiceDisabled(voice: number) { return Boolean(preferences.disabledVoices[state.chip] & (1 << voice)); }
function activeVoices() {
  if (isRhythm()) return [0, 1, 2, 3, 4, 5, 9, 10, 11, 12, 13];
  return state.chip === 'VRC7' ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6, 7, 8];
}
function drumForSelection() { return isRhythm() ? DRUMS.find(drum => drum.voice === selected) : undefined; }
function channel() { return drumForSelection()?.channel ?? selected; }
function drumName(code: (typeof DRUMS)[number]['code']) { return t('drum' + code as MessageKey); }
function voiceName(voice: number) {
  return voice < 9 ? 'CH ' + String(voice + 1).padStart(2, '0') : drumName(DRUMS[voice - 9].code);
}

function selectedInstrument() { return state.registers[0x30 + channel()] >> 4; }

function displayedRom() {
  if (preferences.patchView === 'custom') return 0;
  const drum = drumForSelection();
  return drum ? drum.channel + 10 : selectedInstrument();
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
function patchField(key: string, op?: number) { return op !== undefined || key === 'TL' || key === 'FB'; }

function updateField(key: string, op: number | undefined, value: number, delta = false) {
  if (state.transport !== 'manual' || !fieldVisible(key) || (patchField(key, op) && displayedRom())) return;
  if (key === 'FNUM') send({ kind: 'fnum', channel: channel(), ...(delta ? { amount: value } : { value }) });
  else if (key === 'KEY') {
    if (voiceDisabled(selected)) return;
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
  const rom = displayedRom();
  const romBytes = rom ? __EMU2413_PRESETS__[state.chip] : undefined;
  for (const control of controls) {
    const { field, operator: op, element, tip, badge, options, inputs, buttons, bulk } = control;
    const address = addressFor(field.key, op);
    const visible = fieldVisible(field.key);
    const builtIn = romBytes && patchField(field.key, op);
    const keyDisabled = field.key === 'KEY' && voiceDisabled(selected);
    const locked = state.transport !== 'manual' || Boolean(builtIn) || keyDisabled;
    const drumGate = field.key === 'KEY' && drumForSelection();
    const data = !address ? 0 : drumGate && !locked ? state.drumLatches :
      builtIn ? romBytes[rom * 8 + address.address] : state.registers[address.address];
    const value = address ? ((data ?? 0) & address.mask) >> address.shift : readFnum(state.registers, channel());
    element.hidden = !visible;
    if (bulk) bulk.disabled = locked;
    let registerTip = '0x' + hex(0x10 + channel()) + '[7:0] + 0x' + hex(0x20 + channel()) + '[0]';
    if (address) {
      const highest = 31 - Math.clz32(address.mask);
      registerTip = builtIn ? t('romPatch') :
        '0x' + hex(address.address) + '[' + (highest === address.shift ? highest : highest + ':' + address.shift) + ']';
    }
    const description = drumGate ? t('drumKeyTip', { name: drumName(drumGate.code) }) : t('tip.' + field.key as MessageKey);
    const fullTip = description + ' · ' + registerTip;
    if (tip.textContent !== fullTip) tip.textContent = fullTip;
    const shortcut = (op === undefined ? CHANNEL_SHORTCUTS : OP_SHORTCUTS).find(pair => pair[4] === field.key);
    const label = shortcut ? shortcut[2] + ' / ' + shortcut[3] : op !== undefined ? OP_SWITCH_LABELS[field.key] ?? '' : '';
    const keyText = !builtIn && (op === undefined || op === operator) ? label : '';
    if (badge.textContent !== keyText) badge.textContent = keyText;
    inputs.forEach(input => {
      if (input.disabled !== locked) input.disabled = locked;
      const numberEditing = input.type === 'number' && input === document.activeElement;
      if ((!numberEditing || locked) && input.value !== String(value)) input.value = String(value);
      if (input.type === 'range') input.style.setProperty('--fill', (value / field.max * 100) + '%');
    });
    if (options) {
      const bank = field.key === 'INST' ? state.chip + ':' + preferences.language : 'common';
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
      const on = field.style === 'switch' ? !keyDisabled && Boolean(value) : Number(button.dataset.value) === value;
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
  const slot = preferences.patchView === 'channel' ? drumForSelection()?.slot : null;
  if (slot != null && slot !== value) return;
  operator = value;
  requestRender();
}

channelSelect.addEventListener('click', event => {
  const item = (event.target as Element).closest<HTMLElement>('[data-channel]');
  if (item) selectVoice(Number(item.dataset.channel));
});
tabs.forEach(tab => tab.addEventListener('click', () => selectOperator(Number(tab.dataset.selectOp))));
scopeTiles.forEach((tile, voice) => tile.addEventListener('click', () => selectVoice(voice)));
scopeSwitches.forEach((toggle, voice) => toggle.addEventListener('click', () => {
  const { chip } = state;
  const disabled = !voiceDisabled(voice);
  preferences.disabledVoices = { ...preferences.disabledVoices, [chip]: preferences.disabledVoices[chip] ^ (1 << voice) };
  persistPreferences();
  node?.port.postMessage({ kind: 'voice-disabled', chip, voice, disabled } satisfies Command);
  requestRender();
}));

function renderMode() {
  const voices = activeVoices();
  if (!voices.includes(selected)) selected = voices[0];
  const signature = voices.join(',') + ':' + preferences.language;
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
    scopeCards.forEach((card, voice) => { card.hidden = !voices.includes(voice); });
    get('#scope-summary').textContent = isRhythm() ? t('rhythmCount') : t('melodyCount', { count: voices.length });
  }
  for (const button of all<HTMLButtonElement>('[data-channel]')) button.setAttribute('aria-pressed', String(Number(button.dataset.channel) === selected));
  const hz = frequency(readFnum(state.registers, channel()), readBlock(state.registers, channel()), state.clock);
  const note = nearestNote(hz, preferences.a4);
  const drum = drumForSelection();
  const instLabel = drum ? t('sharedChannel', { channel: channel() + 1 }) : instrumentName(state.chip, selectedInstrument());
  get('#selected-summary').textContent = voiceName(selected) + ' · ' + instLabel +
    (note === null ? '' : ' · ' + noteName(note) + ' / ' + hz.toFixed(2) + ' Hz');
  const rom = displayedRom();
  const singleSlot = rom ? drum?.slot : null;
  get('#patch-name').textContent = rom ? (drum ? drumName(drum.code) : instLabel) : t('customPatch');
  get('#patch-source').textContent = rom ? t('romPatch') : '0x00–0x07';
  get('#operators').classList.toggle('single-operator', singleSlot != null);
  get('.shared-fields').classList.toggle('axis-only', singleSlot != null);
  if (singleSlot != null) operator = singleSlot;
  tabs.forEach(tab => {
    const op = Number(tab.dataset.selectOp);
    tab.closest<HTMLElement>('.operator')!.hidden = singleSlot != null && op !== singleSlot;
    tab.setAttribute('aria-pressed', String(op === operator));
    const role = op === 1 ? 'carrier' : 'modulator';
    tab.querySelector<HTMLElement>('.op-name')!.textContent = singleSlot != null && drum ? drumName(drum.code) : t(role);
    const tag = tab.parentElement!.querySelector<HTMLElement>('.slot-name')!;
    tag.textContent = singleSlot != null ? (op === 1 ? 'C' : 'M') : '';
    const canvas = tab.closest<HTMLElement>('.operator')!.querySelector('canvas')!;
    if (singleSlot != null) canvas.setAttribute('aria-label', t('percussionEnvelope', { name: drumName(drum!.code) }));
    else canvas.setAttribute('aria-label', t(op === 1 ? 'carrierEnvelope' : 'modulatorEnvelope'));
  });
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
  drumButtons.forEach((button, index) => {
    button.disabled = !isRhythm() || locked || voiceDisabled(DRUMS[index].voice);
  });
}

const activePitches = new Map<number, number[]>();
const drumKeys = new Map<string, number>(DRUMS.map(drum => [drum.keyboard, drum.voice]));

function buildKeyboard() {
  const signature = state.clock + ':' + preferences.a4;
  if (keyboardSignature === signature) return false;
  keyboardSignature = signature;
  piano.clear();
  keyboard.replaceChildren();
  const limit = frequency(511, 7, state.clock);
  let white = 0;
  for (let note = LOWEST_PIANO_NOTE; noteFrequency(note, preferences.a4) <= limit; note++) {
    const pitch = noteName(note);
    const black = pitch.includes('♯');
    const key = document.createElement('button');
    key.className = 'piano-key ' + (black ? 'black' : 'white');
    key.type = 'button';
    key.tabIndex = -1;
    key.dataset.note = String(note);
    key.style.setProperty('--slot', String(white));
    key.setAttribute('aria-label', pitch);
    key.append(document.createElement('kbd'));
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
  return true;
}

function renderKeyboardMapping() {
  const degree = preferences.keyboardDegree;
  const signature = degree + ':' + preferences.language;
  if (!buildKeyboard() && keyboardMappingSignature === signature) return;
  keyboardMappingSignature = signature;
  keyboardNotes = keyboardMapping(degree, state.clock, preferences.a4);
  const labels = new Map(Array.from(keyboardNotes, ([code, note]) => [note, keyboardNames[code] ?? code.replace('Key', '')]));
  piano.forEach((key, note) => {
    const label = key.querySelector('kbd')!;
    label.textContent = labels.get(note) ?? '';
    label.hidden = !labels.has(note);
  });
  const left = keyboardNotes.get('ShiftLeft');
  const right = keyboardNotes.get('ShiftRight');
  playingKeys.textContent = t('keys', { left: left === undefined ? '—' : noteName(left), right: right === undefined ? '—' : noteName(right) });
  const anchor = 'V · ' + noteName(keyboardAnchorNote(degree));
  if (keyboardAnchor.textContent !== anchor) keyboardAnchor.textContent = anchor;
  keyboardSteps.forEach(button => {
    const next = degree + Number(button.dataset.keyboardStep);
    button.disabled = next < 0 || next > MAX_KEYBOARD_DEGREE;
    button.title = t(button.dataset.i18nLabel as MessageKey);
  });
}

keyboardSteps.forEach(button => button.addEventListener('click', () => {
  preferences.keyboardDegree += Number(button.dataset.keyboardStep);
  persistPreferences();
  renderKeyboardMapping();
}));

function renderPerformance(timestamp: number) {
  renderKeyboardMapping();
  const pitches = new Map<number, number[]>();
  for (const voice of activeVoices()) {
    const key = state.registers[0x20 + voice];
    if (voice >= 9 || voiceDisabled(voice) || !(key & 16)) continue;
    const note = nearestNote(frequency(readFnum(state.registers, voice), readBlock(state.registers, voice), state.clock), preferences.a4);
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

  drumButtons.forEach((button, index) => {
    const on = isRhythm() && !voiceDisabled(DRUMS[index].voice) &&
      (readDrumKey(state.registers, DRUMS[index]) || timestamp < drumGlow[index]);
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
const testDescriptions = ['test0', 'test1', 'test2', 'test3'] as const;
let registerLayout = '';

function renderRawRegisterEditor() {
  const address = canonicalAddress(selectedRegister);
  const valid = registerAllowed(address, state.chip);
  const editable = valid && state.transport === 'manual';
  const context = state.chip + ':' + isRhythm() + ':' + selectedRegister;
  const writeReceived = rawDraft && rawDraft !== 'editing' && rawDraft.revision !== state.revisions[address];
  if (!editable || context !== rawEditorContext || writeReceived) rawDraft = undefined;
  rawEditorContext = context;
  const label = '0x' + hex(selectedRegister);
  if (rawAddress.textContent !== label) rawAddress.textContent = label;
  rawValue.disabled = rawWrite.disabled = !editable;
  if (!rawDraft) {
    const current = valid ? hex(state.registers[address]) : '';
    if (rawValue.value !== current) rawValue.value = current;
  }
}

function renderRegisters(timestamp: number) {
  const locked = state.transport !== 'manual';
  const rhythm = isRhythm();
  const disabled = preferences.disabledVoices[state.chip];
  const layoutKey = state.chip + ':' + rhythm + ':' + locked + ':' + disabled;
  const rebuild = registerLayout !== layoutKey;
  registerLayout = layoutKey;
  for (const entry of registerRows) {
    const { element: row, address, bits, label } = entry;
    const effective = canonicalAddress(address);
    const valid = registerAllowed(effective, state.chip);
    const value = valid ? state.registers[effective] : 0;
    row.classList.toggle('selected-register', address === selectedRegister);
    row.classList.toggle('changed', valid && timestamp < rowGlow[effective]);
    const changed = valid ? pendingBitChanges[effective] : 0;
    if (!rebuild && !changed && value === entry.oldValue) continue;
    entry.oldValue = value;
    const alias = valid && address !== effective;
    row.classList.toggle('reserved', !valid);
    row.classList.toggle('alias', alias);
    const addrTitle = alias ? '0x' + hex(address) + ' → 0x' + hex(effective) : '0x' + hex(address) + (valid ? '' : ' · ' + t('reservedAddress'));
    if (label.title !== addrTitle) label.title = addrTitle;
    const hexValue = valid ? hex(value) : '—';
    if (entry.value.textContent !== hexValue) entry.value.textContent = hexValue;
    for (const button of bits) {
      const bit = Number(button.dataset.bit);
      if (changed & (1 << bit)) {
        const flash = button.lastElementChild!;
        flash.getAnimations().forEach(animation => animation.cancel());
        flash.animate([{ opacity: 1 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration: 160 });
      }
      const next = valid ? String((value >> bit) & 1) : '·';
      const digit = button.firstElementChild as HTMLSpanElement;
      if (digit.dataset.value !== next) {
        digit.dataset.value = next;
        digit.textContent = next;
      }
      if (!rebuild) {
        if (button.dataset.group) button.setAttribute('aria-pressed', String(next === '1'));
        continue;
      }
      const group = valid ? fieldGroup(effective, bit) : '';
      const family = group.replace(/[0-9]+$/, '');
      const shortName = group ? bitLabel(effective, group) : t('reservedBit');
      const link = !group || family === 'FNUM' ? group : group + '-' + effective + (group === 'WAVE' ? '-' + bit : '');
      button.dataset.group = link;
      button.dataset.color = groupStyle[family] ?? '';
      const gateVoices = registerGateVoices(effective, bit, rhythm);
      button.disabled = !group || locked || Boolean(gateVoices && (disabled & gateVoices) === gateVoices);
      if (group) button.setAttribute('aria-pressed', String(next === '1'));
      else button.removeAttribute('aria-pressed');
      const title = addrTitle + ' · bit ' + bit + ' · ' + shortName +
        (family === 'TEST' ? ' · ' + t(testDescriptions[bit]) : '');
      if (button.title !== title) {
        button.title = title;
        button.setAttribute('aria-label', title);
      }
    }
  }
  pendingBitChanges.fill(0);
  renderRawRegisterEditor();
}
get('#registers').addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!button) return;
  if (button.dataset.selectRegister !== undefined) {
    selectedRegister = Number(button.dataset.selectRegister);
    renderRawRegisterEditor();
    requestRender();
  }
  if (button.dataset.bit !== undefined) {
    const address = Number(button.closest<HTMLElement>('[data-register]')?.dataset.register);
    selectedRegister = address;
    rawDraft = undefined;
    renderRawRegisterEditor();
    send({ kind: 'toggle', address, mask: 1 << Number(button.dataset.bit) });
  }
});
rawValue.addEventListener('input', () => { rawDraft = 'editing'; });
rawForm.addEventListener('submit', event => {
  event.preventDefault();
  renderRawRegisterEditor();
  if (rawValue.disabled || !rawValue.reportValidity()) return;
  const value = Number.parseInt(rawValue.value, 16);
  rawDraft = { revision: state.revisions[canonicalAddress(selectedRegister)] };
  rawValue.value = hex(value);
  send({ kind: 'field', ...bitField(selectedRegister, 0, 255), value });
});
const registerImport = get<HTMLInputElement>('#register-import');
const registerFileStatus = get('#register-file-status');
let registerMessage: (() => string) | undefined;

function showRegisterStatus(message: () => string, error = false) {
  registerMessage = message;
  registerFileStatus.textContent = message();
  registerFileStatus.hidden = false;
  registerFileStatus.classList.toggle('error', error);
}

registerImport.addEventListener('change', async () => {
  const file = registerImport.files?.[0];
  registerImport.value = '';
  if (!file) return;
  try {
    const imported = importRegisters(await file.text());
    rawDraft = undefined;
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
    showRegisterStatus(() => t('importedRegisters', { chip: imported.chip }));
  } catch (error) {
    showRegisterStatus(() => t('importFailed', { reason: errorText(error) }), true);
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

const envelopePlots = all<HTMLElement>('.operator').map(panel => ({
  canvas: panel.querySelector<HTMLCanvasElement>('canvas[data-adsr]')!,
  axisLabel: panel.querySelector<HTMLElement>('[data-envelope-axis]')!,
}));
const envelopeLimit = get('#envelope-limit');
const envelopeWorker = new Worker(new URL('./envelope-worker.ts', import.meta.url), { type: 'module' });
let envelopeReady = false;
let envelopeTimer = 0;
let envelopeId = 0;
let lastEnvelope = '';
let waitingEnvelope: EnvelopeRequest | undefined;
let busyEnvelope = false;
let envelopeResult: EnvelopeResult | undefined;
let renderedEnvelopeId: number | undefined;
let renderedEnvelopeAxis = 0;
let envelopeAxisOverride: number | undefined;
let song: Song | undefined;
let demoLoaded = false;
let songLoadError: (() => string) | undefined;

envelopeWorker.onmessage = ({ data }: MessageEvent<EnvelopeResult>) => {
  busyEnvelope = false;
  envelopeResult = data;
  requestRender();
  runEnvelope();
};
envelopeWorker.onerror = () => {
  busyEnvelope = false;
  say(() => t('envelopeError'));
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
      say(() => t('errorDetail', { reason: errorText(error) }));
    }
  }, state.transport === 'playing' ? 80 : 14);
}

function requestEnvelope() {
  const rom = displayedRom();
  const drum = rom ? drumForSelection() : undefined;
  const sound: EnvelopeRequest['sound'] = drum ? { kind: 'drum', channel: drum.channel, mask: 1 << drum.bit, slot: drum.slot } :
    rom ? { kind: 'preset', instrument: rom } : { kind: 'custom', patch: Array.from(state.registers.slice(0, 8)) };
  const fnum = readFnum(state.registers, channel());
  const pitch = fnum || drum ? { fnum, block: readBlock(state.registers, channel()) }
    : noteRegisters(60, state.clock, preferences.a4);
  const gateMs = preferences.envelopeHoldMs;
  const flags = state.registers[0x20 + channel()] & 32;
  const key = JSON.stringify([selected, state.chip, state.clock, flags, pitch.fnum, pitch.block, gateMs, sound]);
  if (key === lastEnvelope) return;
  lastEnvelope = key;
  envelopeAxisOverride = undefined;
  waitingEnvelope = { id: ++envelopeId, sound, clock: state.clock, chip: state.chip, ...pitch, flags, gateMs };
  runEnvelope();
}

function envelopeAxis() {
  return envelopeAxisOverride ?? Math.max(preferences.envelopeHoldMs, envelopeResult?.endMs ?? 0);
}

function commitEnvelopeAxis() {
  if (envelopeAxisInput.value === '' && !envelopeAxisInput.validity.badInput) {
    envelopeAxisOverride = undefined;
  } else if (!envelopeAxisInput.checkValidity() || !Number.isFinite(envelopeAxisInput.valueAsNumber)) {
    envelopeAxisInput.value = String(envelopeAxis());
    say(() => t('envelopeAxisRange', { min: envelopeAxisInput.min, max: envelopeAxisInput.max }));
    return;
  } else {
    envelopeAxisOverride = envelopeAxisInput.valueAsNumber;
  }
  requestRender();
}
envelopeAxisInput.addEventListener('change', commitEnvelopeAxis);
envelopeAxisInput.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  commitEnvelopeAxis();
  envelopeAxisInput.blur();
});

function renderEnvelope(force: boolean) {
  const axis = envelopeAxis();
  if (envelopeAxisInput !== document.activeElement && envelopeAxisInput.value !== String(axis)) {
    envelopeAxisInput.value = String(axis);
  }
  if (force || renderedEnvelopeId !== envelopeResult?.id || renderedEnvelopeAxis !== axis) {
    renderedEnvelopeId = envelopeResult?.id;
    renderedEnvelopeAxis = axis;
    envelopeLimit.hidden = !envelopeResult?.limited;
    for (const { canvas, axisLabel } of envelopePlots) {
      const op = Number(canvas.dataset.adsr);
      axisLabel.textContent = axis + ' ms';
      drawEnvelope(canvas, op === 0 ? envelopeResult?.mod : envelopeResult?.car, envelopeResult?.gateMs ?? 0, axis, op);
    }
  }
}

function renderGraphs(force = false) {
  for (const voice of activeVoices()) {
    const canvas = scopeCanvases[voice];
    drawScope(canvas, state, voice);
    const disabled = voiceDisabled(voice);
    const gate = !disabled && (voice < 9 ? Boolean(state.registers[0x20 + voice] & 16) :
      readDrumKey(state.registers, DRUMS[voice - 9]));
    const tile = scopeTiles[voice];
    const toggle = scopeSwitches[voice];
    const label = t('voiceEnabled', { name: voiceName(voice) });
    if (toggle.getAttribute('aria-label') !== label) toggle.setAttribute('aria-label', label);
    toggle.title = t(disabled ? 'enableVoice' : 'disableVoice');
    toggle.setAttribute('aria-checked', String(!disabled));
    scopeCards[voice].classList.toggle('is-disabled', disabled);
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
    const note = nearestNote(hz, preferences.a4);
    tag.textContent = voice >= 9 ? (gate ? 'ON' : '') : note !== null ? noteName(note) : '';
  }
  renderEnvelope(force);
  const states = ['egAttack', 'egDecay', 'egSustain', 'egRelease', 'egDamp', 'egIdle'] as const;
  const previewOnly = preferences.patchView === 'custom' && (drumForSelection() || selectedInstrument() !== 0);
  all<HTMLElement>('[data-eg]').forEach(element => {
    if (previewOnly) {
      element.textContent = t('previewOnly');
      return;
    }
    const op = Number(element.dataset.eg);
    const word = state.envelopes[channel() * 2 + op];
    const attenuation = word & 127;
    const label = t(attenuation === 127 ? 'egSilent' : states[word >> 8] ?? 'egRelease');
    element.textContent = label + ' · ' + attenuation;
  });
}

const file = get<HTMLInputElement>('#file');
const loop = get<HTMLInputElement>('#loop');
const play = get<HTMLButtonElement>('#play');
const stop = get<HTMLButtonElement>('#stop');
const position = get<HTMLProgressElement>('#position');
function updateSongLabels() {
  const name = get('#song-name');
  name.textContent = song ? (demoLoaded ? t('demoTitle') : song.name) : t('vgmPrompt');
  name.title = name.textContent;
  get('#song-status').textContent = songLoadError?.() ?? (song
    ? [song.chip, song.otherChips ? t('onlyOpll') : '', song.dual ? t('firstOpll') : ''].filter(Boolean).join(' · ')
    : '');
}
function loadSong(loaded: Song, demo = false) {
  if (state.transport !== 'manual') send({ kind: 'song-stop' });
  song = loaded;
  demoLoaded = demo;
  songLoadError = undefined;
  updateSongLabels();
  loop.checked = Boolean(loaded.loop);
  loop.disabled = !loaded.loop;
  renderPlayer();
}
file.addEventListener('change', async () => {
  const chosen = file.files?.[0];
  if (!chosen) return;
  try { loadSong(await readVgm(chosen, chosen.name)); }
  catch (error) {
    songLoadError = () => errorText(error);
    updateSongLabels();
  }
  file.value = '';
});
get('#demo').addEventListener('click', () => loadSong(demoSong(), true));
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
  play.textContent = t(state.transport === 'playing' ? 'pause' : state.transport === 'ended' ? 'replay' : 'play');
  position.max = Math.max(1, song?.total ?? 0);
  position.value = state.position;
  get('#elapsed').textContent = durationLabel(state.position);
  get('#duration').textContent = durationLabel(song?.total ?? 0);
}

all<HTMLButtonElement>('[data-chip]').forEach(button => button.addEventListener('click', () => {
  const chip = button.dataset.chip as Chip;
  if (chip === state.chip || state.transport !== 'manual') return;
  if (node || starting) {
    send({ kind: 'configure', chip });
    return;
  }
  const banks = { ...state.session.banks, [chip]: silence(state.session.banks[chip]) };
  state = initialSnapshot({ activeChip: chip, banks });
  stagedImport = null;
  persist();
  requestRender(true);
}));
all<HTMLButtonElement>('[data-mode]').forEach(button => button.addEventListener('click', () => {
  send({ kind: 'mode', rhythm: button.dataset.mode === 'rhythm' });
}));
const settings = get<HTMLDetailsElement>('.settings');
document.addEventListener('click', event => {
  if (settings.open && event.target instanceof Node && !settings.contains(event.target)) settings.open = false;
});

get<HTMLInputElement>('#clock').addEventListener('change', event => {
  const input = event.currentTarget as HTMLInputElement;
  if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) {
    input.value = String(state.clock);
    say(() => t('clockRange', { min: CLOCK_MIN, max: CLOCK_MAX }));
    return;
  }
  if (input.valueAsNumber !== state.clock) send({ kind: 'configure', chip: state.chip, clock: input.valueAsNumber });
});
const gainInput = get<HTMLInputElement>('#gain');
const gainOutput = get('#gain-val');
function renderGain() {
  gainOutput.textContent = gainInput.value + '%';
  gainInput.style.setProperty('--fill', gainInput.valueAsNumber / Number(gainInput.max) * 100 + '%');
}

gainInput.value = String(preferences.gain);
renderGain();
gainInput.addEventListener('input', () => {
  preferences.gain = gainInput.valueAsNumber;
  renderGain();
  node?.port.postMessage({ kind: 'gain', gain: preferences.gain / 100 } satisfies Command);
});
gainInput.addEventListener('change', persistPreferences);

const languageSelect = get<HTMLSelectElement>('#app-language');
languageSelect.value = preferences.language;
bindSelect(languageSelect, () => {
  preferences.language = languageSelect.value === 'zh-CN' ? 'zh-CN' : 'en';
  persistPreferences();
  applyLanguage();
});

const patchViewSelect = get<HTMLSelectElement>('#patch-view');
patchViewSelect.value = preferences.patchView;
bindSelect(patchViewSelect, () => {
  preferences.patchView = patchViewSelect.value === 'custom' ? 'custom' : 'channel';
  persistPreferences();
  requestRender(true);
});

function setScopeTimebase() {
  get('#scope-timebase').textContent = preferences.scopeMs + ' ms';
}

function bindNumericPreference(
  input: HTMLInputElement, key: 'a4' | 'scopeMs' | 'envelopeHoldMs', errorKey: 'a4Range' | 'scopeRange' | 'envelopeHoldRange',
) {
  input.value = String(preferences[key]);
  const commit = () => {
    const value = input.valueAsNumber;
    if (!input.checkValidity() || !Number.isFinite(value)) {
      input.value = String(preferences[key]);
      say(() => t(errorKey, { min: input.min, max: input.max }));
      return;
    }
    if (preferences[key] === value) return;
    preferences[key] = value;
    persistPreferences();
    if (key === 'scopeMs') {
      setScopeTimebase();
      const scopeLength = scopeSamples(value);
      if (node) node.port.postMessage({ kind: 'scope-window', samples: scopeLength } satisfies Command);
      else {
        state = {
          ...state, scopeLength, scope: new Float32Array(VOICES * scopeLength * 2),
          scopeCursor: 0, scopeFrames: 0, scopeEpoch: state.scopeEpoch + 1,
        };
      }
    }
    requestRender(true);
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
      input.blur();
    }
  });
}
bindNumericPreference(get<HTMLInputElement>('#a4'), 'a4', 'a4Range');
bindNumericPreference(get<HTMLInputElement>('#scope-window'), 'scopeMs', 'scopeRange');
bindNumericPreference(envelopeGateInput, 'envelopeHoldMs', 'envelopeHoldRange');

function applyLanguage() {
  localize(preferences.language);
  setAudioStatus();
  say(noticeMessage);
  if (registerMessage) registerFileStatus.textContent = registerMessage();
  updateSongLabels();
  controls.forEach(({ field, bulk }) => {
    if (!bulk) return;
    const label = t('applyField', { name: t('field.' + field.key as MessageKey) });
    bulk.title = label;
    bulk.setAttribute('aria-label', label);
  });
  requestRender(true);
}

get('#reset').addEventListener('click', () => {
  rawDraft = undefined;
  send({ kind: 'reset' });
});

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
  send({ kind: 'note', id, note, down: true, preferred, a4: preferences.a4 });
}
function pressDrum(id: string, voice: number) {
  if (held.has(id) || !isRhythm() || state.transport !== 'manual' || voiceDisabled(voice)) return;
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
function bindPointer(
  container: HTMLElement, selector: string, start: (id: string, target: HTMLElement) => void, focusPanel?: HTMLElement,
) {
  container.addEventListener('pointerdown', event => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(selector);
    if (!target || target.disabled || event.button !== 0) return;
    if (focusPanel) {
      event.preventDefault();
      focusPanel.focus({ preventScroll: true });
    }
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
bindPointer(keyboard, '[data-note]', (id, target) => pressNote(id, Number(target.dataset.note)), get('#performance'));
bindPointer(get('#drums'), '[data-drum]', (id, target) => pressDrum(id, Number(target.dataset.drum)));

window.addEventListener('keydown', event => {
  if (event.defaultPrevented || state.transport !== 'manual' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable) ||
      (target instanceof HTMLInputElement && ['text', 'number', 'file', 'search'].includes(target.type))) return;
  const code = keyboardCode(event);
  renderKeyboardMapping();
  const note = keyboardNotes.get(code);
  const drum = isRhythm() ? drumKeys.get(code) : undefined;
  if (typeof note === 'number' || drum !== undefined) {
    if (drum !== undefined && target instanceof HTMLElement) {
      if (target instanceof HTMLInputElement && target.type === 'range' && code.startsWith('Arrow')) return;
      if (code === 'Space' && target.closest('summary, input[type="checkbox"], .keyboard-transpose button')) return;
    }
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
    else if (!displayedRom()) {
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
function receive(snapshot: Snapshot, initial: boolean) {
  if (initial) {
    drumGlow.fill(0);
    rowGlow.fill(0);
    pendingBitChanges.fill(0);
  } else {
    const now = performance.now();
    snapshot.drums.forEach((count, index) => { if (count !== state.drums[index]) drumGlow[index] = now + 110; });
    snapshot.revisions.forEach((count, address) => { if (count !== state.revisions[address]) rowGlow[address] = now + 160; });
    if (snapshot.chip !== state.chip) pendingBitChanges.fill(0);
    snapshot.changedBits.forEach((mask, address) => { pendingBitChanges[address] |= mask; });
  }
  const shouldSave = snapshot.settingsRevision !== state.settingsRevision;
  const chipChanged = snapshot.session.activeChip !== state.session.activeChip;
  state = snapshot;
  if (chipChanged) persist();
  else if (shouldSave) {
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
  requestEnvelope();
  renderGraphs(force);
}
window.addEventListener('resize', () => requestRender(true));
setScopeTimebase();
applyLanguage();

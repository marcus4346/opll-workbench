import { DRUMS, hex, KEYBOARD_OCTAVE, PALETTE, VOICES } from './opll.ts';
import { FIELDS, OP_FIELDS, isBulkField, type Field } from './fields.ts';
import type { MessageKey } from './messages.ts';
import { A4_MIN, A4_MAX, MASTER_VOLUME_MAX, SCOPE_MIN_MS, SCOPE_MAX_MS } from './preferences.ts';
import { ENVELOPE_HOLD_MAX_MS, ENVELOPE_AXIS_MAX_MS } from './envelope.ts';

const text = (key: MessageKey) => '<span data-i18n="' + key + '"></span>';

export const fieldMarkup = (field: Field, operator?: number) => {
  const id = 'field-' + field.key + (operator === undefined ? '' : '-' + operator);
  const key = field.key;
  const label = '<label class="field-label" tabindex="0" for="' + id + '">' + text(`field.${key}`) +
    '<span class="field-tip" role="tooltip"></span></label>';
  const badge = '<span class="key-hint"></span>';
  let widget = '';
  if (field.style === 'range') {
    widget = key === 'FB'
      ? '<input id="' + id + '" class="number" type="number" min="0" max="7" step="1" value="0">'
      : '<input data-i18n-slider="field.' + key + '" type="range" min="0" max="' + field.max + '" step="1" value="0">' +
        '<input id="' + id + '" class="number" type="number" min="0" max="' + field.max + '" step="1" value="0">';
  } else if (field.style === 'select') {
    widget = '<select id="' + id + '"></select>';
  } else if (field.style === 'segments') {
    widget = '<div id="' + id + '" class="segments field-segments" role="group" data-i18n-label="field.' + key + '">' +
      Array.from({ length: field.max + 1 }, (_, index) =>
        '<button type="button" aria-pressed="false" data-value="' + index + '">' +
        (key === 'WAVE' ? text(index === 0 ? 'fullSine' : 'halfSine') : index) + '</button>').join('') +
      '</div>';
  } else {
    widget = '<button type="button" id="' + id + '" class="switch" role="switch" aria-checked="false" data-i18n-label="field.' +
      key + '"><span></span></button>';
  }
  const bulk = isBulkField(key) ? '<button type="button" class="apply-all" data-apply-all="' + key +
    '" data-i18n="applyAll"></button>' : '';
  return '<div class="field field-' + key.toLowerCase() + '" data-field="' + key +
    (operator === undefined ? '' : '" data-operator="' + operator) + '">' + label + badge +
    '<div class="widget">' + widget + '</div>' + bulk + '</div>';
};

const topFields = FIELDS.slice(0, 6).map(field => fieldMarkup(field)).join('');
const sharedFields = FIELDS.slice(6).map(field => fieldMarkup(field)).join('');
const operator = (index: number, title: 'carrier' | 'modulator') =>
  '<section class="operator" data-op-panel="' + index + '">' +
  '<div class="op-heading"><button type="button" class="op-select" data-select-op="' + index + '" aria-pressed="' + (index === 0) +
  '"><span class="op-dot"></span><span class="op-name"></span></button><span class="slot-name"></span></div>' +
  '<div class="adsr"><canvas data-adsr="' + index + '" data-i18n-label="' + title + 'Envelope"></canvas></div>' +
  '<div class="adsr-axis" aria-hidden="true"><span>0 ms</span><span data-envelope-axis></span></div>' +
  '<div class="adsr-label">' + text('attenuation') + '<span data-eg="' + index + '"></span></div>' +
  '<div class="envelope-fields">' + OP_FIELDS.slice(0, 4).map(field => fieldMarkup(field, index)).join('') + '</div>' +
  '<div class="op-options">' + OP_FIELDS.slice(4, 7).map(field => fieldMarkup(field, index)).join('') + '</div>' +
  '<div class="op-switches">' + OP_FIELDS.slice(7).map(field => fieldMarkup(field, index)).join('') + '</div></section>';

const scopeMarkup = Array.from({ length: VOICES }, (_, voice) =>
  '<div class="scope-card" style="--voice:' + PALETTE[voice] + '"><button type="button" class="scope-tile" aria-pressed="false" data-voice="' + voice + '">' +
  '<span class="scope-label">' + (voice < 9 ? '<span>CH ' + String(voice + 1).padStart(2, '0') + '</span>' : text('drum' + DRUMS[voice - 9].code as MessageKey)) +
  '<span class="scope-instrument"></span><span class="scope-value"></span></span><canvas aria-hidden="true"></canvas></button>' +
  '<button type="button" class="switch scope-enable" role="switch" aria-checked="true"><span></span></button></div>').join('');

const registerMarkup = ([
  ['patchRegisters', 0x00], ['pitchLowRegisters', 0x10], ['pitchRegisters', 0x20], ['instrumentRegisters', 0x30],
] as const).map(([label, initial]) =>
  '<section class="reg-bank"><h3 data-i18n="' + label + '"></h3><div class="reg-row reg-header">' + text('address') +
  Array.from({ length: 8 }, (_, index) => '<span>' + (7 - index) + '</span>').join('') + '<span>HEX</span></div>' +
  Array.from({ length: 16 }, (_, index) => {
    const address = initial + index;
    return '<div class="reg-row" data-register="' + address + '"><button type="button" class="reg-address" data-select-register="' +
      address + '">' + hex(address) + '</button>' +
      Array.from({ length: 8 }, (_, bit) => '<button type="button" class="bit" data-bit="' + (7 - bit) +
        '"><span class="bit-value">0</span><span class="bit-flash" aria-hidden="true"></span></button>').join('') +
      '<span class="reg-value">00</span></div>';
  }).join('') + '</section>').join('');

const performanceMarkup = `
<section class="panel performance" tabindex="0" data-i18n-label="performance" id="performance">
  <div class="panel-heading">
    <div><h2 data-i18n="performance"></h2><p class="playing-keys" id="playing-keys"></p></div>
    <div class="keyboard-transpose" role="group" data-i18n-label="keyboardTranspose">
      <button type="button" class="quiet" data-keyboard-step="${-KEYBOARD_OCTAVE}" data-i18n-label="keyboardOctaveDown">−8</button>
      <button type="button" class="quiet" data-keyboard-step="-1" data-i18n-label="keyboardStepDown">−1</button>
      <output id="keyboard-anchor" aria-live="polite"></output>
      <button type="button" class="quiet" data-keyboard-step="1" data-i18n-label="keyboardStepUp">+1</button>
      <button type="button" class="quiet" data-keyboard-step="${KEYBOARD_OCTAVE}" data-i18n-label="keyboardOctaveUp">+8</button>
    </div>
  </div>
  <div class="keyboard-frame"><div class="keyboard" id="keyboard"></div></div>
  <div class="drum-row" id="drums">${DRUMS.map(drum => '<button type="button" class="drum" data-drum="' + drum.voice +
    '" style="--voice:' + PALETTE[drum.voice] + '"><span class="drum-light"></span>' + text('drum' + drum.code as MessageKey) +
    (drum.keyboard === 'Space' ? '<kbd data-i18n="spaceKey"></kbd>' : '<kbd>' + drum.label + '</kbd>') + '</button>').join('')}</div>
</section>
`;

export const layout = `
<header class="app-header">
  <div class="header-inner">
    <div class="brand"><span class="brand-symbol" aria-hidden="true">∿</span><div><h1>OPLL Workbench</h1><p data-i18n="subtitle"></p></div></div>
    <div class="header-actions">
      <span class="status"><span id="audio-dot"></span><span id="audio-status" role="status"></span></span>
      <button type="button" class="primary" id="audio-start" data-i18n="enableAudio"></button>
    </div>
  </div>
</header>
<main>
  <section class="transport panel" data-i18n-label="chipAndMode">
    <div class="transport-left">
      <div class="setting"><span class="setting-label" data-i18n="chip"></span><div class="segments" id="chip-choices" data-i18n-label="chip">
        <button type="button" data-chip="YM2413" aria-pressed="true">YM2413</button><button type="button" data-chip="VRC7" aria-pressed="false">VRC7</button>
      </div></div>
      <div class="setting"><span class="setting-label" data-i18n="mode"></span><div class="segments" id="mode-choices" data-i18n-label="playMode">
        <button type="button" data-mode="melody" aria-pressed="true" data-i18n="melody"></button><button type="button" data-mode="rhythm" aria-pressed="false" data-i18n="rhythm"></button>
      </div></div>
      <div class="setting"><label class="setting-label" for="gain" data-i18n="masterVolume"></label><div class="gain-control"><input id="gain" type="range" min="0" max="${MASTER_VOLUME_MAX}" value="100"><output id="gain-val">100%</output></div></div>
    </div>
    <details class="settings">
      <summary data-i18n="settings"></summary>
      <div class="settings-popover">
        <label for="app-language" data-i18n="language"></label>
        <select id="app-language"><option value="en" lang="en">English</option><option value="zh-CN" lang="zh-CN">简体中文</option></select>
        <label for="a4" data-i18n="tuneA4"></label>
        <input id="a4" class="number" type="number" min="${A4_MIN}" max="${A4_MAX}" step="any">
        <label for="scope-window" data-i18n="scopeWindow"></label>
        <input id="scope-window" class="number" type="number" min="${SCOPE_MIN_MS}" max="${SCOPE_MAX_MS}" step="any">
        <label for="envelope-gate" data-i18n="previewGate"></label>
        <input id="envelope-gate" class="number" type="number" min="1" max="${ENVELOPE_HOLD_MAX_MS}" step="1">
        <label for="patch-view" data-i18n="operatorView"></label>
        <select id="patch-view"><option value="channel" data-i18n="followChannel"></option><option value="custom" data-i18n="editCustom"></option></select>
        <div class="chip-clock-settings">
          <label for="clock" data-i18n="chipClock"></label>
          <input id="clock" class="number" type="number" min="100000" max="10000000" step="1" value="3579545">
          <div class="clock-readout"><span id="native-rate">49.716 kHz</span> ${text('chipRate')}</div>
          <div class="clock-readout" data-i18n="audioRate"></div>
        </div>
      </div>
    </details>
  </section>
  <div class="workspace-layout">
  <div class="workspace">
    <section class="panel synth" tabindex="0" data-i18n-label="synth" id="synth">
      <div class="panel-heading"><div><h2 data-i18n="synth"></h2><p id="selected-summary"></p></div><button type="button" id="reset" class="quiet" data-i18n="resetChip"></button></div>
      <div class="channel-select" id="channel-select" data-i18n-label="selectedChannel"></div>
      <div class="channel-controls">${topFields}</div>
      <div class="patch-heading">
        <h3><span id="patch-name"></span> <span class="patch-id" id="patch-source"></span></h3>
      </div>
      <p class="envelope-limit" id="envelope-limit" data-i18n="envelopeLimited" hidden></p>
      <div class="shared-fields">${sharedFields}
        <label class="envelope-axis" for="envelope-axis">${text('envelopeAxis')} <input id="envelope-axis" class="number" type="number" min="1" max="${ENVELOPE_AXIS_MAX_MS}" step="1"></label>
      </div>
      <div class="operators" id="operators">${operator(1, 'carrier')}${operator(0, 'modulator')}</div>
    </section>
    <div class="monitor-stack">
      <section class="panel monitors" tabindex="0" data-i18n-label="scopes" id="monitors">
        <div class="panel-heading"><div><h2 data-i18n="scopes"></h2><p id="scope-summary"></p></div><span class="timebase" id="scope-timebase"></span></div>
        <div class="scope-grid" id="scopes">${scopeMarkup}</div>
      </section>
      <section class="panel player" data-i18n-label="vgm">
        <div class="panel-heading"><div><h2 data-i18n="vgm"></h2><p id="song-name"></p></div><label for="file" class="quiet file-label" data-i18n="openFile"></label>
          <input type="file" class="visually-hidden" id="file" accept=".vgm,.vgz"></div>
        <div class="play-time"><span id="elapsed">0:00</span><progress id="position" value="0" max="1" data-i18n-label="progress"></progress><span id="duration">0:00</span></div>
        <div class="player-actions"><button type="button" id="play" class="primary" disabled></button><button type="button" id="stop" data-i18n="stop" disabled></button>
          <label class="check-control"><input type="checkbox" id="loop" disabled>${text('loop')}</label>
          <button type="button" class="quiet demo" id="demo" data-i18n="loadDemo"></button></div>
        <p id="song-status" role="status"></p>
      </section>
    </div>
    ${performanceMarkup}
  </div>
  <section class="panel registers" id="registers" data-i18n-label="registers">
    <div class="panel-heading"><div><h2 data-i18n="registers"></h2><p data-i18n="registerCaption"></p></div>
      <div class="register-actions">
        <form class="raw-editor" id="raw-editor"><label for="raw-value" id="raw-address">0x00</label>
          <input id="raw-value" class="number hex-input" maxlength="2" value="21" data-i18n-label="registerByte" pattern="[0-9a-fA-F]{1,2}" required>
          <button type="submit" class="quiet" data-i18n="write"></button></form>
        <label for="register-import" class="quiet file-label" data-i18n="importRegisters"></label>
        <input type="file" class="visually-hidden" id="register-import" accept=".json">
        <button type="button" class="quiet" id="register-export" data-i18n="exportRegisters"></button>
      </div>
    </div>
    <p id="register-file-status" role="status" hidden></p>
    <div class="register-grid">${registerMarkup}</div>
  </section>
  </div>
  <p class="notification" id="notice" role="status" hidden></p>
</main>
`;

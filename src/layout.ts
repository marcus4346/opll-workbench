import { DRUMS, hex, PALETTE, VOICES } from './opll.ts';
import { BULK_LABELS, FIELDS, OP_FIELDS, isBulkField, type Field } from './fields.ts';

export const fieldMarkup = (field: Field, operator?: number) => {
  const id = 'field-' + field.key + (operator === undefined ? '' : '-' + operator);
  const key = field.key;
  const label = '<label class="field-label" tabindex="0" for="' + id + '">' + field.label +
    '<span class="field-tip" role="tooltip"></span></label>';
  const badge = '<span class="key-hint"></span>';
  let widget = '';
  if (field.style === 'range') {
    widget = key === 'FB'
      ? '<input id="' + id + '" class="number" type="number" min="0" max="7" step="1" value="0">'
      : '<input aria-label="' + field.label + ' 滑块" type="range" min="0" max="' + field.max + '" step="1" value="0">' +
        '<input id="' + id + '" class="number" type="number" min="0" max="' + field.max + '" step="1" value="0">';
  } else if (field.style === 'select') {
    widget = '<select id="' + id + '"></select>';
  } else if (field.style === 'segments') {
    widget = '<div id="' + id + '" class="segments field-segments" role="group" aria-label="' + field.label + '">' +
      Array.from({ length: field.max + 1 }, (_, index) =>
        '<button type="button" aria-pressed="false" data-value="' + index + '">' + (field.options?.[index] ?? index) + '</button>').join('') +
      '</div>';
  } else {
    widget = '<button type="button" id="' + id + '" class="switch" role="switch" aria-checked="false" aria-label="' +
      field.label + '"><span></span></button>';
  }
  const bulk = isBulkField(key) ? '<button type="button" class="apply-all" data-apply-all="' + key +
    '" aria-label="将' + BULK_LABELS[key] + '应用到全部" title="将' + BULK_LABELS[key] + '应用到全部">全部</button>' : '';
  return '<div class="field field-' + key.toLowerCase() + '" data-field="' + key +
    (operator === undefined ? '' : '" data-operator="' + operator) + '">' + label + badge +
    '<div class="widget">' + widget + '</div>' + bulk + '</div>';
};

const topFields = FIELDS.slice(0, 6).map(field => fieldMarkup(field)).join('');
const sharedFields = FIELDS.slice(6).map(field => fieldMarkup(field)).join('');
const operator = (index: number, title: string, name: string) =>
  '<section class="operator" data-op-panel="' + index + '">' +
  '<div class="op-heading"><button type="button" class="op-select" data-select-op="' + index + '" aria-pressed="' + (index === 0) +
  '"><span class="op-dot"></span>' + title + '</button><span>' + name + '</span></div>' +
  '<div class="adsr"><canvas data-adsr="' + index + '" aria-label="' + title + '包络图"></canvas></div>' +
  '<div class="adsr-label"><span>衰减 127 → 0</span><span data-eg="' + index + '">松键</span></div>' +
  '<div class="envelope-fields">' + OP_FIELDS.slice(0, 4).map(field => fieldMarkup(field, index)).join('') + '</div>' +
  '<div class="op-options">' + OP_FIELDS.slice(4, 7).map(field => fieldMarkup(field, index)).join('') + '</div>' +
  '<div class="op-switches">' + OP_FIELDS.slice(7).map(field => fieldMarkup(field, index)).join('') + '</div></section>';

const scopeMarkup = Array.from({ length: VOICES }, (_, voice) =>
  '<button type="button" class="scope-tile" aria-pressed="false" data-voice="' + voice + '" style="--voice:' + PALETTE[voice] + '">' +
  '<span class="scope-label"><span>' + (voice < 9 ? 'CH ' + String(voice + 1).padStart(2, '0') : DRUMS[voice - 9].name) +
  '</span><span class="scope-instrument"></span><span class="scope-value"></span></span><canvas aria-hidden="true"></canvas></button>').join('');

const registerMarkup = [
  ['音色与模式', 0x00], ['F-Number 低位', 0x10], ['音高与按键', 0x20], ['乐器与衰减', 0x30],
].map(([label, initial]) =>
  '<section class="reg-bank"><h3>' + label + '</h3><div class="reg-row reg-header"><span>地址</span>' +
  Array.from({ length: 8 }, (_, index) => '<span>' + (7 - index) + '</span>').join('') + '<span>HEX</span></div>' +
  Array.from({ length: 16 }, (_, index) => {
    const address = Number(initial) + index;
    return '<div class="reg-row" data-register="' + address + '"><button type="button" class="reg-address" data-select-register="' +
      address + '">' + hex(address) + '</button>' +
      Array.from({ length: 8 }, (_, bit) => '<button type="button" class="bit" data-bit="' + (7 - bit) + '">0</button>').join('') +
      '<span class="reg-value">00</span></div>';
  }).join('') + '</section>').join('');

const performanceMarkup = `
<section class="panel performance" tabindex="0" aria-label="演奏区" id="performance">
  <div class="panel-heading"><div><h2>演奏区</h2><p>左 Shift · F3 &nbsp; V · C4 &nbsp; 右 Shift · C5</p></div></div>
  <div class="keyboard-frame"><div class="keyboard" id="keyboard"></div></div>
  <div class="drum-row" id="drums">${DRUMS.map(drum => '<button type="button" class="drum" data-drum="' + drum.voice +
    '" style="--voice:' + PALETTE[drum.voice] + '"><span class="drum-light"></span><span>' + drum.name +
    '</span><kbd>' + drum.label + '</kbd></button>').join('')}</div>
</section>
`;

export const layout = `
<header class="app-header">
  <div class="header-inner">
    <div class="brand"><span class="brand-symbol" aria-hidden="true">∿</span><div><h1>OPLL Workbench</h1><p>YM2413 / VRC7 寄存器与音色工作台</p></div></div>
    <div class="header-actions">
      <span class="status"><span id="audio-dot"></span><span id="audio-status" role="status">音频待启用</span></span>
      <button type="button" class="primary" id="audio-start">启用音频</button>
    </div>
  </div>
</header>
<main>
  <section class="transport panel" aria-label="芯片与播放设置">
    <div class="transport-left">
      <div class="setting"><span class="setting-label">芯片</span><div class="segments" id="chip-choices" aria-label="芯片">
        <button type="button" data-chip="YM2413" aria-pressed="true">YM2413</button><button type="button" data-chip="VRC7" aria-pressed="false">VRC7</button>
      </div></div>
      <div class="setting"><span class="setting-label">模式</span><div class="segments" id="mode-choices" aria-label="演奏模式">
        <button type="button" data-mode="melody" aria-pressed="true">旋律</button><button type="button" data-mode="rhythm" aria-pressed="false">节奏</button>
      </div></div>
      <div class="setting"><label class="setting-label" for="gain">监听</label><div class="gain-control"><input id="gain" type="range" min="0" max="100" value="64"><output id="gain-val">64%</output></div></div>
    </div>
    <details class="settings">
      <summary>时钟设置</summary>
      <div class="settings-popover">
        <label class="setting-label" for="clock">芯片主时钟（Hz）</label>
        <input id="clock" class="number clock-input" type="number" min="100000" max="10000000" step="1" value="3579545">
        <div class="clock-readout"><span id="native-rate">49.716 kHz</span> 芯片更新率</div>
        <div class="clock-readout">44.1 kHz 音频输出</div>
        <div class="setting"><span class="setting-label">界面刷新</span><div class="segments" aria-label="界面刷新">
          <button type="button" data-refresh="60" aria-pressed="true">NTSC · 60</button><button type="button" data-refresh="50" aria-pressed="false">PAL · 50</button>
        </div></div>
        <label class="check-control"><input id="align" type="checkbox">手动写入对齐 VBlank</label>
      </div>
    </details>
  </section>
  <div class="workspace">
    <section class="panel synth" tabindex="0" aria-label="音色与通道" id="synth">
      <div class="panel-heading"><div><h2>音色与通道</h2><p id="selected-summary">CH 01 · 自定义音色</p></div><button type="button" id="reset" class="quiet">重置芯片</button></div>
      <div class="channel-select" id="channel-select" aria-label="当前通道"></div>
      <div class="channel-controls">${topFields}</div>
      <div class="patch-heading"><h3>自定义音色 <span class="patch-id">0x00–0x07</span></h3><label for="envelope-gate">预览按住 <select id="envelope-gate">
        <option value="160">160 ms</option><option value="350" selected>350 ms</option><option value="700">700 ms</option>
      </select></label></div>
      <div class="shared-fields">${sharedFields}</div>
      <div class="operators">${operator(1, '载波', 'CARRIER')}${operator(0, '调制器', 'MODULATOR')}</div>
    </section>
    <div class="monitor-stack">
      <section class="panel monitors" tabindex="0" aria-label="实时示波器" id="monitors">
        <div class="panel-heading"><div><h2>实时示波器</h2><p id="scope-summary">9 路旋律</p></div><span class="timebase">11.6 ms</span></div>
        <div class="scope-grid" id="scopes">${scopeMarkup}</div>
      </section>
      <section class="panel player" aria-label="VGM 播放">
        <div class="panel-heading"><div><h2>VGM 播放</h2><p id="song-name">导入 .vgm 或 .vgz</p></div><label for="file" class="quiet file-label">打开文件</label>
          <input type="file" class="visually-hidden" id="file" accept=".vgm,.vgz,application/gzip"></div>
        <div class="play-time"><span id="elapsed">0:00</span><progress id="position" value="0" max="1" aria-label="播放进度"></progress><span id="duration">0:00</span></div>
        <div class="player-actions"><button type="button" id="play" class="primary" disabled>播放</button><button type="button" id="stop" disabled>停止</button>
          <label class="check-control"><input type="checkbox" id="loop" disabled>循环</label>
          <button type="button" class="quiet demo" id="demo">载入示例</button></div>
        <p id="song-status" role="status"></p>
      </section>
    </div>
  </div>
  ${performanceMarkup}
  <section class="panel registers" id="registers" aria-label="寄存器位图">
    <div class="panel-heading"><div><h2>寄存器位图</h2><p>64 个地址 · 二进制 · 最后写入值</p></div>
      <div class="register-actions">
        <form class="raw-editor" id="raw-editor"><label for="raw-value" id="raw-address">0x00</label>
          <input id="raw-value" class="number hex-input" maxlength="2" value="21" aria-label="十六进制寄存器数据" pattern="[0-9a-fA-F]{1,2}" required>
          <button type="submit" class="quiet">写入</button></form>
        <label for="register-import" class="quiet file-label">导入寄存器</label>
        <input type="file" class="visually-hidden" id="register-import" accept=".json,application/json">
        <button type="button" class="quiet" id="register-export">导出寄存器</button>
      </div>
    </div>
    <p id="register-file-status" role="status" hidden></p>
    <div class="register-grid">${registerMarkup}</div>
  </section>
  <p class="notification" id="notice" role="status" hidden></p>
</main>
`;

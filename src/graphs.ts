import { PALETTE } from './opll.ts';
import { SCOPE_HISTORY, SCOPE_LENGTH, type Snapshot } from './engine.ts';
import { alignScope, scopeReference, scopeSample } from './scope-align.ts';

function prepare(canvas: HTMLCanvasElement, rows: number, columns: number) {
  const cssWidth = canvas.clientWidth;
  const cssHeight = canvas.clientHeight;
  if (!cssWidth || !cssHeight) return;
  const dpr = Math.min(window.devicePixelRatio, 2);
  const width = Math.round(cssWidth * dpr);
  const height = Math.round(cssHeight * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  ctx.strokeStyle = '#263b3c';
  ctx.lineWidth = 0.65;
  ctx.beginPath();
  for (let col = 1; col < columns; col++) {
    const x = col * cssWidth / columns;
    ctx.moveTo(x, 0); ctx.lineTo(x, cssHeight);
  }
  for (let row = 1; row < rows; row++) {
    const y = row * cssHeight / rows;
    ctx.moveTo(0, y); ctx.lineTo(cssWidth, y);
  }
  ctx.stroke();
  return { ctx, width: cssWidth, height: cssHeight };
}

interface ScopeView {
  history: Float32Array;
  reference?: Float32Array;
  snapshot?: Snapshot;
  epoch: number;
  samples: Float32Array;
  triggered: boolean;
}
const scopeViews = new WeakMap<HTMLCanvasElement, ScopeView>();

function updateScope(canvas: HTMLCanvasElement, state: Snapshot, voice: number) {
  let view = scopeViews.get(canvas);
  if (!view) {
    view = { history: new Float32Array(SCOPE_HISTORY), samples: new Float32Array(SCOPE_LENGTH), epoch: -1, triggered: false };
    scopeViews.set(canvas, view);
  }
  if (view.snapshot === state) return view;
  if (view.epoch !== state.scopeEpoch) view.reference = undefined;
  view.epoch = state.scopeEpoch;
  view.snapshot = state;
  const count = Math.max(SCOPE_LENGTH, state.scopeFrames);
  const offset = voice * SCOPE_HISTORY;
  const oldest = (state.scopeCursor - count + SCOPE_HISTORY) % SCOPE_HISTORY;
  for (let i = 0; i < count; i++) {
    view.history[i] = state.scope[offset + ((oldest + i) % SCOPE_HISTORY)];
  }
  const history = view.history.subarray(0, count);
  const alignment = alignScope(history, view.reference);
  view.reference = alignment.triggered ? scopeReference(history, alignment) : undefined;
  view.triggered = alignment.triggered;
  for (let i = 0; i < SCOPE_LENGTH; i++) {
    view.samples[i] = scopeSample(history, alignment.start + i) - alignment.level;
  }
  return view;
}

export function drawScope(canvas: HTMLCanvasElement, state: Snapshot, voice: number) {
  const graph = prepare(canvas, 4, 8);
  if (!graph) return;
  const { ctx, width, height } = graph;
  const { samples, triggered } = updateScope(canvas, state, voice);
  let peak = 0;
  for (let index = 0; index < SCOPE_LENGTH; index++) {
    peak = Math.max(peak, Math.abs(samples[index]));
  }
  const factor = height * 0.43 / Math.max(0.13, peak);
  ctx.lineWidth = 1.15;
  ctx.strokeStyle = PALETTE[voice];
  ctx.globalAlpha = peak > 0.001 ? 0.98 : 0.43;
  ctx.beginPath();
  for (let index = 0; index < SCOPE_LENGTH; index++) {
    const value = samples[index];
    const x = (index * width) / (SCOPE_LENGTH - 1);
    const y = height / 2 - value * factor;
    if (index === 0) ctx.moveTo(x, y);
    else {
      if (triggered && index === SCOPE_LENGTH / 2) ctx.lineTo(width / 2, height / 2);
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
}

export function drawEnvelope(canvas: HTMLCanvasElement, values: Uint8Array | undefined, gate: number, operator: number) {
  const graph = prepare(canvas, 4, 8);
  if (!graph || !values?.length) return;
  const { ctx, width, height } = graph;
  const releaseX = width * gate / values.length;
  ctx.strokeStyle = '#778c8c';
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.moveTo(releaseX, 0); ctx.lineTo(releaseX, height);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  for (let index = 0; index < values.length; index++) {
    const x = width * index / (values.length - 1);
    const y = 4 + values[index] / 127 * (height - 8);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  const color = operator === 0 ? '#81e4bc' : '#80bdf9';
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.lineTo(width, height); ctx.lineTo(0, height); ctx.closePath();
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, color + '34');
  shade.addColorStop(1, color + '03');
  ctx.fillStyle = shade;
  ctx.fill();
}

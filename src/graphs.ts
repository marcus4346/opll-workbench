import { PALETTE } from './opll.ts';
import type { Snapshot } from './engine.ts';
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

function plotExtrema(values: Float32Array | Uint8Array, last: number, stride: number, point: (index: number) => void) {
  for (let start = 1; start < last; start += stride) {
    let low = start;
    let high = start;
    const end = Math.min(last, start + stride);
    for (let index = start + 1; index < end; index++) {
      if (values[index] < values[low]) low = index;
      if (values[index] > values[high]) high = index;
    }
    point(Math.min(low, high));
    if (low !== high) point(Math.max(low, high));
  }
  point(last);
}

function updateScope(canvas: HTMLCanvasElement, state: Snapshot, voice: number) {
  let view = scopeViews.get(canvas);
  const length = state.scopeLength;
  const historyLength = length * 2;
  if (!view || view.samples.length !== length) {
    view = { history: new Float32Array(historyLength), samples: new Float32Array(length), epoch: -1, triggered: false };
    scopeViews.set(canvas, view);
  }
  if (view.snapshot === state) return view;
  if (view.epoch !== state.scopeEpoch) view.reference = undefined;
  view.epoch = state.scopeEpoch;
  view.snapshot = state;
  const count = Math.max(length, state.scopeFrames);
  const offset = voice * historyLength;
  const oldest = (state.scopeCursor - count + historyLength) % historyLength;
  for (let i = 0; i < count; i++) {
    view.history[i] = state.scope[offset + ((oldest + i) % historyLength)];
  }
  const history = view.history.subarray(0, count);
  const alignment = alignScope(history, view.reference, length);
  view.reference = alignment.triggered ? scopeReference(history, alignment, length) : undefined;
  view.triggered = alignment.triggered;
  for (let i = 0; i < length; i++) {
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
  const last = samples.length - 1;
  for (let index = 0; index <= last; index++) {
    peak = Math.max(peak, Math.abs(samples[index]));
  }
  const factor = height * 0.43 / Math.max(0.13, peak);
  ctx.lineWidth = 1.15;
  ctx.strokeStyle = PALETTE[voice];
  ctx.globalAlpha = peak > 0.001 ? 0.98 : 0.43;
  ctx.beginPath();
  let centerPending = triggered;
  const drawPoint = (index: number) => {
    if (centerPending && index >= last / 2) {
      ctx.lineTo(width / 2, height / 2);
      centerPending = false;
    }
    ctx.lineTo(index * width / last, height / 2 - samples[index] * factor);
  };
  const stride = Math.max(1, Math.ceil(samples.length / 600));
  ctx.moveTo(0, height / 2 - samples[0] * factor);
  plotExtrema(samples, last, stride, drawPoint);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

export function drawEnvelope(canvas: HTMLCanvasElement, values: Uint8Array | undefined, gate: number, axis: number, operator: number) {
  const graph = prepare(canvas, 4, 8);
  if (!graph || !values?.length) return;
  const { ctx, width, height } = graph;
  if (gate <= axis) {
    const releaseX = Math.min(width - 0.5, width * gate / axis);
    ctx.strokeStyle = '#778c8c';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(releaseX, 0); ctx.lineTo(releaseX, height);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const last = Math.min(axis, values.length - 1);
  const x = (index: number) => width * index / axis;
  const y = (index: number) => 4 + values[index] / 127 * (height - 8);
  ctx.beginPath();
  ctx.moveTo(0, y(0));
  plotExtrema(values, last, Math.max(1, Math.ceil(last / width)), index => ctx.lineTo(x(index), y(index)));
  const color = operator === 0 ? '#81e4bc' : '#80bdf9';
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.lineTo(x(last), height); ctx.lineTo(0, height); ctx.closePath();
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, color + '34');
  shade.addColorStop(1, color + '03');
  ctx.fillStyle = shade;
  ctx.fill();
}

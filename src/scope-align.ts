import { SCOPE_LENGTH } from './engine.ts';

const WINDOW_MIDDLE = (SCOPE_LENGTH - 1) / 2;
const REFERENCE_SIZE = 48;
const REFERENCE_STEP = (SCOPE_LENGTH - 1) / (REFERENCE_SIZE - 1);

export interface ScopeAlignment {
  start: number;
  level: number;
  triggered: boolean;
}

export function scopeSample(samples: Float32Array, index: number) {
  const left = Math.floor(index);
  const fraction = index - left;
  return samples[left] + fraction * ((samples[left + 1] ?? samples[left]) - samples[left]);
}

export function scopeReference(samples: Float32Array, alignment: ScopeAlignment) {
  return Float32Array.from({ length: REFERENCE_SIZE }, (_, index) =>
    scopeSample(samples, alignment.start + index * REFERENCE_STEP) - alignment.level);
}

export function alignScope(samples: Float32Array, previous?: Float32Array): ScopeAlignment {
  const newest = Math.max(0, samples.length - SCOPE_LENGTH);
  let total = 0;
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const sample of samples) {
    total += sample;
    minimum = Math.min(minimum, sample);
    maximum = Math.max(maximum, sample);
  }
  const level = total / samples.length;
  const fallback = { start: newest, level, triggered: false };
  const range = maximum - minimum;
  if (range < 0.001 || !newest) return fallback;

  const referenceEnergy = previous?.reduce((sum, sample) => sum + sample * sample, 0) ?? 0;
  const reference = referenceEnergy > 1e-6 ? previous : undefined;
  let bestScore = -Infinity;
  let bestMatch = 0;
  let bestStart = newest;

  // A candidate must have room for a full, centered 512-sample window.
  for (let index = Math.floor(WINDOW_MIDDLE); index < samples.length - Math.floor(WINDOW_MIDDLE) - 1; index++) {
    const left = samples[index];
    const right = samples[index + 1];
    const slope = right - left;
    if (left > level || right <= level || slope < range * 0.004) continue;
    const start = index + (level - left) / slope - WINDOW_MIDDLE;
    if (start < 0 || start > newest) continue;

    let match = slope / range;
    if (reference) {
      let dot = 0;
      let energy = 0;
      for (let tap = 0; tap < reference.length; tap++) {
        const value = scopeSample(samples, start + tap * REFERENCE_STEP) - level;
        dot += value * reference[tap];
        energy += value * value;
      }
      match = energy > 1e-6 ? dot / Math.sqrt(energy * referenceEnergy) : 0;
    }
    // Equivalent repetitions of a waveform favor the most recent data.
    const score = match - 0.025 * (newest - start) / newest;
    if (score > bestScore) {
      bestScore = score;
      bestMatch = match;
      bestStart = start;
    }
  }
  return bestScore === -Infinity || (reference && bestMatch < 0.65)
    ? fallback
    : { start: bestStart, level, triggered: true };
}

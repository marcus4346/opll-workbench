import { DEFAULT_SCOPE_SAMPLES } from './preferences.ts';

const REFERENCE_SIZE = 48;
const MAX_COMPARISONS = 128;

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

export function scopeReference(samples: Float32Array, alignment: ScopeAlignment, length = DEFAULT_SCOPE_SAMPLES) {
  const step = (length - 1) / (REFERENCE_SIZE - 1);
  return Float32Array.from({ length: REFERENCE_SIZE }, (_, index) =>
    scopeSample(samples, alignment.start + index * step) - alignment.level);
}

export function alignScope(samples: Float32Array, previous?: Float32Array, length = DEFAULT_SCOPE_SAMPLES): ScopeAlignment {
  const middle = (length - 1) / 2;
  const newest = Math.max(0, samples.length - length);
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
  const minimumSlope = range * 0.004 * Math.min(1, DEFAULT_SCOPE_SAMPLES / length);

  const candidates: { start: number; slope: number }[] = [];
  for (let index = Math.floor(middle); index < samples.length - Math.floor(middle) - 1; index++) {
    const left = samples[index];
    const right = samples[index + 1];
    const slope = right - left;
    if (left > level || right <= level || slope < minimumSlope) continue;
    const start = index + (level - left) / slope - middle;
    if (start < 0 || start > newest) continue;
    candidates.push({ start, slope });
  }

  // Sample dense groups of crossings evenly to bound the cost for wide, noisy traces.
  const stride = reference ? Math.max(1, Math.ceil(candidates.length / MAX_COMPARISONS)) : 1;
  const step = (length - 1) / (REFERENCE_SIZE - 1);
  for (let index = candidates.length - 1; index >= 0; index -= stride) {
    const { start, slope } = candidates[index];
    let match = slope / range;
    if (reference) {
      let dot = 0;
      let energy = 0;
      for (let tap = 0; tap < reference.length; tap++) {
        const value = scopeSample(samples, start + tap * step) - level;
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

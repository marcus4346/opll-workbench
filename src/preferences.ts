import { AUDIO_RATE, DEFAULT_A4, DEFAULT_KEYBOARD_DEGREE, MAX_KEYBOARD_DEGREE, VOICE_MASKS, type DisabledVoices } from './opll.ts';
import { ENVELOPE_HOLD_MAX_MS } from './envelope.ts';

export type Language = 'en' | 'zh-CN';
export type PatchView = 'channel' | 'custom';

export interface Preferences {
  gain: number;
  a4: number;
  scopeMs: number;
  patchView: PatchView;
  language: Language;
  envelopeHoldMs: number;
  keyboardDegree: number;
  disabledVoices: DisabledVoices;
}

export const A4_MIN = 300;
export const A4_MAX = 600;
export const SCOPE_MIN_MS = 2;
export const SCOPE_MAX_MS = 100;
export const DEFAULT_SCOPE_SAMPLES = 512;
export const MASTER_VOLUME_MAX = 200;

export const DEFAULT_PREFERENCES: Readonly<Preferences> = {
  gain: 100, a4: DEFAULT_A4, scopeMs: 11.6, patchView: 'channel', language: 'en', envelopeHoldMs: 350,
  keyboardDegree: DEFAULT_KEYBOARD_DEGREE, disabledVoices: { YM2413: 0, VRC7: 0 },
};

const KEY = 'opll-workbench/preferences-v1';

export function scopeSamples(ms: number) {
  // 11.6 ms is the displayed value of the original 512-sample window.
  return ms === DEFAULT_PREFERENCES.scopeMs ? DEFAULT_SCOPE_SAMPLES : Math.round(ms * AUDIO_RATE / 1000);
}

export function loadPreferences(storage: Pick<Storage, 'getItem'>): Preferences {
  const defaults = { ...DEFAULT_PREFERENCES };
  try {
    const saved: Partial<Preferences> | null = JSON.parse(storage.getItem(KEY) ?? 'null');
    if (!saved) return defaults;
    const { gain, a4, scopeMs, patchView, language, envelopeHoldMs, keyboardDegree, disabledVoices } = saved;
    const validMask = (mask: unknown, maximum: number) =>
      typeof mask === 'number' && Number.isInteger(mask) && mask >= 0 && mask <= maximum ? mask : 0;
    return {
      gain: typeof gain === 'number' && gain >= 0 && gain <= MASTER_VOLUME_MAX ? gain : defaults.gain,
      a4: typeof a4 === 'number' && a4 >= A4_MIN && a4 <= A4_MAX ? a4 : defaults.a4,
      scopeMs: typeof scopeMs === 'number' && scopeMs >= SCOPE_MIN_MS && scopeMs <= SCOPE_MAX_MS ? scopeMs : defaults.scopeMs,
      patchView: patchView === 'custom' ? patchView : defaults.patchView,
      language: language === 'zh-CN' ? language : defaults.language,
      envelopeHoldMs: typeof envelopeHoldMs === 'number' && Number.isInteger(envelopeHoldMs) &&
        envelopeHoldMs >= 1 && envelopeHoldMs <= ENVELOPE_HOLD_MAX_MS ? envelopeHoldMs : defaults.envelopeHoldMs,
      keyboardDegree: typeof keyboardDegree === 'number' && Number.isInteger(keyboardDegree) &&
        keyboardDegree >= 0 && keyboardDegree <= MAX_KEYBOARD_DEGREE ? keyboardDegree : defaults.keyboardDegree,
      disabledVoices: {
        YM2413: validMask(disabledVoices?.YM2413, VOICE_MASKS.YM2413),
        VRC7: validMask(disabledVoices?.VRC7, VOICE_MASKS.VRC7),
      },
    };
  } catch {
    return defaults;
  }
}

export function savePreferences(storage: Pick<Storage, 'setItem'>, preferences: Preferences) {
  storage.setItem(KEY, JSON.stringify(preferences));
}

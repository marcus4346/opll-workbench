import { en, instrumentsEn } from './locales/en.ts';
import { zh, instrumentsZh } from './locales/zh-CN.ts';
import { WorkbenchError, type MessageKey, type MessageValues } from './messages.ts';
import type { Chip } from './opll.ts';
import type { Language } from './preferences.ts';

let language: Language = 'en';

export function translate(key: MessageKey, values?: MessageValues) {
  const text = (language === 'en' ? en : zh)[key];
  return values ? text.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? '')) : text;
}

export function errorText(error: unknown) {
  if (error instanceof WorkbenchError) return translate(error.key, error.values);
  return error instanceof Error ? error.message : String(error);
}

export function instrumentName(chip: Chip, number: number) {
  return (language === 'en' ? instrumentsEn : instrumentsZh)[chip][number];
}

export function localize(next: Language) {
  language = next;
  document.documentElement.lang = next;
  document.querySelector<HTMLMetaElement>('meta[name="description"]')?.setAttribute('content', translate('subtitle'));
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach(element => {
    element.textContent = translate(element.dataset.i18n as MessageKey);
  });
  document.querySelectorAll<HTMLElement>('[data-i18n-label]').forEach(element => {
    element.setAttribute('aria-label', translate(element.dataset.i18nLabel as MessageKey));
  });
  document.querySelectorAll<HTMLElement>('[data-i18n-slider]').forEach(element => {
    element.setAttribute('aria-label', translate('slider', { name: translate(element.dataset.i18nSlider as MessageKey) }));
  });
}

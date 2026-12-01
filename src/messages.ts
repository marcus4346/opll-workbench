import type { en } from './locales/en.ts';

export type MessageKey = keyof typeof en;
export type MessageValues = Readonly<Record<string, string | number>>;

export class WorkbenchError extends Error {
  readonly key: MessageKey;
  readonly values?: MessageValues;

  constructor(key: MessageKey, values?: MessageValues) {
    super(key);
    this.key = key;
    this.values = values;
  }
}

import { defineConfig } from 'vite';
import { readOpllPresets } from './scripts/read-opll-presets.mjs';

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  define: { __EMU2413_PRESETS__: JSON.stringify(readOpllPresets()) },
});

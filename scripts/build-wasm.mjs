import { spawnSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sdk = process.argv[2] || process.env.WASI_SDK_PATH;
if (!sdk) {
  console.error('Usage: node scripts/build-wasm.mjs <WASI SDK folder>');
  process.exit(1);
}
const exports = ['new', 'delete', 'write', 'buffer', 'render', 'envelope'];
const compiler = join(sdk, 'bin', process.platform === 'win32' ? 'clang.exe' : 'clang');
const result = spawnSync(compiler, [
  '--target=wasm32-wasi', '-O3', '-DNDEBUG', '-mexec-model=reactor',
  'native/bridge.c', 'emu2413/emu2413.c',
  ...exports.map(name => '-Wl,--export=workbench_' + name),
  '-Wl,--strip-all', '-o', 'public/emu2413.wasm',
], { cwd: root, stdio: 'inherit' });
if (result.error) console.error(result.error.message);
if (result.status === 0) copyFileSync(join(root, 'emu2413', 'LICENSE'), join(root, 'public', 'emu2413-LICENSE.txt'));
process.exit(result.status ?? 1);

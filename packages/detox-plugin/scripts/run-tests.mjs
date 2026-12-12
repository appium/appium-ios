/* eslint-disable no-console */
// Runs the compiled unit specs; fails when there are none, since `node --test` passes an empty run (the package was not built).
import {spawnSync} from 'node:child_process';
import {glob} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const specs = [];
for await (const file of glob('build/test/unit/**/*.spec.js', {cwd: root})) {
  specs.push(file);
}
if (specs.length === 0) {
  console.error('No compiled specs in build/test/unit: run `npm run build` first');
  process.exit(1);
}
const {status} = spawnSync(
  process.execPath,
  ['--enable-source-maps', '--test', '--test-timeout=60000', ...specs.sort()],
  {cwd: root, stdio: 'inherit'},
);
process.exit(status ?? 1);

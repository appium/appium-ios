// Downloads the pinned `detox` npm tarball and keeps its prebuilt iOS framework (repacked as a zip,
// so the plugin can extract it with Node alone; bzip2 needs `tar` here) and license.
import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {zip} from 'appium/support.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'vendor');
const {config} = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = config.detoxVersion;
const metaPath = path.join(vendor, 'detox-framework.json');

const complete = ['detox-framework.json', 'Detox-ios-framework.zip', 'LICENSE.detox'].every((f) =>
  existsSync(path.join(vendor, f)),
);
if (complete && JSON.parse(readFileSync(metaPath, 'utf8')).version === version) {
  process.stdout.write(`Detox ${version} framework is already in ${vendor}` + '\n');
  process.exit(0);
}

const work = mkdtempSync(path.join(tmpdir(), 'detox-fetch-'));
try {
  execFileSync('npm', ['pack', `detox@${version}`, '--pack-destination', work, '--ignore-scripts', '--silent'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const tarball = path.join(work, `detox-${version}.tgz`);
  const wanted = ['package/Detox-ios-framework.tbz', 'package/LICENSE'];
  execFileSync('tar', ['-xzf', tarball, '-C', work, ...wanted]);
  const unpacked = path.join(work, 'framework');
  mkdirSync(unpacked);
  execFileSync('tar', ['-xjf', path.join(work, wanted[0]), '-C', unpacked]);
  mkdirSync(vendor, {recursive: true});
  await zip.toArchive(path.join(vendor, 'Detox-ios-framework.zip'), {cwd: unpacked, pattern: '**/*'});
  copyFileSync(path.join(work, wanted[1]), path.join(vendor, 'LICENSE.detox'));
  writeFileSync(metaPath, JSON.stringify({version}, null, 2) + '\n');
  process.stdout.write(`Fetched the Detox ${version} iOS framework into ${vendor}` + '\n');
} finally {
  rmSync(work, {recursive: true, force: true});
}

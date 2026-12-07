// Downloads the pinned `detox` npm tarball, verifies it against the pinned integrity, and keeps its prebuilt iOS framework (repacked as a zip,
// so the plugin can extract it with Node alone; bzip2 needs `tar` here) and license.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {fs, tempDir, zip} from 'appium/support.js';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'vendor');
const META_FILE = 'detox-framework.json';
const ZIP_FILE = 'Detox-ios-framework.zip';
const LICENSE_FILE = 'LICENSE.detox';

/**
 * Puts the pinned Detox iOS framework (zip), its license and a version marker into `vendor/`.
 * The tarball must match `config.detoxIntegrity`. Does nothing if a complete copy of that version is already there.
 *
 * @returns {Promise<{version: string, fetched: boolean}>}
 */
export async function fetchFramework() {
  const {config} = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const {detoxVersion: version, detoxIntegrity: integrity} = config;
  if (await isComplete(version, integrity)) {
    return {version, fetched: false};
  }

  const work = await tempDir.openDir();
  try {
    await execFileAsync('npm', [
      'pack',
      `detox@${version}`,
      '--pack-destination',
      work,
      '--ignore-scripts',
      '--silent',
    ]);
    const tarball = path.join(work, `detox-${version}.tgz`);
    await assertIntegrity(tarball, integrity);
    const frameworkTbz = 'package/Detox-ios-framework.tbz';
    const license = 'package/LICENSE';
    await execFileAsync('tar', ['-xzf', tarball, '-C', work, frameworkTbz, license]);

    const unpacked = path.join(work, 'framework');
    await fs.mkdirp(unpacked);
    await execFileAsync('tar', ['-xjf', path.join(work, frameworkTbz), '-C', unpacked]);

    await fs.mkdirp(VENDOR);
    await zip.toArchive(path.join(VENDOR, ZIP_FILE), {cwd: unpacked, pattern: '**/*'});
    await fs.copyFile(path.join(work, license), path.join(VENDOR, LICENSE_FILE));
    await fs.writeFile(path.join(VENDOR, META_FILE), JSON.stringify({version, integrity}, null, 2) + '\n');
  } finally {
    await fs.rimraf(work);
  }
  return {version, fetched: true};
}

async function isComplete(version, integrity) {
  const present = await Promise.all([META_FILE, ZIP_FILE, LICENSE_FILE].map((f) => fs.exists(path.join(VENDOR, f))));
  if (!present.every(Boolean)) {
    return false;
  }
  const meta = JSON.parse(await fs.readFile(path.join(VENDOR, META_FILE), 'utf8'));
  return meta.version === version && meta.integrity === integrity;
}

/** Compares the tarball with an npm-style `sha512-<base64>` integrity string. */
async function assertIntegrity(file, expected) {
  const actual = `sha512-${createHash('sha512')
    .update(await fs.readFile(file))
    .digest('base64')}`;
  if (actual !== expected) {
    throw new Error(
      `The detox tarball does not match the pinned integrity (config.detoxIntegrity).\n  expected ${expected}\n  actual   ${actual}`,
    );
  }
}

async function main() {
  const {version, fetched} = await fetchFramework();
  process.stdout.write(
    fetched
      ? `Fetched the Detox ${version} iOS framework into ${VENDOR}\n`
      : `Detox ${version} framework is already in ${VENDOR}\n`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await main();
  } catch (err) {
    process.stderr.write(`${err?.stack ?? err}\n`);
    process.exit(1);
  }
}

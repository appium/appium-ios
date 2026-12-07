// Downloads the pinned `detox` npm tarball, verifies it against the pinned integrity, and keeps its prebuilt iOS framework (repacked as a zip,
// so the plugin can extract it with Node alone; bzip2 needs `tar` here) and license.
import {execFile, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {fs, tempDir, zip} from 'appium/support.js';

const execFileAsync = promisify(execFile);

// The tarball is a few MB; these are generous for a slow CI runner
const NPM_VIEW_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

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
    const frameworkTbz = 'package/Detox-ios-framework.tbz';
    const license = 'package/LICENSE';
    // Nothing extracted here is used before the integrity check has passed
    const actual = await downloadAndExtract(await getTarballUrl(version), work, [frameworkTbz, license]);
    assertIntegrity(actual, integrity);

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

/** Asks npm (so its registry settings apply) where the tarball of the pinned version lives. */
async function getTarballUrl(version) {
  try {
    const {stdout} = await execFileAsync('npm', ['view', `detox@${version}`, 'dist.tarball'], {
      timeout: NPM_VIEW_TIMEOUT_MS,
    });
    return stdout.trim();
  } catch (err) {
    throw err.killed ? new Error(`'npm view' took longer than ${NPM_VIEW_TIMEOUT_MS / 1000}s`, {cause: err}) : err;
  }
}

/**
 * Streams the tarball from `url` straight into `tar`, which extracts only `members` into `dir`.
 *
 * @returns {Promise<string>} the npm-style `sha512-<base64>` integrity of the downloaded bytes
 */
async function downloadAndExtract(url, dir, members) {
  // The signal also covers reading the body, so a stalled download cannot hang the pack
  let res;
  try {
    res = await fetch(url, {signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)});
  } catch (err) {
    throw describeDownloadError(err, url);
  }
  if (!res.ok || !res.body) {
    throw new Error(`Cannot download ${url}: HTTP ${res.status}`);
  }
  const hash = createHash('sha512');
  const tar = spawn('tar', ['-xz', '-C', dir, ...members], {stdio: ['pipe', 'ignore', 'inherit']});
  const exited = new Promise((resolve, reject) => {
    tar.once('error', reject);
    tar.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited with code ${code}`))));
  });
  try {
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (source) {
        for await (const chunk of source) {
          hash.update(chunk);
          yield chunk;
        }
      },
      tar.stdin,
    );
  } catch (err) {
    tar.kill();
    await exited.catch(() => {});
    throw describeDownloadError(err, url);
  }
  await exited;
  return `sha512-${hash.digest('base64')}`;
}

function describeDownloadError(err, url) {
  return err.name === 'TimeoutError'
    ? new Error(`Downloading ${url} took longer than ${DOWNLOAD_TIMEOUT_MS / 1000}s`, {cause: err})
    : err;
}

/** Compares an npm-style `sha512-<base64>` integrity with the pinned one. */
function assertIntegrity(actual, expected) {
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

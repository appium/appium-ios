#!/usr/bin/env node
/* eslint-disable no-console */
// Runs unit tests for every eligible package, or on a pull request only for those
// discover-affected-packages.mjs selected (self changed, or a direct in-monorepo dependency changed).
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {glob, readFile} from 'node:fs/promises';

// These are tested by their own workflows.
const OWN_CI = new Set([
  'appium-ios-tuntap',
  '@appium/coresim',
  '@appium/media-proxy',
  'appium-remote-debugger',
  'appium-ios-remotexpc',
]);

async function listPackageNames() {
  const files = await Array.fromAsync(glob('packages/*/package.json'));
  return Promise.all(files.toSorted().map(async (file) => JSON.parse(await readFile(file, 'utf8')).name));
}

const {EVENT_NAME, UNIT_PACKAGES} = process.env;
const selected = EVENT_NAME === 'pull_request' ? new Set(JSON.parse(UNIT_PACKAGES || '[]')) : null;
const names = (await listPackageNames()).filter((name) => !OWN_CI.has(name) && (selected?.has(name) ?? true));

// Without `--workspace`, npm would run the root `test` script.
if (names.length === 0) {
  console.log('No unit-test-relevant package changes detected; skipping.');
} else {
  console.log(`Running unit tests for: ${names.join(', ')}`);
  const args = ['run', 'test', '--if-present', ...names.map((name) => `--workspace=${name}`)];
  // Windows can't spawn `npm` (a .cmd file), so run npm's own script when it names one
  const npmCli = process.env.npm_execpath;
  const child = npmCli
    ? spawn(process.execPath, [npmCli, ...args], {stdio: 'inherit'})
    : spawn('npm', args, {stdio: 'inherit'});
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;
}

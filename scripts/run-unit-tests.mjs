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

async function listPackages() {
  const files = await Array.fromAsync(glob('packages/*/package.json'));
  return Promise.all(
    files.toSorted().map(async (file) => {
      const pkg = JSON.parse(await readFile(file, 'utf8'));
      return {name: pkg.name, scripts: pkg.scripts ?? {}};
    }),
  );
}

async function runScript(script, packageNames) {
  console.log(`Running '${script}' for: ${packageNames.join(', ')}`);
  const args = ['run', script, '--if-present', ...packageNames.map((name) => `--workspace=${name}`)];
  // Windows can't spawn `npm` (a .cmd file), so run npm's own script when it names one
  const npmCli = process.env.npm_execpath;
  const child = npmCli
    ? spawn(process.execPath, [npmCli, ...args], {stdio: 'inherit'})
    : spawn('npm', args, {stdio: 'inherit'});
  const [code] = await once(child, 'close');
  return code ?? 1;
}

const useCoverage = process.argv.includes('--coverage');
const {EVENT_NAME, UNIT_PACKAGES} = process.env;
const selected = EVENT_NAME === 'pull_request' ? new Set(JSON.parse(UNIT_PACKAGES || '[]')) : null;
const eligible = (await listPackages()).filter((pkg) => !OWN_CI.has(pkg.name) && (selected?.has(pkg.name) ?? true));

// Without `--workspace`, npm would run the root `test` script.
if (eligible.length === 0) {
  console.log('No unit-test-relevant package changes detected; skipping.');
} else if (!useCoverage) {
  process.exitCode = await runScript(
    'test',
    eligible.map((pkg) => pkg.name),
  );
} else {
  const withCoverage = eligible.filter((pkg) => Boolean(pkg.scripts['test:coverage'])).map((pkg) => pkg.name);
  const withoutCoverage = eligible.filter((pkg) => !pkg.scripts['test:coverage']).map((pkg) => pkg.name);
  let exitCode = 0;
  if (withCoverage.length > 0) {
    exitCode = (await runScript('test:coverage', withCoverage)) || exitCode;
  }
  if (withoutCoverage.length > 0) {
    exitCode = (await runScript('test', withoutCoverage)) || exitCode;
  }
  process.exitCode = exitCode;
}

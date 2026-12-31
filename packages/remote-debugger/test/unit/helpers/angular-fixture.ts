import path from 'node:path';

import {build} from 'esbuild';
import type {Page} from 'playwright-core';

import {getModuleRoot} from '../../../lib/utils/index.js';

const REPO_ROOT = getModuleRoot();
const FIXTURES_ROOT = path.resolve(REPO_ROOT, 'test', 'fixtures', 'frameworks');

/**
 * Mounts an Angular fixture component (`test/fixtures/frameworks/**`) into `page`.
 * `@angular/compiler` (JIT), core, and the fixture are bundled together, so they share Angular's
 * module-level state.
 *
 * Change detection is zoneless: the page's `window.tick()` flushes it.
 */
export async function mountAngularFixture(page: Page, fixturePath: string[]): Promise<void> {
  const entryPath = path.resolve(FIXTURES_ROOT, ...fixturePath);
  const driverSource = `
import '@angular/compiler';
import {provideZonelessChangeDetection} from '@angular/core';
import {bootstrapApplication} from '@angular/platform-browser';
import {AtomFixture as Fixture} from ${JSON.stringify(entryPath)};

export async function mount() {
  const container = document.body.appendChild(document.createElement('app-atom-fixture'));
  const appRef = await bootstrapApplication(Fixture, {
    providers: [provideZonelessChangeDetection()],
  }, {rootComponentElement: container});
  window.tick = () => appRef.tick();
}
`;

  const result = await build({
    stdin: {
      contents: driverSource,
      resolveDir: REPO_ROOT,
      sourcefile: 'angular-fixture-driver.js',
      loader: 'js',
    },
    bundle: true,
    format: 'iife',
    globalName: '__fixture',
    platform: 'browser',
    target: 'es2022',
    tsconfigRaw: {
      compilerOptions: {
        experimentalDecorators: true,
        useDefineForClassFields: false,
      },
    },
    write: false,
  });
  await page.evaluate(`(async () => {${result.outputFiles[0].text}; await __fixture.mount();})()`);
}

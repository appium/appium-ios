import path from 'node:path';

import {build} from 'esbuild';
import type {Page} from 'playwright-core';

import {getModuleRoot} from '../../../lib/utils/index.js';

const REPO_ROOT = getModuleRoot();
const FIXTURES_ROOT = path.resolve(REPO_ROOT, 'test', 'fixtures', 'frameworks');

/**
 * Mounts a React fixture component (`test/fixtures/frameworks/**`) into a `<div>` in `page`.
 * React/react-dom/the fixture are bundled together so they share a single copy of React's module
 * state — bundling them separately causes "Invalid hook call".
 */
export async function mountReactFixture(page: Page, fixturePath: string[]): Promise<void> {
  const entryPath = path.resolve(FIXTURES_ROOT, ...fixturePath);
  const driverSource = `
import {createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import Fixture from ${JSON.stringify(entryPath)};

const container = document.body.appendChild(document.createElement('div'));
flushSync(() => createRoot(container).render(createElement(Fixture)));
`;

  const result = await build({
    stdin: {
      contents: driverSource,
      resolveDir: REPO_ROOT,
      sourcefile: 'react-fixture-driver.js',
      loader: 'js',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    target: 'es2022',
    write: false,
  });
  await page.evaluate(result.outputFiles[0].text);
}

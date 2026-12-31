import path from 'node:path';

import {fs} from '@appium/support';
import {build} from 'esbuild';
import type {JSHandle, Page} from 'playwright-core';

import {getModuleRoot} from '../../../lib/utils/index.js';

const ATOMS_SRC_ROOT = path.resolve(getModuleRoot(), 'atoms', 'src');
const GLOBAL_NAME = '__atomsModule';

/**
 * Bundles an atoms/src module (inlining its imports, as the real atoms build does) and loads it
 * into `page`. Returns a handle of its exports, to be called from `handle.evaluate()`.
 *
 * `modulePath` is relative to `atoms/src/`, e.g. `['core', 'dom-core.ts']`. `internalNames` also
 * exposes private top-level bindings, by appending an `export` to an in-memory copy of the source.
 */
export async function loadAtomsModule(
  page: Page,
  modulePath: string[],
  internalNames: string[] = [],
): Promise<JSHandle<any>> {
  const code = await bundleAtomsModule(modulePath, internalNames, 'iife');
  return await page.evaluateHandle(`(() => {${code}; return ${GLOBAL_NAME};})()`);
}

/** Imports a module into Node itself: only for code which needs no DOM. */
export async function importAtomsModule(modulePath: string[], internalNames: string[] = []): Promise<any> {
  const code = await bundleAtomsModule(modulePath, internalNames, 'esm');
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

async function bundleAtomsModule(
  modulePath: string[],
  internalNames: string[],
  format: 'esm' | 'iife',
): Promise<string> {
  const entryPath = path.resolve(ATOMS_SRC_ROOT, ...modulePath);
  const source = await fs.readFile(entryPath, 'utf8');
  const result = await build({
    stdin: {
      contents: internalNames.length ? `${source}\nexport {${internalNames.join(', ')}};\n` : source,
      resolveDir: path.dirname(entryPath),
      sourcefile: path.basename(entryPath),
      loader: 'ts',
    },
    bundle: true,
    format,
    ...(format === 'iife' ? {globalName: GLOBAL_NAME} : {}),
    platform: 'neutral',
    target: 'es2022',
    write: false,
  });
  return result.outputFiles[0].text;
}

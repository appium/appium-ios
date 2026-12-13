import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {strongbox} from '@appium/strongbox';
import {errors} from 'appium/driver.js';
import {fs, node, util, zip} from 'appium/support.js';

const MODULE_NAME = '@appium/detox-xcuitest-plugin';
const FRAMEWORK_ZIP = 'Detox-ios-framework.zip';
const FRAMEWORK_META = 'detox-framework.json';
const CACHE_NAME = 'appium-detox-xcuitest';

function resolveModuleRoot(): string {
  const root = node.getModuleRootSync(MODULE_NAME, fileURLToPath(import.meta.url));
  if (!root) {
    throw new Error(`Cannot find the root folder of the ${MODULE_NAME} Node.js module`);
  }
  return root;
}

/** The package root, memoized. */
const getModuleRoot = util.memoize(resolveModuleRoot);

/**
 * Returns the bundled `Detox.framework/Detox`, extracted once into `cacheRoot` (the strongbox container by default).
 * There is no custom path: a client-chosen one would load arbitrary code into the app.
 */
export async function resolveFramework(cacheRoot: string = strongbox(CACHE_NAME).container): Promise<string> {
  const vendorDir = path.join(getModuleRoot(), 'vendor');
  const archive = path.join(vendorDir, FRAMEWORK_ZIP);
  if (!(await isFile(archive))) {
    throw new errors.UnknownError(
      `The bundled ${FRAMEWORK_ZIP} is missing (a source checkout?). Run 'npm run fetch-framework' in the package`,
    );
  }
  const {version} = JSON.parse(await fs.readFile(path.join(vendorDir, FRAMEWORK_META), 'utf8')) as {version: string};
  const root = path.join(cacheRoot, 'framework', version);
  const binary = path.join(root, 'Detox.framework', 'Detox');
  if (await isFile(binary)) {
    return binary;
  }
  // Extract to a unique sibling, then rename: no session ever sees a half-written dir, and
  // concurrent first sessions cannot clobber each other (the loser finds the binary in place).
  const tmp = `${root}.${randomUUID()}.tmp`;
  await fs.mkdirp(tmp);
  try {
    await zip.extractAllTo(archive, tmp);
    await fs.rename(tmp, root);
  } catch (err) {
    await fs.rimraf(tmp);
    if (await isFile(binary)) {
      return binary;
    }
    throw err;
  }
  return binary;
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

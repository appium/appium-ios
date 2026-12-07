import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {strongbox} from '@appium/strongbox';
import {errors} from 'appium/driver.js';
import {fs, zip} from 'appium/support.js';

const VENDOR_DIR = fileURLToPath(new URL('../../vendor/', import.meta.url));
const FRAMEWORK_ZIP = 'Detox-ios-framework.zip';
const FRAMEWORK_META = 'detox-framework.json';
const CACHE_NAME = 'appium-detox-xcuitest';

/**
 * Resolves the `Detox.framework/Detox` binary to inject. Only the bundled framework is supported
 * (a client-chosen path would let a session load arbitrary code); it is extracted once into
 * `cacheRoot`, which defaults to the strongbox container of this package.
 */
export async function resolveFramework(cacheRoot: string = strongbox(CACHE_NAME).container): Promise<string> {
  const archive = path.join(VENDOR_DIR, FRAMEWORK_ZIP);
  if (!(await isFile(archive))) {
    throw new errors.UnknownError(
      `The bundled ${FRAMEWORK_ZIP} is missing (a source checkout?). Run 'npm run fetch-framework' in the package`,
    );
  }
  const {version} = JSON.parse(await fs.readFile(path.join(VENDOR_DIR, FRAMEWORK_META), 'utf8')) as {version: string};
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

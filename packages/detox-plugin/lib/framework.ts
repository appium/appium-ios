import {mkdir, readFile, rename, rm, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {errors} from 'appium/driver.js';
import {exec} from 'teen_process';

const VENDOR_DIR = fileURLToPath(new URL('../../vendor/', import.meta.url));
const FRAMEWORK_TBZ = 'Detox-ios-framework.tbz';
const FRAMEWORK_META = 'detox-framework.json';

/**
 * Resolves the `Detox.framework/Detox` binary to inject: either a user-provided path
 * (`.framework` dir or the binary itself) or the bundled one, extracted once into a cache.
 */
export async function resolveFramework(customPath?: string): Promise<string> {
  return customPath ? await resolveCustomFramework(customPath) : await resolveBundledFramework();
}

async function resolveCustomFramework(customPath: string): Promise<string> {
  const binary = customPath.endsWith('.framework') ? path.join(customPath, 'Detox') : customPath;
  if (!(await isFile(binary))) {
    throw new errors.InvalidArgumentError(`'appium:detox.frameworkPath' does not point to a Detox binary: ${binary}`);
  }
  return binary;
}

async function resolveBundledFramework(): Promise<string> {
  const tbz = path.join(VENDOR_DIR, FRAMEWORK_TBZ);
  if (!(await isFile(tbz))) {
    throw new errors.UnknownError(
      `The bundled ${FRAMEWORK_TBZ} is missing (a source checkout?). ` +
        `Run 'npm run fetch-framework' in the package or set 'appium:detox.frameworkPath'`,
    );
  }
  const {version} = JSON.parse(await readFile(path.join(VENDOR_DIR, FRAMEWORK_META), 'utf8')) as {version: string};
  const root = path.join(cacheRoot(), version);
  const binary = path.join(root, 'Detox.framework', 'Detox');
  if (await isFile(binary)) {
    return binary;
  }
  // Extract next to the target, then rename, so concurrent sessions never see a half-written dir
  const tmp = `${root}.${process.pid}.tmp`;
  await rm(tmp, {recursive: true, force: true});
  await mkdir(tmp, {recursive: true});
  try {
    await exec('tar', ['-xjf', tbz, '-C', tmp]);
    await rm(root, {recursive: true, force: true});
    await rename(tmp, root);
  } catch (err) {
    await rm(tmp, {recursive: true, force: true});
    if (await isFile(binary)) {
      return binary;
    }
    throw err;
  }
  return binary;
}

function cacheRoot(): string {
  return path.join(process.env.APPIUM_HOME ?? path.join(homedir(), '.appium'), 'detox-ios', 'framework');
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

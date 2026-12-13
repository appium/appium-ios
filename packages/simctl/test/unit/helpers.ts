import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const MODULE_NAME = 'node-simctl';

function getModuleRootSync(): string {
  let currentDir = path.dirname(fileURLToPath(import.meta.url));
  let isAtFsRoot = false;
  while (!isAtFsRoot) {
    const manifestPath = path.join(currentDir, 'package.json');
    try {
      if (fs.existsSync(manifestPath)) {
        const {name} = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {name?: string};
        if (name === MODULE_NAME) {
          return currentDir;
        }
      }
    } catch {
      // ignore
    }
    currentDir = path.dirname(currentDir);
    isAtFsRoot = currentDir.length <= path.dirname(currentDir).length;
  }
  throw new Error('Module root cannot be found');
}

export function getDevicePayloadsSync(): {stdout: string}[][] {
  const fixturesRoot = path.join(getModuleRootSync(), 'test', 'unit', 'fixtures');
  const payloads: string[] = [
    'devices.json',
    'devices-with-unavailable.json',
    'devices-simple.json',
    'devices-with-unavailable-simple.json',
  ].map((file) => fs.readFileSync(path.join(fixturesRoot, file), 'utf-8'));
  const mapper = (payload: string) => ({stdout: payload});
  return [[payloads[0], payloads[1]].map(mapper), [payloads[2], payloads[3]].map(mapper)];
}

import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {resolveFramework} from '../../lib/framework.js';

const BUNDLED = fileURLToPath(new URL('../../../vendor/Detox-ios-framework.zip', import.meta.url));

describe('resolveFramework', () => {
  it('accepts a .framework directory or the binary itself', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'detox-fw-'));
    const fw = path.join(dir, 'Detox.framework');
    await mkdir(fw);
    await writeFile(path.join(fw, 'Detox'), 'x');
    assert.equal(await resolveFramework(fw), path.join(fw, 'Detox'));
    assert.equal(await resolveFramework(path.join(fw, 'Detox')), path.join(fw, 'Detox'));
  });

  it('rejects a missing custom path', async () => {
    await assert.rejects(resolveFramework('/nope/Detox.framework'), /does not point to a Detox binary/);
  });

  it(
    'extracts the bundled framework once into the cache',
    {skip: !existsSync(BUNDLED) && 'run npm run fetch-framework'},
    async () => {
      const home = await mkdtemp(path.join(tmpdir(), 'appium-home-'));
      const prev = process.env.APPIUM_HOME;
      process.env.APPIUM_HOME = home;
      try {
        const first = await resolveFramework();
        assert.ok(first.startsWith(home));
        assert.ok(first.endsWith(path.join('Detox.framework', 'Detox')));
        assert.ok(existsSync(first));
        assert.equal(await resolveFramework(), first);
      } finally {
        if (prev === undefined) {
          delete process.env.APPIUM_HOME;
        } else {
          process.env.APPIUM_HOME = prev;
        }
      }
    },
  );
});

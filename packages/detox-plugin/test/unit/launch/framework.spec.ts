import assert from 'node:assert/strict';
import {access, mkdtemp, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {resolveFramework} from '../../../lib/launch/framework.js';

const BUNDLED = fileURLToPath(new URL('../../../../vendor/Detox-ios-framework.zip', import.meta.url));
const exists = async (file: string) =>
  await access(file).then(
    () => true,
    () => false,
  );
const skip = !(await exists(BUNDLED)) && 'run npm run fetch-framework';
const newCache = async () => await mkdtemp(path.join(tmpdir(), 'detox-cache-'));

describe('resolveFramework', () => {
  it('extracts the bundled framework once into the cache', {skip}, async () => {
    const cache = await newCache();
    const first = await resolveFramework(cache);
    assert.ok(first.startsWith(cache));
    assert.ok(first.endsWith(path.join('Detox.framework', 'Detox')));
    assert.ok(await exists(first));
    assert.equal(await resolveFramework(cache), first);
  });

  it('survives concurrent first sessions and leaves no temp dirs', {skip}, async () => {
    const cache = await newCache();
    const results = await Promise.all(Array.from({length: 5}, () => resolveFramework(cache)));
    assert.equal(new Set(results).size, 1);
    assert.ok(await exists(results[0]));
    const leftovers = (await readdir(path.join(cache, 'framework'))).filter((n) => n.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  });
});

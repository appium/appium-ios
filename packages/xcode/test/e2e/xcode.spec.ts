import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {fs, util} from '@appium/support';

import * as xcode from '../../lib/xcode.js';

// Smoke test against the real toolchain only; the logic is covered by the unit tests with a mocked exec.
describe('xcode', {timeout: 30000}, function () {
  it('should resolve the selected Xcode and its version', async function () {
    const xcodePath = await xcode.getPath();
    assert.ok(await fs.exists(xcodePath), `${xcodePath} does not exist`);

    const version = await xcode.getVersion(true);
    assert.match(version.versionString, /^\d+\.\d+(\.\d+)?$/);
    assert.equal(version.versionString, await xcode.getVersion(false));
  });

  it('should resolve the clang and simulator SDK versions', async function () {
    const clangVersion = await xcode.getClangVersion();
    assert.ok(clangVersion);
    assert.ok(util.coerceVersion(clangVersion as string, true));

    for (const getSdk of [xcode.getMaxIOSSDK, xcode.getMaxTVOSSDK]) {
      assert.ok(parseFloat(String(await getSdk())) > 0);
    }
  });
});

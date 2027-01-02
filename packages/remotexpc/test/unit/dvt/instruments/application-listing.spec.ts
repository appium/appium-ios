import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import {
  ApplicationListing,
  type iOSApplication,
} from '../../../../src/services/ios/dvt/instruments/application-listing.js';

function createDvt(reply: unknown) {
  const calls: Array<{selector: string; args: unknown}> = [];
  const channel = {
    call: (selector: string) => async (args: unknown) => {
      calls.push({selector, args});
      return 7;
    },
    receiveReply: async (id: number) => {
      assert.strictEqual(id, 7);
      return reply;
    },
  };
  return {
    calls,
    dvt: {makeChannel: async () => channel} as any,
  };
}

describe('ApplicationListing', function () {
  it('should return installed applications from the device', async function () {
    const apps: iOSApplication[] = [
      {
        DisplayName: 'Settings',
        CFBundleIdentifier: 'com.apple.Preferences',
        BundlePath: '/Applications/Preferences.app',
        Version: '1.0',
        ExecutableName: 'Preferences',
        Restricted: 0,
        Type: 'Application',
        PluginIdentifier: '',
        PluginUUID: '',
      },
    ];
    const {dvt, calls} = createDvt(apps);
    const listing = new ApplicationListing(dvt);

    const result = await listing.list();

    assert.deepStrictEqual(result, apps);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].selector, 'installedApplicationsMatching_registerUpdateToken_');
    assert.ok(calls[0].args instanceof MessageAux);
    assert.deepStrictEqual(
      calls[0].args.getValues().map((v) => v.value),
      [null, null],
    );
  });

  it('should return an empty array when the device replies with null or undefined', async function () {
    for (const emptyReply of [null, undefined]) {
      const {dvt} = createDvt(emptyReply);
      const listing = new ApplicationListing(dvt);
      assert.deepStrictEqual(await listing.list(), []);
    }
  });

  it('should throw when the device reply is not an array', async function () {
    const {dvt} = createDvt({unexpected: true});
    const listing = new ApplicationListing(dvt);

    await assert.rejects(listing.list(), /Unexpected response format/);
  });
});

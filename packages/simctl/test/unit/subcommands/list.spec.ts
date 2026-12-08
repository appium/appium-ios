import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach, after} from 'node:test';

import sinon from 'sinon';

import {SIM_RUNTIME_NAME} from '../../../lib/helpers.js';
import {Simctl} from '../../../lib/simctl.js';
import {getDevicePayloadsSync} from '../helpers.js';

const DEVICES_TEXT = `== Devices ==
-- iOS 17.5 --
    iPhone 15 (75E34140-18E8-4D1A-9F45-AAC735DF75DF) (Booted)
    iPad Air (5th generation) (1B4E5E3A-5C1A-4F3B-9C1E-0D7A2B6C8E11) (Shutting Down)
    iPhone 8 (3CA6E7DD-220E-45E5-B716-1E992B3A429C) (Shutdown) (unavailable, device type profile not found)
-- tvOS 17.4 --
    Apple TV 4K (3rd generation) (A99FFFC3-8E19-4DCF-B585-7D9D46B4C16E) (Shutdown)
-- Unavailable: com.apple.CoreSimulator.SimRuntime.iOS-16-0 --
    iPhone 14 (8D2C7E1A-3B4F-4C5D-9E6F-7A8B9C0D1E2F) (Shutdown) (unavailable, runtime profile not found)
`;

const RUNTIMES_TEXT = `== Runtimes ==
iOS 17.0 (17.0.1 - 21A342) - com.apple.CoreSimulator.SimRuntime.iOS-17-0
iOS 17.5 (17.5 - 21F79) - com.apple.CoreSimulator.SimRuntime.iOS-17-5
tvOS 17.0 (17.0.2 - 21J354) - com.apple.CoreSimulator.SimRuntime.tvOS-17-0
`;

describe('list', function () {
  let execStub: sinon.SinonStub;
  const devicePayloads = getDevicePayloadsSync();

  function stubSimctl(xcrun: {path?: string | null} = {}) {
    const simctl = new Simctl({xcrun: {path: xcrun.path ?? null}});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
    return simctl;
  }

  describe('getDevices', function () {
    let simctl: Simctl;

    beforeEach(function () {
      simctl = stubSimctl({path: 'xcrun'});
    });
    afterEach(function () {
      if (execStub) {
        execStub.resetHistory();
      }
    });
    after(function () {
      if (execStub) {
        execStub.restore();
      }
    });

    for (const [devicesPayload, devicesWithUnavailablePayload] of devicePayloads) {
      describe('no forSdk defined', function () {
        describe('no platform defined', function () {
          it('should get all the devices in the JSON', async function () {
            execStub.returns(devicesPayload);

            const devices = await simctl.getDevices();
            assert.strictEqual(Object.keys(devices).length, 2);

            assert.strictEqual(devices['12.1'].length, 10);
            assert.strictEqual(devices['5.1'].length, 6);
          });
          it('should ignore unavailable devices', async function () {
            execStub.returns(devicesWithUnavailablePayload);

            const devices = await simctl.getDevices();
            assert.strictEqual(Object.keys(devices).length, 4);

            assert.strictEqual(devices['12.1'].length, 10);
            assert.strictEqual(devices['5.1'].length, 6);
            assert.strictEqual(devices['12.2'].length, 0);
            assert.strictEqual(devices['5.2'].length, 0);
          });
        });
        describe('platform defined', function () {
          it('should get all the devices in the JSON', async function () {
            execStub.returns(devicesPayload);

            const devices = await simctl.getDevices(null, 'tvOS');
            assert.strictEqual(Object.keys(devices).length, 1);

            assert.strictEqual(devices['12.1'].length, 3);
          });
          it('should ignore unavailable devices', async function () {
            execStub.returns(devicesWithUnavailablePayload);

            const devices = await simctl.getDevices(null, 'tvOS');
            assert.strictEqual(Object.keys(devices).length, 2);

            assert.strictEqual(devices['12.1'].length, 3);
            assert.strictEqual(devices['12.2'].length, 0);
          });
        });
      });

      describe('forSdk defined', function () {
        describe('no platform defined', function () {
          it('should get all the devices in the JSON', async function () {
            execStub.returns(devicesPayload);

            const devices = await simctl.getDevices('12.1');
            assert.strictEqual(Object.keys(devices).length, 10);
          });
          it('should ignore unavailable devices', async function () {
            execStub.returns(devicesWithUnavailablePayload);

            const devices = await simctl.getDevices('12.1');
            assert.strictEqual(Object.keys(devices).length, 10);
          });
          it('should normalize three-part dash-separated SDK runtime keys', async function () {
            execStub.returns({
              stdout: JSON.stringify({
                devices: {
                  'com.apple.CoreSimulator.SimRuntime.iOS-17-5-1': [
                    {
                      state: 'Shutdown',
                      isAvailable: true,
                      name: 'iPhone 15',
                      udid: '75E34140-18E8-4D1A-9F45-AAC735DF75DF',
                    },
                  ],
                },
              }),
            });

            const devices = await simctl.getDevices('17.5.1');
            assert.strictEqual(devices.length, 1);
            assert.strictEqual(devices[0].sdk, '17.5.1');
            assert.strictEqual(devices[0].platform, 'iOS');
          });
        });
        describe('platform defined', function () {
          it('should get all the devices in the JSON', async function () {
            execStub.returns(devicesPayload);

            const devices = await simctl.getDevices('5.1', 'watchOS');
            assert.strictEqual(Object.keys(devices).length, 6);
          });
          it('should ignore unavailable devices', async function () {
            execStub.returns(devicesWithUnavailablePayload);

            const devices = await simctl.getDevices('5.1', 'watchOS');
            assert.strictEqual(Object.keys(devices).length, 6);
          });
        });
      });
    }
    it("should run 'list devices -j'", async function () {
      execStub.resolves({stdout: JSON.stringify({devices: {}}), stderr: ''});
      assert.deepStrictEqual(await simctl.getDevices(), {});
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['list', {args: ['devices', '-j']}]);
    });
    it("should fall back to parsing 'list devices' if the JSON output is invalid", async function () {
      execStub.onFirstCall().resolves({stdout: 'not json', stderr: ''});
      execStub.onSecondCall().resolves({stdout: DEVICES_TEXT, stderr: ''});
      const devices = await simctl.getDevices(null, 'tvOS');
      assert.deepStrictEqual(execStub.secondCall.args, ['list', {args: ['devices']}]);
      assert.deepStrictEqual(Object.keys(devices), ['17.4']);
      assert.deepStrictEqual(
        devices['17.4'].map(({name}) => name),
        ['Apple TV 4K (3rd generation)'],
      );
    });
    it('should list the available SDKs if the requested one is missing', async function () {
      execStub.onFirstCall().resolves({stdout: '{', stderr: ''});
      execStub.onSecondCall().resolves({stdout: DEVICES_TEXT, stderr: ''});
      await assert.rejects(simctl.getDevices('18.0'), (err: Error) => {
        assert.match(err.message, /does not exist/);
        assert.match(err.message, /17\.5/);
        assert.doesNotMatch(err.message, /SimRuntime/);
        return true;
      });
    });
    it('should report that no SDKs are available', async function () {
      execStub.resolves({stdout: JSON.stringify({devices: {}}), stderr: ''});
      await assert.rejects(simctl.getDevices('18.0'), /No Simulator SDK versions/);
    });
  });

  describe('#getDevicesByParsing', function () {
    let simctl: Simctl;

    beforeEach(function () {
      simctl = stubSimctl({path: 'xcrun'});
    });
    afterEach(function () {
      execStub.restore();
    });

    it("should run 'list devices' and group the devices by SDK", async function () {
      execStub.resolves({stdout: DEVICES_TEXT, stderr: ''});
      const devices = await simctl.getDevicesByParsing();
      assert.deepStrictEqual(execStub.firstCall.args, ['list', {args: ['devices']}]);
      assert.deepStrictEqual(devices, {
        '17.5': [
          {
            name: 'iPhone 15',
            udid: '75E34140-18E8-4D1A-9F45-AAC735DF75DF',
            state: 'Booted',
            sdk: '17.5',
            platform: 'iOS',
          },
          {
            name: 'iPad Air (5th generation)',
            udid: '1B4E5E3A-5C1A-4F3B-9C1E-0D7A2B6C8E11',
            state: 'Shutting Down',
            sdk: '17.5',
            platform: 'iOS',
          },
        ],
        '17.4': [
          {
            name: 'Apple TV 4K (3rd generation)',
            udid: 'A99FFFC3-8E19-4DCF-B585-7D9D46B4C16E',
            state: 'Shutdown',
            sdk: '17.4',
            platform: 'tvOS',
          },
        ],
      });
    });
    it('should not create keys for the Unavailable runtime sections when a platform is given', async function () {
      execStub.resolves({stdout: DEVICES_TEXT, stderr: ''});
      assert.deepStrictEqual(Object.keys(await simctl.getDevicesByParsing('iOS')), ['17.5']);
    });
    it('should only return the sections of the given platform', async function () {
      execStub.resolves({stdout: DEVICES_TEXT, stderr: ''});
      const devices = await simctl.getDevicesByParsing('tvOS');
      assert.deepStrictEqual(Object.keys(devices), ['17.4']);
      assert.strictEqual(devices['17.4'][0].platform, 'tvOS');
      assert.strictEqual(devices['17.4'][0].udid, 'A99FFFC3-8E19-4DCF-B585-7D9D46B4C16E');
    });
    it('should throw if there is no device section', async function () {
      execStub.resolves({stdout: '== Devices ==\n', stderr: ''});
      await assert.rejects(simctl.getDevicesByParsing(), /Could not find device section/);
    });
    it('should throw if a device line cannot be parsed', async function () {
      execStub.resolves({stdout: '-- iOS 17.5 --\n    iPhone 15 without udid\n', stderr: ''});
      await assert.rejects(simctl.getDevicesByParsing(), /Could not match line/);
    });
  });

  describe('#getRuntimeForPlatformVersionViaJson', function () {
    let simctl: Simctl;
    const generic = {name: 'iOS 27.2', version: '27.2', identifier: `${SIM_RUNTIME_NAME}iOS-27-2`};
    const variant = {name: 'iOS 27.2', version: '27.2', identifier: `${SIM_RUNTIME_NAME}iOS-27-2-iPhone19-4`};
    const watch = {name: 'watchOS 27.2', version: '27.2', identifier: `${SIM_RUNTIME_NAME}watchOS-27-2`};

    beforeEach(function () {
      simctl = stubSimctl({path: 'xcrun'});
    });
    afterEach(function () {
      if (execStub) {
        execStub.restore();
      }
    });

    for (const [title, runtimes] of [
      ['generic first', [generic, variant]],
      ['variant first', [variant, generic]],
    ] as const) {
      it(`should prefer the generic runtime over a device-specific variant (${title})`, async function () {
        execStub.resolves({stdout: JSON.stringify({runtimes: [watch, ...runtimes]}), stderr: ''});
        assert.strictEqual(await simctl.getRuntimeForPlatformVersionViaJson('27.2'), generic.identifier);
      });
    }
    it('should fall back to a device-specific runtime if it is the only match', async function () {
      execStub.resolves({stdout: JSON.stringify({runtimes: [variant]}), stderr: ''});
      assert.strictEqual(await simctl.getRuntimeForPlatformVersionViaJson('27.2'), variant.identifier);
    });
    it('should throw if no runtime matches', async function () {
      execStub.resolves({stdout: JSON.stringify({runtimes: [generic]}), stderr: ''});
      await assert.rejects(simctl.getRuntimeForPlatformVersionViaJson('26.0'), /Could not use --json flag/);
    });
    it("should run 'list runtimes --json' and respect the platform", async function () {
      const runtimes = [
        {name: 'iOS 17.5', version: '17.5', identifier: `${SIM_RUNTIME_NAME}iOS-17-5`},
        {name: 'tvOS 17.5', version: '17.5', identifier: 'com.apple.CoreSimulator.SimRuntime.tvOS-17-5'},
      ];
      execStub.resolves({stdout: JSON.stringify({runtimes}), stderr: ''});
      assert.strictEqual(
        await simctl.getRuntimeForPlatformVersionViaJson('17.5', 'tvOS'),
        'com.apple.CoreSimulator.SimRuntime.tvOS-17-5',
      );
      assert.deepStrictEqual(execStub.firstCall.args, ['list', {args: ['runtimes', '--json']}]);
    });
  });

  describe('#getRuntimeForPlatformVersion', function () {
    let simctl: Simctl;

    beforeEach(function () {
      simctl = stubSimctl({path: 'xcrun'});
    });
    afterEach(function () {
      execStub.restore();
    });

    it("should run 'list runtimes' and return the full runtime version", async function () {
      execStub.resolves({stdout: RUNTIMES_TEXT, stderr: ''});
      assert.strictEqual(await simctl.getRuntimeForPlatformVersion('17.0'), '17.0.1');
      assert.deepStrictEqual(execStub.firstCall.args, ['list', {args: ['runtimes']}]);
    });
    it('should respect the platform', async function () {
      execStub.resolves({stdout: RUNTIMES_TEXT, stderr: ''});
      assert.strictEqual(await simctl.getRuntimeForPlatformVersion('17.0', 'tvOS'), '17.0.2');
    });
    it('should return the given version if no runtime matches', async function () {
      execStub.resolves({stdout: RUNTIMES_TEXT, stderr: ''});
      assert.strictEqual(await simctl.getRuntimeForPlatformVersion('15.0'), '15.0');
    });
    it('should return the given version if simctl fails', async function () {
      execStub.rejects(new Error('simctl failed'));
      assert.strictEqual(await simctl.getRuntimeForPlatformVersion('17.5'), '17.5');
    });
  });

  describe('#getDeviceTypes', function () {
    let simctl: Simctl;

    beforeEach(function () {
      simctl = stubSimctl({path: 'xcrun'});
    });
    afterEach(function () {
      execStub.restore();
    });

    it("should run 'list devicetypes -j' and return the device type names", async function () {
      const devicetypes = [
        {name: 'iPhone 15', identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-15'},
        {
          name: 'Apple Watch Ultra 2 (49mm)',
          identifier: 'com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Ultra-2-49mm',
        },
      ];
      execStub.resolves({stdout: `${JSON.stringify({devicetypes})}\n`, stderr: ''});
      assert.deepStrictEqual(await simctl.getDeviceTypes(), ['iPhone 15', 'Apple Watch Ultra 2 (49mm)']);
      assert.deepStrictEqual(execStub.firstCall.args, ['list', {args: ['devicetypes', '-j']}]);
    });
    it('should throw if the output cannot be parsed', async function () {
      execStub.resolves({stdout: 'not json', stderr: ''});
      await assert.rejects(simctl.getDeviceTypes(), /Unable to get list of device types/);
    });
  });

  describe('#list', function () {
    let simctl: Simctl;

    beforeEach(function () {
      simctl = stubSimctl({path: 'xcrun'});
    });
    afterEach(function () {
      execStub.restore();
    });

    it("should run 'list -j' and return the parsed JSON", async function () {
      const payload = {devicetypes: [], runtimes: [], devices: {}, pairs: {}};
      execStub.resolves({stdout: `  ${JSON.stringify(payload)}\n`, stderr: ''});
      assert.deepStrictEqual(await simctl.list(), payload);
      assert.deepStrictEqual(execStub.firstCall.args, ['list', {args: ['-j']}]);
    });
    it('should throw if the output cannot be parsed', async function () {
      execStub.resolves({stdout: '{"devices":', stderr: ''});
      await assert.rejects(simctl.list(), /Unable to parse simctl list/);
    });
  });
});

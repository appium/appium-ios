import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it, after, before} from 'node:test';

import {Simctl} from '../../lib/simctl.js';

const BOOT_TIMEOUT_MS = 200000;
const BASE64_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// Smoke test of the simctl lifecycle (create/boot/bootstatus/media/shutdown/delete) on a real
// simulator. The command arguments and parsing are covered by the unit tests; the other native
// operations are verified in packages/coresim.
describe('simctl', function () {
  const DEVICE_NAME = process.env.MOBILE_DEVICE_NAME || 'iPhone 17';
  let sdk: string;
  let simctl: Simctl;
  let picturePath: string;

  before(async function () {
    simctl = new Simctl();
    const devices = await simctl.getDevices();
    const validSdks = Object.keys(devices)
      .filter((key) => devices[key].length > 0)
      .sort((a, b) => a.localeCompare(b));
    assert.ok(validSdks.length, 'No valid SDKs');
    sdk = `${process.env.MOBILE_OS_VERSION || validSdks.at(-1)}`;
    picturePath = path.join(os.tmpdir(), `${randomUUID()}.png`);
    await fs.writeFile(picturePath, Buffer.from(BASE64_PNG, 'base64'));
  });

  after(async function () {
    await fs.rm(picturePath, {force: true});
    if (simctl.udid) {
      try {
        await simctl.shutdownDevice();
      } catch {}
      await simctl.deleteDevice();
      simctl.udid = null;
    }
  });

  it('should create a device and list it right away', async function () {
    simctl.udid = await simctl.createDevice(`simctl-e2e-${randomUUID()}`, DEVICE_NAME, sdk);
    assert.strictEqual(simctl.udid.length, 36);
    const sdkDevices = await simctl.getDevices(sdk);
    assert.ok(sdkDevices.some((device) => device.udid === simctl.udid));
  });

  it('should boot the device and wait until it is booted', async function () {
    await simctl.bootDevice();
    await simctl.startBootMonitor({timeout: BOOT_TIMEOUT_MS});
    // booting a booted simulator and monitoring it again are no-ops
    await assert.doesNotReject(simctl.bootDevice());
    await assert.doesNotReject(simctl.startBootMonitor({timeout: 10000}));
  });

  it('should add media to the booted device', async function () {
    assert.strictEqual((await simctl.addMedia(picturePath)).code, 0);
  });

  it('should shut the device down and delete it', async function () {
    await simctl.shutdownDevice();
    await assert.doesNotReject(simctl.shutdownDevice());
    await simctl.deleteDevice();
    const sdkDevices = await simctl.getDevices(sdk);
    assert.ok(!sdkDevices.some((device) => device.udid === simctl.udid));
    simctl.udid = null;
  });
});

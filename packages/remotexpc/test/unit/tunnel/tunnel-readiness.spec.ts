import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {TunnelReadinessCoordinator, TunnelReadinessTimeoutError} from '../../../src/lib/tunnel/tunnel-readiness.js';
import type {TunnelRegistryEntry} from '../../../src/lib/types.js';

function makeEntry(udid: string): TunnelRegistryEntry {
  const now = Date.now();
  return {
    udid,
    deviceId: 1,
    address: 'fd00::1',
    rsdPort: 12_345,
    services: {'com.apple.test': {port: '1'}},
    connectionType: 'USB',
    productId: 0,
    createdAt: now,
    lastUpdated: now,
  };
}

describe('TunnelReadinessCoordinator', function () {
  it('resolves only waiters for the published device', async function () {
    const coordinator = new TunnelReadinessCoordinator();
    const first = makeEntry('dev-1');
    const second = makeEntry('dev-2');

    const firstWait = coordinator.waitForReady(first.udid, 500);
    const secondWait = coordinator.waitForReady(second.udid, 500);
    coordinator.resolveReady(second.udid, second);
    coordinator.resolveReady(first.udid, first);

    assert.deepStrictEqual(await Promise.all([firstWait, secondWait]), [first, second]);
  });

  it('preserves waits when older callers still use markPending', async function () {
    const coordinator = new TunnelReadinessCoordinator();
    const entry = makeEntry('dev-2');

    const early = coordinator.waitForReady(entry.udid, 2000);
    coordinator.markPending(entry.udid);
    const late = coordinator.waitForReady(entry.udid, 2000);
    coordinator.markPending(entry.udid);

    coordinator.resolveReady(entry.udid, entry);

    assert.deepStrictEqual(await Promise.all([early, late]), [entry, entry]);
  });

  it('preserves each deadline when a tunnel goes pending again', async function (t) {
    t.mock.timers.enable({apis: ['setTimeout']});
    const coordinator = new TunnelReadinessCoordinator();
    const entry = makeEntry('dev-3');
    const short = coordinator.waitForReady(entry.udid, 100);
    const long = coordinator.waitForReady(entry.udid, 2000);

    t.mock.timers.tick(50);
    coordinator.markPending(entry.udid);
    t.mock.timers.tick(49);
    assert.strictEqual(
      await Promise.race([short, long, Promise.resolve(null)]),
      null,
      'both waits should still be pending',
    );

    t.mock.timers.tick(1);
    coordinator.resolveReady(entry.udid, entry);
    await assert.rejects(short, (error) => {
      assert.ok(error instanceof TunnelReadinessTimeoutError);
      assert.strictEqual(error.name, 'TunnelReadinessTimeoutError');
      return true;
    });
    assert.strictEqual(await long, entry);
  });

  it('removes expired waiters and drops the device queue after the last timeout', async function (t) {
    t.mock.timers.enable({apis: ['setTimeout']});
    const coordinator = new TunnelReadinessCoordinator();
    const udid = 'unplugged';
    const short = coordinator.waitForReady(udid, 100);
    const long = coordinator.waitForReady(udid, 2000);

    t.mock.timers.tick(100);
    await assert.rejects(short, TunnelReadinessTimeoutError);

    t.mock.timers.tick(1900);
    await assert.rejects(long, TunnelReadinessTimeoutError);
    assert.deepStrictEqual(coordinator, new TunnelReadinessCoordinator());
  });

  it('cancels the waits of all devices and accepts new ones', async function () {
    const coordinator = new TunnelReadinessCoordinator();
    const entry = makeEntry('dev-1');
    const cancelled = [entry.udid, entry.udid, 'dev-2'].map((udid) => coordinator.waitForReady(udid, 2000));

    coordinator.cancelAll();
    const next = coordinator.waitForReady(entry.udid, 2000);
    coordinator.resolveReady(entry.udid, entry);

    for (const wait of cancelled) {
      await assert.rejects(wait, TunnelReadinessTimeoutError);
    }
    assert.strictEqual(await next, entry);
  });
});

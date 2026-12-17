import assert from 'node:assert/strict';
import type {Socket} from 'node:net';
import {describe, it} from 'node:test';
import type {TestContext} from 'node:test';

import type {TunnelConnection} from 'appium-ios-tuntap';

import type * as TunnelModule from '../../../src/lib/tunnel/index.js';
import {mockImport} from '../../helpers/mock-module.js';

type TunnelManagerService = (typeof TunnelModule)['TunnelManager'];

const ADDRESS = 'fd00::1';
const SOCKET = {} as Socket;
const CREDENTIALS = {cert: 'cert', key: 'key'};

interface FakeTunnel {
  tunnel: TunnelConnection;
  closeCount: () => number;
}

function createFakeTunnel(): FakeTunnel {
  let closeCount = 0;
  return {
    tunnel: {
      Address: ADDRESS,
      RsdPort: 1234,
      tunnelManager: {} as TunnelConnection['tunnelManager'],
      closer: async () => {
        closeCount++;
      },
    },
    closeCount: () => closeCount,
  };
}

/**
 * Loads a fresh TunnelManager whose tuntap connects hand out the given tunnels in order.
 */
async function loadTunnelManager(t: TestContext, fakes: FakeTunnel[]): Promise<TunnelManagerService> {
  const queue = fakes.map(({tunnel}) => tunnel);
  const connect = async () => {
    const tunnel = queue.shift();
    if (!tunnel) {
      throw new Error('No fake tunnel left to connect');
    }
    return tunnel;
  };
  const mod = await mockImport<typeof TunnelModule>(t, '../../../src/lib/tunnel/index.js', import.meta.url, {
    'appium-ios-tuntap': {connectToTunnelLockdown: connect, connectToTunnelPsk: connect},
  });
  return mod.TunnelManager;
}

const closeMethods: Array<{
  name: string;
  close: (manager: TunnelManagerService, tunnel: TunnelConnection) => Promise<void>;
}> = [
  {name: 'a direct closer() call', close: async (_manager, tunnel) => await tunnel.closer()},
  {
    name: 'closeTunnelByAddress()',
    close: async (manager, tunnel) => await manager.closeTunnelByAddress(tunnel.Address),
  },
];

describe('TunnelManager', function () {
  it('reuses an open tunnel at the same address and closes the redundant one', async function (t) {
    const open = createFakeTunnel();
    const redundant = createFakeTunnel();
    const manager = await loadTunnelManager(t, [open, redundant]);

    await manager.getTunnel(SOCKET, CREDENTIALS);
    const reused = await manager.getTunnel(SOCKET, CREDENTIALS);

    assert.strictEqual(reused, open.tunnel);
    assert.strictEqual(redundant.closeCount(), 1);
    assert.strictEqual(open.closeCount(), 0);
  });

  for (const {name, close} of closeMethods) {
    describe(`after ${name}`, function () {
      it('reports the tunnel as closed', async function (t) {
        const old = createFakeTunnel();
        const manager = await loadTunnelManager(t, [old]);
        const tunnel = await manager.getTunnel(SOCKET, CREDENTIALS);

        await close(manager, tunnel);

        assert.strictEqual(old.closeCount(), 1);
        assert.strictEqual(manager.isTunnelOpen(ADDRESS), false);
        assert.strictEqual(manager.getTunnelByAddress(ADDRESS), null);
        assert.deepStrictEqual(manager.getActiveTunnels(), []);
      });

      it('returns the new tunnel when reconnecting at the same address', async function (t) {
        const old = createFakeTunnel();
        const fresh = createFakeTunnel();
        const manager = await loadTunnelManager(t, [old, fresh]);
        await close(manager, await manager.getTunnel(SOCKET, CREDENTIALS));

        const reconnected = await manager.getTunnel(SOCKET, CREDENTIALS);

        assert.strictEqual(reconnected, fresh.tunnel);
        assert.strictEqual(fresh.closeCount(), 0);
        assert.strictEqual(manager.isTunnelOpen(ADDRESS), true);
        assert.strictEqual(manager.getTunnelByAddress(ADDRESS), fresh.tunnel);
      });

      it('keeps the replacement active when the old tunnel is closed again later', async function (t) {
        const old = createFakeTunnel();
        const fresh = createFakeTunnel();
        const manager = await loadTunnelManager(t, [old, fresh]);
        const oldTunnel = await manager.getTunnel(SOCKET, CREDENTIALS);
        await close(manager, oldTunnel);
        await manager.getTunnel(SOCKET, CREDENTIALS);

        await oldTunnel.closer();

        assert.strictEqual(fresh.closeCount(), 0);
        assert.strictEqual(manager.isTunnelOpen(ADDRESS), true);
        assert.strictEqual(manager.getTunnelByAddress(ADDRESS), fresh.tunnel);
      });
    });
  }

  it('marks the Apple TV tunnel closed after a direct closer() call', async function (t) {
    const old = createFakeTunnel();
    const fresh = createFakeTunnel();
    const manager = await loadTunnelManager(t, [old, fresh]);
    const tunnel = await manager.getTunnelPsk(SOCKET, {} as Parameters<TunnelManagerService['getTunnelPsk']>[1]);

    await tunnel.closer();

    assert.strictEqual(manager.isTunnelOpen(ADDRESS), false);
    assert.strictEqual(
      await manager.getTunnelPsk(SOCKET, {} as Parameters<TunnelManagerService['getTunnelPsk']>[1]),
      fresh.tunnel,
    );
  });
});

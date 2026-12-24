import assert from 'node:assert/strict';
import type {Socket} from 'node:net';
import {describe, it} from 'node:test';
import type {TestContext} from 'node:test';

import type {TunnelConnection} from 'appium-ios-tuntap';

import type * as TunnelModule from '../../../src/lib/tunnel/index.js';
import {mockImport} from '../../helpers/mock-module.js';

type TunnelManagerService = (typeof TunnelModule)['TunnelManager'];

const ADDRESS = 'fd00::1';
const OTHER_ADDRESS = 'fd00::2';
const SOCKET = {} as Socket;
const CREDENTIALS = {cert: 'cert', key: 'key'};
const PSK_CREDENTIALS = {} as Parameters<TunnelManagerService['getTunnelPsk']>[1];

interface FakeTunnel {
  tunnel: TunnelConnection;
  closeCount: () => number;
  onDead?: (reason: string) => void;
  die: (reason: string) => void;
  deathWhileConnecting?: string;
}

interface FakeTunnelOptions {
  address?: string;
  closeError?: Error;
  closeGate?: Promise<void>;
  deathWhileConnecting?: string;
}

/**
 * Creates a fake tuntap tunnel. Its close does not finish until `closeGate` settles, and
 * `deathWhileConnecting` is reported through `onDead` before its connect resolves.
 */
function createFakeTunnel({
  address = ADDRESS,
  closeError,
  closeGate,
  deathWhileConnecting,
}: FakeTunnelOptions = {}): FakeTunnel {
  let closeCount = 0;
  const fake: FakeTunnel = {
    tunnel: {
      Address: address,
      RsdPort: 1234,
      tunnelManager: {} as TunnelConnection['tunnelManager'],
      closer: async () => {
        closeCount++;
        await closeGate;
        if (closeError) {
          throw closeError;
        }
      },
    },
    closeCount: () => closeCount,
    die: (reason) => {
      assert.ok(fake.onDead, 'the tunnel was connected without an onDead handler');
      fake.onDead(reason);
    },
    deathWhileConnecting,
  };
  return fake;
}

/**
 * Loads a fresh TunnelManager whose tuntap connects hand out the given tunnels in order and keep
 * the `onDead` each was connected with, so tests can simulate a forwarder death.
 */
async function loadTunnelManager(t: TestContext, fakes: FakeTunnel[]): Promise<TunnelManagerService> {
  const queue = [...fakes];
  const connect = async (
    _socket: Socket,
    _credentials: unknown,
    options?: Parameters<TunnelManagerService['getTunnel']>[2],
  ) => {
    const fake = queue.shift();
    if (!fake) {
      throw new Error('No fake tunnel left to connect');
    }
    fake.onDead = options?.onDead;
    if (fake.deathWhileConnecting) {
      fake.die(fake.deathWhileConnecting);
    }
    return fake.tunnel;
  };
  const mod = await mockImport<typeof TunnelModule>(t, '../../../src/lib/tunnel/index.js', import.meta.url, {
    'appium-ios-tuntap': {connectToTunnelLockdown: connect, connectToTunnelPsk: connect},
  });
  return mod.TunnelManager;
}

const closeMethods: Array<{
  name: string;
  close: (manager: TunnelManagerService, tunnel: TunnelConnection, fake: FakeTunnel) => Promise<void>;
}> = [
  {name: 'a direct closer() call', close: async (_manager, tunnel) => await tunnel.closer()},
  {
    name: 'closeTunnelByAddress()',
    close: async (manager, tunnel) => await manager.closeTunnelByAddress(tunnel.Address),
  },
  {name: 'a forwarder death', close: async (_manager, _tunnel, fake) => fake.die('forwarder exited')},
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

        await close(manager, tunnel, old);

        assert.strictEqual(manager.isTunnelOpen(ADDRESS), false);
        assert.strictEqual(manager.getTunnelByAddress(ADDRESS), null);
        assert.deepStrictEqual(manager.getActiveTunnels(), []);
      });

      it('returns the new tunnel when reconnecting at the same address', async function (t) {
        const old = createFakeTunnel();
        const fresh = createFakeTunnel();
        const manager = await loadTunnelManager(t, [old, fresh]);
        await close(manager, await manager.getTunnel(SOCKET, CREDENTIALS), old);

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
        await close(manager, oldTunnel, old);
        await manager.getTunnel(SOCKET, CREDENTIALS);

        await oldTunnel.closer();

        assert.strictEqual(fresh.closeCount(), 0);
        assert.strictEqual(manager.isTunnelOpen(ADDRESS), true);
        assert.strictEqual(manager.getTunnelByAddress(ADDRESS), fresh.tunnel);
      });
    });
  }

  it('closes the tunnel once through closeTunnelByAddress()', async function (t) {
    const old = createFakeTunnel();
    const manager = await loadTunnelManager(t, [old]);
    await manager.getTunnel(SOCKET, CREDENTIALS);

    await manager.closeTunnelByAddress(ADDRESS);

    assert.strictEqual(old.closeCount(), 1);
  });

  it("passes a forwarder death reason to the caller's onDead", async function (t) {
    const old = createFakeTunnel();
    const manager = await loadTunnelManager(t, [old]);
    const reasons: string[] = [];
    await manager.getTunnel(SOCKET, CREDENTIALS, {onDead: (reason) => reasons.push(reason)});

    old.die('forwarder exited');

    assert.deepStrictEqual(reasons, ['forwarder exited']);
  });

  it('returns the fresh tunnel when getTunnel() runs while a close is unfinished', async function (t) {
    const gate = Promise.withResolvers<void>();
    const closing = createFakeTunnel({closeGate: gate.promise});
    const fresh = createFakeTunnel();
    const manager = await loadTunnelManager(t, [closing, fresh]);
    const tunnel = await manager.getTunnel(SOCKET, CREDENTIALS);

    const close = tunnel.closer();
    const reconnected = await manager.getTunnel(SOCKET, CREDENTIALS);
    gate.resolve();
    await close;

    assert.strictEqual(reconnected, fresh.tunnel);
    assert.strictEqual(fresh.closeCount(), 0);
    assert.strictEqual(manager.isTunnelOpen(ADDRESS), true);
    assert.strictEqual(manager.getTunnelByAddress(ADDRESS), fresh.tunnel);
  });

  it('marks the tunnel closed when it dies before connect resolves', async function (t) {
    const dying = createFakeTunnel({deathWhileConnecting: 'handshake lost'});
    const fresh = createFakeTunnel();
    const manager = await loadTunnelManager(t, [dying, fresh]);
    const reasons: string[] = [];

    const tunnel = await manager.getTunnel(SOCKET, CREDENTIALS, {onDead: (reason) => reasons.push(reason)});

    assert.strictEqual(tunnel, dying.tunnel);
    assert.deepStrictEqual(reasons, ['handshake lost']);
    assert.strictEqual(manager.isTunnelOpen(ADDRESS), false);
    assert.strictEqual(await manager.getTunnel(SOCKET, CREDENTIALS), fresh.tunnel);
  });

  it('marks the tunnel closed and rethrows when its closer rejects', async function (t) {
    const failing = createFakeTunnel({closeError: new Error('close failed')});
    const manager = await loadTunnelManager(t, [failing]);
    const tunnel = await manager.getTunnel(SOCKET, CREDENTIALS);

    await assert.rejects(tunnel.closer(), {message: 'close failed'});

    assert.strictEqual(manager.isTunnelOpen(ADDRESS), false);
  });

  it('closeAllTunnels() skips a tunnel closed directly and closes the rest', async function (t) {
    const closedFirst = createFakeTunnel();
    const stillOpen = createFakeTunnel({address: OTHER_ADDRESS});
    const manager = await loadTunnelManager(t, [closedFirst, stillOpen]);
    const tunnel = await manager.getTunnel(SOCKET, CREDENTIALS);
    await manager.getTunnel(SOCKET, CREDENTIALS);
    await tunnel.closer();

    await manager.closeAllTunnels();

    assert.strictEqual(closedFirst.closeCount(), 1);
    assert.strictEqual(stillOpen.closeCount(), 1);
    assert.deepStrictEqual(manager.getActiveTunnels(), []);
  });

  for (const {name, close} of closeMethods) {
    it(`marks the Apple TV tunnel closed after ${name}`, async function (t) {
      const old = createFakeTunnel();
      const fresh = createFakeTunnel();
      const manager = await loadTunnelManager(t, [old, fresh]);
      const tunnel = await manager.getTunnelPsk(SOCKET, PSK_CREDENTIALS);

      await close(manager, tunnel, old);

      assert.strictEqual(manager.isTunnelOpen(ADDRESS), false);
      assert.strictEqual(await manager.getTunnelPsk(SOCKET, PSK_CREDENTIALS), fresh.tunnel);
    });
  }
});

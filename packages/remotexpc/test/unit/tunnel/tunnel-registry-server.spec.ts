import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {Server} from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import {text} from 'node:stream/consumers';
import {type TestContext, afterEach, beforeEach, describe, it} from 'node:test';

import {TunnelReadinessCoordinator} from '../../../src/lib/tunnel/tunnel-readiness.js';
import type * as TunnelRegistryServerModule from '../../../src/lib/tunnel/tunnel-registry-server.js';
import type {TunnelRegistry, TunnelRegistryEntry} from '../../../src/lib/types.js';
import {mockImport} from '../../helpers/mock-module.js';

type TunnelRegistryServer = TunnelRegistryServerModule.TunnelRegistryServer;

// Keeps the test from persisting its port to the real strongbox file that live tunnels write.
const STRONGBOX_MOCK = {
  '@appium/strongbox': {
    strongbox: () => ({}),
    BaseItem: class {
      async write() {}
    },
  },
};

describe('TunnelRegistryServer', function () {
  let server: TunnelRegistryServer;
  let readiness: TunnelReadinessCoordinator;
  let startTunnelRegistryServer: typeof TunnelRegistryServerModule.startTunnelRegistryServer;
  const testPort = 4724;

  // Test data
  const testRegistry = {
    tunnels: {
      'test-udid-123': {
        udid: 'test-udid-123',
        deviceId: 1,
        address: '127.0.0.1',
        rsdPort: 58783,
        services: {
          'com.apple.afc.shim.remote': {port: '49374'},
        },
        catalogUpdatedAt: Date.now(),
        connectionType: 'USB',
        productId: 12345,
        createdAt: Date.now(),
        lastUpdated: Date.now(),
      },
    },
    metadata: {
      lastUpdated: new Date().toISOString(),
      totalTunnels: 1,
      activeTunnels: 1,
    },
  };

  beforeEach(async function (t) {
    if (!('mock' in t)) {
      throw new Error('beforeEach hook did not receive a TestContext');
    }
    ({startTunnelRegistryServer} = await mockImport<typeof TunnelRegistryServerModule>(
      t,
      '../../../src/lib/tunnel/tunnel-registry-server.js',
      import.meta.url,
      STRONGBOX_MOCK,
    ));
    readiness = new TunnelReadinessCoordinator();
    server = await startTunnelRegistryServer(structuredClone(testRegistry), testPort, {readiness});
  });

  afterEach(async function () {
    if (server) {
      await server.stop();
    }
  });

  describe('GET /remotexpc/tunnels', function () {
    it('should return all tunnels', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels`);
      const data = (await response.json()) as TunnelRegistry;

      assert.strictEqual(response.status, 200);
      assert.ok('tunnels' in data);
      assert.ok('metadata' in data);
      assert.ok('test-udid-123' in data.tunnels);
    });
  });

  describe('GET /remotexpc/tunnels/metadata', function () {
    it('should return registry metadata', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/metadata`);
      const data = (await response.json()) as TunnelRegistry['metadata'] & {
        status: string;
      };

      assert.strictEqual(response.status, 200);
      assert.ok('totalTunnels' in data);
      assert.ok('activeTunnels' in data);
      assert.ok('lastUpdated' in data);
      assert.strictEqual(data.totalTunnels, 1);
      assert.strictEqual(data.activeTunnels, 1);
    });
  });

  describe('GET /remotexpc/tunnels/:udid', function () {
    const udid = 'test-udid-123';
    const url = `http://127.0.0.1:${testPort}/remotexpc/tunnels/${udid}`;
    const replacement = {...testRegistry.tunnels[udid], address: 'fd00::2'};
    const headers = {Connection: 'close'};

    /** Send a long poll for the removed tunnel and return once it has joined the real wait queue. */
    async function startPoll(t: TestContext, waitMs: number, init?: RequestInit) {
      server.removeTunnelEntry(udid);
      const waiting = Promise.withResolvers<void>();
      const waitForReady = readiness.waitForReady.bind(readiness);
      t.mock.method(readiness, 'waitForReady', (id: string, waitMs: number) => {
        const result = waitForReady(id, waitMs);
        waiting.resolve();
        return result;
      });

      const pending = fetch(`${url}?waitMs=${waitMs}`, init);
      assert.strictEqual(await Promise.race([waiting.promise, pending]), undefined, 'GET returned before waiting');
      return {pending};
    }

    async function pollDuringReconnect(t: TestContext, reconnect: () => void | Promise<void>) {
      const {pending} = await startPoll(t, 2000, {headers});
      await reconnect();
      const response = await pending;
      assert.strictEqual(response.status, 200);
      assert.partialDeepStrictEqual(await response.json(), {
        udid,
        address: replacement.address,
        services: replacement.services,
      });
    }

    it('keeps waiting through tunnel removal and an empty service catalog', async function (t) {
      await pollDuringReconnect(t, () => {
        server.markTunnelPending(udid);
        server.upsertReadyEntry(udid, {...replacement, services: {}});
        server.removeTunnelEntry(udid);
        server.markTunnelPending(udid);
        server.upsertReadyEntry(udid, replacement);
      });
    });

    it('waits for a non-empty service catalog when a tunnel is published by PUT', async function (t) {
      await pollDuringReconnect(t, async () => {
        for (const services of [{}, replacement.services]) {
          const response = await fetch(url, {method: 'PUT', headers, body: JSON.stringify({...replacement, services})});
          assert.strictEqual(response.status, 200);
          assert.partialDeepStrictEqual(await response.json(), {success: true});
        }
      });
    });

    it('returns 408 when the wait expires without a ready tunnel', async function () {
      server.removeTunnelEntry(udid);
      const response = await fetch(`${url}?waitMs=10`, {headers});
      assert.strictEqual(response.status, 408);
      assert.deepStrictEqual(await response.json(), {status: 'NOT_READY'});
    });

    it('ends a waiting long poll with 408 when the server stops', {timeout: 3000}, async function (t) {
      const {pending} = await startPoll(t, 10_000);
      await server.stop();
      const response = await pending;
      assert.strictEqual(response.status, 408);
      assert.deepStrictEqual(await response.json(), {status: 'NOT_READY'});
      server = await startTunnelRegistryServer(structuredClone(testRegistry), testPort, {readiness});
    });

    it('does not report unexpected readiness errors as timeouts', async function (t) {
      server.removeTunnelEntry(udid);
      t.mock.method(readiness, 'waitForReady', async () => {
        throw new Error('Unexpected readiness failure');
      });
      const response = await fetch(`${url}?waitMs=2000`, {headers});
      assert.strictEqual(response.status, 500);
      const data = (await response.json()) as {error: string};
      assert.ok(data.error);
    });

    it('should return tunnel by UDID', async function () {
      const response = await fetch(url, {headers});
      const data = (await response.json()) as TunnelRegistryEntry;

      assert.strictEqual(response.status, 200);
      assert.strictEqual(data.udid, udid);
      assert.strictEqual(data.deviceId, 1);
    });

    it('should return 404 for non-existent UDID', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/non-existent`);
      const data = (await response.json()) as {error: string};

      assert.strictEqual(response.status, 404);
      assert.ok('error' in data);
      assert.ok(data.error.includes('Tunnel not found'));
    });

    it('returns 404 for an empty or malformed catalog when waitMs=0', async function () {
      for (const services of [{}, null, [{}]]) {
        server.upsertReadyEntry(udid, {...replacement, services} as TunnelRegistryEntry);
        const response = await fetch(`${url}?waitMs=0`, {headers});
        const data = (await response.json()) as {error: string};

        assert.strictEqual(response.status, 404);
        assert.ok(data.error.includes('Tunnel not found'));
      }
    });
  });

  describe('POST /remotexpc/tunnels/:udid/refresh-services', function () {
    const refreshPort = testPort + 2;
    const udid = 'refresh-udid';
    const url = `http://127.0.0.1:${refreshPort}/remotexpc/tunnels/${udid}`;
    const entry = {...testRegistry.tunnels['test-udid-123'], udid, address: 'fd00::1'};
    const firstCatalog = {'com.apple.dvt.shim.remote': {port: '1111'}};
    const secondCatalog = {'com.apple.dvt.shim.remote': {port: '2222'}};
    const headers = {Connection: 'close'};
    const refresh = () => fetch(`${url}/refresh-services`, {method: 'POST', headers});

    async function put(entry: TunnelRegistryEntry) {
      const response = await fetch(url, {method: 'PUT', headers, body: JSON.stringify(entry)});
      assert.strictEqual(response.status, 200);
    }

    /**
     * Hold the first lookup until the change completes, then let it succeed or fail with `lookupError`.
     * Returns the POST response and a fresh GET, which must match unless the refresh failed.
     */
    async function refreshDuring(change?: (server: TunnelRegistryServer) => void | Promise<void>, lookupError?: Error) {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const registry = {tunnels: {[udid]: structuredClone(entry)}, metadata: testRegistry.metadata};
      let first = true;
      const refreshServer = await startTunnelRegistryServer(registry, refreshPort, {
        refreshServices: async (_udid, current) => {
          if (!first) {
            return {...current, services: secondCatalog};
          }
          first = false;
          started.resolve();
          await release.promise;
          if (lookupError) {
            throw lookupError;
          }
          return {...current, services: firstCatalog, catalogUpdatedAt: Date.now()};
        },
      });

      const pending = refresh();
      try {
        const earlyResponse = await Promise.race([started.promise, pending]);
        assert.strictEqual(earlyResponse, undefined, 'Refresh returned before discovery');
        await change?.(refreshServer);
        release.resolve();
        const response = await pending;
        const storedResponse = await fetch(url, {headers});
        const result = {status: response.status, data: await response.json()};
        const stored = {status: storedResponse.status, data: await storedResponse.json()};
        if (result.status !== 500) {
          assert.deepStrictEqual(stored, result);
        }
        return {...result, stored};
      } finally {
        release.resolve();
        await refreshServer.stop();
      }
    }

    it('should refresh and return the updated catalog', async function () {
      const {status, data} = await refreshDuring();
      assert.strictEqual(status, 200);
      assert.deepStrictEqual((data as TunnelRegistryEntry).services, firstCatalog);
    });

    it('does not restore a tunnel removed during discovery', async function () {
      const {status} = await refreshDuring((server) => server.removeTunnelEntry(udid));
      assert.strictEqual(status, 404);
    });

    it('does not mark a pending replacement ready', async function () {
      const {status} = await refreshDuring(() => put({...entry, address: 'fd00::2', services: {}}));
      assert.strictEqual(status, 404);
    });

    for (const [operation, address, rsdPort] of [
      ['reconnect', 'fd00::2', entry.rsdPort],
      ['reconnect', entry.address, entry.rsdPort],
      ['PUT', entry.address, entry.rsdPort + 1],
      ['in-place update', 'fd00::2', entry.rsdPort],
      ['in-place update', entry.address, entry.rsdPort + 1],
    ] as const) {
      it(`preserves [${address}]:${rsdPort} after ${operation} during discovery`, async function () {
        const replacement = {...entry, address, rsdPort, services: secondCatalog};
        const {status, data} = await refreshDuring(async (server) => {
          if (operation === 'PUT') {
            await put(replacement);
          } else if (operation === 'in-place update') {
            Object.assign(server.getRegistry().tunnels[udid], replacement);
          } else {
            server.removeTunnelEntry(udid);
            server.upsertReadyEntry(udid, replacement);
          }
        });

        assert.strictEqual(status, 200);
        assert.partialDeepStrictEqual(data, {address, rsdPort, services: secondCatalog});
      });
    }

    it('returns 404 when the lookup fails after the tunnel was removed', async function () {
      const {status} = await refreshDuring((server) => server.removeTunnelEntry(udid), new Error('Tunnel closed'));
      assert.strictEqual(status, 404);
    });

    it('returns the replacement when the lookup fails after a reconnect', async function () {
      const replacement = {...entry, address: 'fd00::2', services: secondCatalog};
      const {status, data} = await refreshDuring((server) => {
        server.removeTunnelEntry(udid);
        server.upsertReadyEntry(udid, replacement);
      }, new Error('Tunnel closed'));

      assert.strictEqual(status, 200);
      assert.partialDeepStrictEqual(data, {address: 'fd00::2', services: secondCatalog});
    });

    it('returns 500 and keeps the entry when the lookup fails for the current tunnel', async function () {
      const {status, stored} = await refreshDuring(undefined, new Error('Lookup failed'));
      assert.strictEqual(status, 500);
      assert.strictEqual(stored.status, 200);
      assert.partialDeepStrictEqual(stored.data, entry);
    });

    it('returns the same catalog to both callers when the second refresh finishes first', async function () {
      const {status, data} = await refreshDuring(async () => {
        const second = await refresh();
        assert.strictEqual(second.status, 200);
        assert.deepStrictEqual(((await second.json()) as TunnelRegistryEntry).services, secondCatalog);
      });

      assert.strictEqual(status, 200);
      assert.deepStrictEqual((data as TunnelRegistryEntry).services, secondCatalog);
    });

    it('returns 408 to a long poll that arrives on a busy connection during stop', {timeout: 3000}, async function () {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const registry = {tunnels: {[udid]: structuredClone(entry)}, metadata: testRegistry.metadata};
      const busyServer = await startTunnelRegistryServer(registry, refreshPort, {
        refreshServices: async (_udid, current) => {
          started.resolve();
          await release.promise;
          return current;
        },
      });
      const {server: httpServer} = busyServer as unknown as {server: Server};
      const socket = net.connect({host: '127.0.0.1', port: refreshPort});
      const replies = text(socket);
      const send = (request: string) => socket.write(`${request} HTTP/1.1\r\nHost: localhost\r\n\r\n`);

      try {
        send(`POST /remotexpc/tunnels/${udid}/refresh-services`);
        await started.promise;
        const stopped = busyServer.stop();
        const arrived = once(httpServer, 'request');
        send('GET /remotexpc/tunnels/unplugged?waitMs=10000');
        await arrived;
        release.resolve();
        await stopped;
        const statuses = [...(await replies).matchAll(/HTTP\/1\.1 (\d+)/g)].map(([, status]) => status);
        assert.deepStrictEqual(statuses, ['200', '408']);
      } finally {
        release.resolve();
        socket.destroy();
      }
    });
  });

  describe('GET /remotexpc/tunnels/device/:deviceId', function () {
    it('should return tunnel by device ID', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/device/1`);
      const data = (await response.json()) as TunnelRegistryEntry;

      assert.strictEqual(response.status, 200);
      assert.strictEqual(data.udid, 'test-udid-123');
      assert.strictEqual(data.deviceId, 1);
    });

    it('should return 404 for non-existent device ID', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/device/999`);
      const data = (await response.json()) as {error: string};

      assert.strictEqual(response.status, 404);
      assert.ok('error' in data);
      assert.ok(data.error.includes('Tunnel not found'));
    });

    it('should return 400 for invalid device ID', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/device/invalid`);
      const data = (await response.json()) as {error: string};

      assert.strictEqual(response.status, 400);
      assert.ok('error' in data);
      assert.strictEqual(data.error, 'Invalid device ID');
    });
  });

  describe('PUT /remotexpc/tunnels/:udid', function () {
    it('should update tunnel', async function () {
      const updateData = {
        ...testRegistry.tunnels['test-udid-123'],
        rsdPort: 58784,
      };

      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/test-udid-123`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(updateData),
      });
      const data = (await response.json()) as {
        success: boolean;
        tunnel: TunnelRegistryEntry;
      };

      assert.strictEqual(response.status, 200);
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.tunnel.rsdPort, 58784);
    });

    it('should return 400 for UDID mismatch', async function () {
      const updateData = {
        ...testRegistry.tunnels['test-udid-123'],
        udid: 'different-udid',
      };

      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/test-udid-123`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(updateData),
      });
      const data = (await response.json()) as {error: string};

      assert.strictEqual(response.status, 400);
      assert.ok('error' in data);
      assert.ok(data.error.includes('UDID mismatch'));
    });

    it('should return 400 for invalid JSON', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/remotexpc/tunnels/test-udid-123`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: 'invalid json',
      });
      const data = (await response.json()) as {error: string};

      assert.strictEqual(response.status, 400);
      assert.ok('error' in data);
    });
  });

  describe('Unknown routes', function () {
    it('should return 404 for unknown routes', async function () {
      const response = await fetch(`http://127.0.0.1:${testPort}/unknown/route`);
      const data = (await response.json()) as {error: string};

      assert.strictEqual(response.status, 404);
      assert.strictEqual(data.error, 'Not found');
    });
  });

  describe('bind address', function () {
    it('should only listen on localhost, not on all interfaces', async function () {
      // The API exposes unauthenticated writes (PUT /:udid); the server must not
      // accept connections arriving on non-loopback interfaces.
      // Node reports family as 'IPv4' on some versions and 4 on others
      const lanAddress = Object.values(os.networkInterfaces())
        .flat()
        .find((info) => {
          const family = info?.family as string | number | undefined;
          return family === 'IPv4' || family === 4 ? !info?.internal : false;
        })?.address;
      if (!lanAddress) {
        // No non-loopback interface on this machine; nothing to probe
        return;
      }

      await new Promise<void>((resolve, reject) => {
        const socket = net.connect({host: lanAddress, port: testPort, timeout: 500});
        const cleanup = (): void => {
          socket.removeAllListeners();
          socket.destroy();
        };
        socket.once('connect', () => {
          cleanup();
          reject(new Error(`Server unexpectedly accepted a connection on non-loopback address ${lanAddress}`));
        });
        const onRefusal = (): void => {
          cleanup();
          resolve();
        };
        socket.once('error', onRefusal);
        socket.once('timeout', onRefusal);
      });
    });
  });
});

import assert from 'node:assert/strict';
import {type TestContext, describe, it} from 'node:test';

import * as sinon from 'sinon';

import type * as RegistryScript from '../../../scripts/lib/tunnel-registry.mjs';
import {TunnelRegistryServer} from '../../../src/lib/tunnel/tunnel-registry-server.js';
import type * as Discovery from '../../../src/lib/tunnel/tunnel-rsd-discovery.js';
import {mockImport} from '../../helpers/mock-module.js';

/** Each fake RSD connection advertises its connection number as the service port. */
async function loadDiscovery(t: TestContext) {
  const connect = sinon.stub().resolves();
  const close = sinon.spy(async () => {});

  class FakeRsdClient {
    private port = '';

    constructor(private readonly endpoint: [string, number]) {}

    async connect() {
      this.port = String(connect.callCount + 1);
      await connect(this.endpoint);
    }

    getServices() {
      return [{serviceName: 'com.apple.test', port: this.port}];
    }

    close = close;
  }

  const discovery = await mockImport<typeof Discovery>(
    t,
    '../../../src/lib/tunnel/tunnel-rsd-discovery.js',
    import.meta.url,
    {
      '../../../src/lib/remote-xpc/rsd-service-catalog-client.js': {RsdServiceCatalogClient: FakeRsdClient},
    },
  );
  return {...discovery, connect, close};
}

describe('tunnel-rsd-discovery', function () {
  it('discovers services and always closes the RSD connection', async function (t) {
    const {discoverServices, servicesToCatalog, connect, close} = await loadDiscovery(t);
    const services = await discoverServices('udid-1', 'fd00::1', 5555);

    assert.strictEqual(services.length, 1);
    assert.strictEqual(connect.calledOnce, true);
    assert.strictEqual(close.calledOnce, true);
    assert.strictEqual(servicesToCatalog(services)['com.apple.test']?.port, '1');
  });

  it('shares concurrent lookups only for the same UDID, address and RSD port', async function (t) {
    const {discoverServices, connect, close} = await loadDiscovery(t);
    const release = Promise.withResolvers<void>();
    connect.returns(release.promise);
    const lookups = Promise.all([
      discoverServices('udid-1', 'fd00::1', 1111),
      discoverServices('udid-1', 'fd00::2', 1111),
      discoverServices('udid-1', 'fd00::1', 2222),
      discoverServices('udid-2', 'fd00::1', 1111),
      discoverServices('udid-1', 'fd00::1', 1111),
    ]);
    release.resolve();
    const results = await lookups;

    assert.deepStrictEqual(
      connect.args.map(([endpoint]) => endpoint),
      [
        ['fd00::1', 1111],
        ['fd00::2', 1111],
        ['fd00::1', 2222],
        ['fd00::1', 1111],
      ],
    );
    assert.deepStrictEqual(
      results.map(([service]) => service.port),
      ['1', '2', '3', '4', '1'],
    );
    assert.strictEqual(close.callCount, 4);
  });

  it('isolates a reconnect at the same endpoint and clears failed lookups for retry', async function (t) {
    const {discoverServices, connect, close} = await loadDiscovery(t);
    connect.onFirstCall().rejects(new Error('Tunnel closed'));
    const original = {};
    const replacement = {};
    const discover = (tunnel: object) => discoverServices('udid-1', 'fd00::1', 1111, tunnel);
    const [, first, second] = await Promise.all([
      assert.rejects(discover(original), /Tunnel closed/),
      discover(replacement),
      discover(replacement),
    ]);
    assert.strictEqual(first[0].port, '2');
    assert.deepStrictEqual(first, second);
    assert.strictEqual(connect.callCount, 2);

    const retry = await discover(original);
    assert.strictEqual(retry[0].port, '3');
    assert.strictEqual(close.callCount, 3);
  });

  it('scopes script refreshes to the entry and reconnects to the new tunnel at the same endpoint', async function (t) {
    const {discoverServices, servicesToCatalog} = await loadDiscovery(t);
    const {refreshServiceCatalog, publishDiscoveredTunnelEntry} = await mockImport<typeof RegistryScript>(
      t,
      '../../../scripts/lib/tunnel-registry.mjs',
      import.meta.url,
      {'appium-ios-remotexpc': {discoverServices, servicesToCatalog}},
    );
    const registryServer = new TunnelRegistryServer(undefined, 0);
    const entry = {
      udid: 'udid-1',
      address: 'fd00::1',
      rsdPort: 1111,
      deviceId: 1,
      connectionType: 'USB',
      productId: 0,
      createdAt: 0,
      lastUpdated: 0,
      services: {},
    };
    const {udid, address, rsdPort} = entry;
    const tunnel = {Address: address, RsdPort: rsdPort};
    const log = {info() {}, warn() {}};
    const [entryServices, tunnelServices, refreshed] = await Promise.all([
      discoverServices(udid, address, rsdPort, entry),
      discoverServices(udid, address, rsdPort, tunnel),
      refreshServiceCatalog(udid, entry, log),
      publishDiscoveredTunnelEntry({
        registryServer,
        result: {tunnel},
        getUdid: () => udid,
        buildEntry: () => ({...entry}),
        log,
      }),
    ]);

    assert.notDeepStrictEqual(entryServices, tunnelServices);
    assert.deepStrictEqual(refreshed.services, servicesToCatalog(entryServices));
    assert.deepStrictEqual(registryServer.getRegistry().tunnels[udid].services, servicesToCatalog(tunnelServices));
  });
});

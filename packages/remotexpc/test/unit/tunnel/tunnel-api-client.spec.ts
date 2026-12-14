import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import * as sinon from 'sinon';

import {TunnelAvailabilityError} from '../../../src/lib/tunnel/errors.js';
import {TunnelApiClient} from '../../../src/lib/tunnel/tunnel-api-client.js';
import type {TunnelRegistry, TunnelRegistryEntry} from '../../../src/lib/types.js';

const BASE_URL = 'http://127.0.0.1:42314/remotexpc/tunnels';
const UDID = '00008110-001A2B3C4D5E801E';

const ENTRY: TunnelRegistryEntry = {
  udid: UDID,
  deviceId: 7,
  address: 'fd7b:9f3c:21a4::1',
  rsdPort: 58_783,
  services: {'com.apple.afc.shim.remote': {port: '49374'}},
  catalogUpdatedAt: 1_765_500_000_000,
  connectionType: 'USB',
  productId: 4776,
  createdAt: 1_765_499_000_000,
  lastUpdated: 1_765_500_000_000,
};

const REGISTRY: TunnelRegistry = {
  tunnels: {[UDID]: ENTRY},
  metadata: {lastUpdated: '2026-12-12T00:00:00.000Z', totalTunnels: 1, activeTunnels: 1},
};

/** Mirrors `sendJSON` of the tunnel registry server, which adds the HTTP status text to every body. */
function serverResponse(status: number, statusText: string, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify({status: statusText, ...body}), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const notFound = () => serverResponse(404, 'Not Found', {error: `Tunnel not found for UDID: ${UDID}`});
const registryServerError = () => serverResponse(500, 'Internal Server Error', {error: 'Failed to get tunnels'});
const serverError = () => serverResponse(500, 'Internal Server Error', {error: 'Failed to get tunnel'});

describe('TunnelApiClient', function () {
  let fetchStub: sinon.SinonStub;

  beforeEach(function () {
    fetchStub = sinon.stub(globalThis, 'fetch');
  });

  afterEach(function () {
    sinon.restore();
  });

  function requestedUrl(call = 0): string {
    return String(fetchStub.getCall(call).args[0]);
  }

  describe('getTunnelByUdid', function () {
    it('returns the entry from GET /tunnels/:udid', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY}));
      const entry = await new TunnelApiClient(BASE_URL).getTunnelByUdid(UDID);
      assert.ok(entry);
      // the body also carries the `status` text that `sendJSON` adds
      assert.partialDeepStrictEqual(entry, ENTRY);
      assert.strictEqual(requestedUrl(), `${BASE_URL}/${UDID}`);
    });

    it('returns null on 404', async function () {
      fetchStub.resolves(notFound());
      assert.strictEqual(await new TunnelApiClient(BASE_URL, {strict: true}).getTunnelByUdid(UDID), null);
    });

    it('returns null on 408 from a long poll that ran out', async function () {
      fetchStub.resolves(serverResponse(408, 'Request Timeout', {status: 'NOT_READY'}));
      const client = new TunnelApiClient(BASE_URL, {strict: true});
      assert.strictEqual(await client.getTunnelByUdid(UDID, {waitMs: 3000}), null);
    });

    it('sends waitMs as a query parameter when it is positive', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY}));
      await new TunnelApiClient(BASE_URL).getTunnelByUdid(UDID, {waitMs: 3000});
      assert.strictEqual(requestedUrl(), `${BASE_URL}/${UDID}?waitMs=3000`);
    });

    it('sends no waitMs query parameter when waitMs is 0', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY}));
      await new TunnelApiClient(BASE_URL).getTunnelByUdid(UDID, {waitMs: 0});
      assert.strictEqual(requestedUrl(), `${BASE_URL}/${UDID}`);
    });

    it('throws a TunnelAvailabilityError on the 400 the server sends for waitMs above its cap when strict', async function () {
      fetchStub.resolves(serverResponse(400, 'Bad Request', {error: 'Invalid waitMs query parameter'}));
      const client = new TunnelApiClient(BASE_URL, {strict: true});
      await assert.rejects(client.getTunnelByUdid(UDID, {waitMs: 60_001}), (err: Error) => {
        assert.ok(err instanceof TunnelAvailabilityError);
        assert.ok(err.message.includes('400'));
        return true;
      });
      assert.strictEqual(requestedUrl(), `${BASE_URL}/${UDID}?waitMs=60001`);
    });

    it('returns null on 500 when not strict', async function () {
      fetchStub.resolves(serverError());
      assert.strictEqual(await new TunnelApiClient(BASE_URL).getTunnelByUdid(UDID), null);
    });

    it('throws a TunnelAvailabilityError naming the udid and status on 500 when strict', async function () {
      fetchStub.resolves(serverError());
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).getTunnelByUdid(UDID), (err: Error) => {
        assert.ok(err instanceof TunnelAvailabilityError);
        assert.ok(err.message.includes(UDID));
        assert.ok(err.message.includes('500'));
        return true;
      });
    });

    it('throws a TunnelAvailabilityError with the request URL and the original error when fetch fails and strict', async function () {
      const cause = new TypeError('fetch failed');
      fetchStub.rejects(cause);
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).getTunnelByUdid(UDID), (err: Error) => {
        assert.ok(err instanceof TunnelAvailabilityError);
        assert.ok(err.message.includes(`${BASE_URL}/${UDID}`));
        let reason: unknown = err.cause;
        while (reason instanceof Error && reason !== cause) {
          reason = reason.cause;
        }
        assert.strictEqual(reason, cause);
        return true;
      });
    });
  });

  describe('fetchWithTimeout', function () {
    let clock: sinon.SinonFakeTimers;

    beforeEach(function () {
      clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      // Behaves like fetch: rejects with an AbortError once the signal aborts.
      fetchStub.callsFake(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('This operation was aborted', 'AbortError')),
            );
          }),
      );
    });

    afterEach(function () {
      clock.restore();
    });

    /** Asserts that `promise` is still pending 1ms before `ms` and rejects with a TunnelAvailabilityError naming `ms` at `ms`. */
    async function assertTimesOutAt(promise: Promise<unknown>, ms: number): Promise<void> {
      let settled = false;
      const tracked = promise.finally(() => {
        settled = true;
      });
      tracked.catch(() => {});
      await clock.tickAsync(ms - 1);
      assert.strictEqual(settled, false, `settled before ${ms}ms`);
      await clock.tickAsync(1);
      assert.strictEqual(settled, true, `still pending at ${ms}ms`);
      await assert.rejects(tracked, (err: Error) => {
        assert.ok(err instanceof TunnelAvailabilityError);
        assert.ok(err.message.includes(`${ms}`));
        return true;
      });
    }

    it('aborts a plain request after the configured timeoutMs', async function () {
      const client = new TunnelApiClient(BASE_URL, {strict: true, timeoutMs: 2500});
      await assertTimesOutAt(client.getTunnelByUdid(UDID), 2500);
    });

    it('aborts a plain request after 10 seconds when no timeoutMs is given', async function () {
      const client = new TunnelApiClient(BASE_URL, {strict: true});
      await assertTimesOutAt(client.getTunnelByUdid(UDID), 10_000);
    });

    it('gives a long poll its waitMs plus one second before aborting', async function () {
      const client = new TunnelApiClient(BASE_URL, {strict: true, timeoutMs: 2500});
      await assertTimesOutAt(client.getTunnelByUdid(UDID, {waitMs: 5000}), 6000);
    });

    it('gives refreshServiceCatalog its timeoutMs plus ten seconds before aborting', async function () {
      const client = new TunnelApiClient(BASE_URL, {strict: true, timeoutMs: 2500});
      await assertTimesOutAt(client.refreshServiceCatalog(UDID), 12_500);
    });

    it('gives refreshServiceCatalog 20 seconds when no timeoutMs is given', async function () {
      const client = new TunnelApiClient(BASE_URL, {strict: true});
      await assertTimesOutAt(client.refreshServiceCatalog(UDID), 20_000);
    });

    it('clears the timeout timer once the response arrives', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY}));
      assert.ok(await new TunnelApiClient(BASE_URL).getTunnelByUdid(UDID));
      assert.strictEqual(clock.countTimers(), 0);
    });

    it('clears the timeout timer once fetch fails', async function () {
      fetchStub.rejects(new TypeError('fetch failed'));
      assert.strictEqual(await new TunnelApiClient(BASE_URL).getTunnelByUdid(UDID), null);
      assert.strictEqual(clock.countTimers(), 0);
    });
  });

  describe('getTunnelConnection', function () {
    it('maps the entry to host, port and udid', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY}));
      assert.deepStrictEqual(await new TunnelApiClient(BASE_URL).getTunnelConnection(UDID), {
        host: 'fd7b:9f3c:21a4::1',
        port: 58_783,
        udid: UDID,
      });
    });

    it('returns null when the tunnel is not found, even when strict', async function () {
      fetchStub.resolves(notFound());
      assert.strictEqual(await new TunnelApiClient(BASE_URL, {strict: true}).getTunnelConnection(UDID), null);
    });

    it('throws a TunnelAvailabilityError on 500 when strict', async function () {
      fetchStub.resolves(serverError());
      await assert.rejects(
        new TunnelApiClient(BASE_URL, {strict: true}).getTunnelConnection(UDID),
        TunnelAvailabilityError,
      );
    });
  });

  describe('hasTunnel', function () {
    it('returns true when the tunnel is found', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY}));
      assert.strictEqual(await new TunnelApiClient(BASE_URL).hasTunnel(UDID), true);
    });

    it('returns false when the tunnel is not found, even when strict', async function () {
      fetchStub.resolves(notFound());
      assert.strictEqual(await new TunnelApiClient(BASE_URL, {strict: true}).hasTunnel(UDID), false);
    });

    it('throws a TunnelAvailabilityError on 500 when strict', async function () {
      fetchStub.resolves(serverError());
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).hasTunnel(UDID), TunnelAvailabilityError);
    });
  });

  describe('refreshServiceCatalog', function () {
    it('POSTs to /tunnels/:udid/refresh-services and returns the updated entry', async function () {
      const services = {...ENTRY.services, 'com.apple.dvt.shim.remote': {port: '62078'}};
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY, services}));
      const entry = await new TunnelApiClient(BASE_URL).refreshServiceCatalog(UDID);
      assert.deepStrictEqual(entry?.services, services);
      assert.strictEqual(requestedUrl(), `${BASE_URL}/${UDID}/refresh-services`);
      assert.strictEqual(fetchStub.firstCall.args[1].method, 'POST');
    });

    it('returns null on 404', async function () {
      fetchStub.resolves(notFound());
      assert.strictEqual(await new TunnelApiClient(BASE_URL, {strict: true}).refreshServiceCatalog(UDID), null);
    });

    it('throws a TunnelAvailabilityError on 503 when strict', async function () {
      fetchStub.resolves(
        serverResponse(503, 'Service Unavailable', {error: 'Service catalog refresh is not configured'}),
      );
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).refreshServiceCatalog(UDID), (err: Error) => {
        assert.ok(err instanceof TunnelAvailabilityError);
        assert.ok(err.message.includes('503'));
        return true;
      });
    });
  });

  describe('getTunnelByDeviceId', function () {
    it('returns the entry from GET /tunnels/device/:deviceId', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...ENTRY}));
      assert.strictEqual((await new TunnelApiClient(BASE_URL).getTunnelByDeviceId(7))?.udid, UDID);
      assert.strictEqual(requestedUrl(), `${BASE_URL}/device/7`);
    });

    it('returns null on 404', async function () {
      fetchStub.resolves(serverResponse(404, 'Not Found', {error: 'Tunnel not found for device ID: 8'}));
      assert.strictEqual(await new TunnelApiClient(BASE_URL, {strict: true}).getTunnelByDeviceId(8), null);
    });

    it('returns null on 500 when not strict', async function () {
      fetchStub.resolves(serverError());
      assert.strictEqual(await new TunnelApiClient(BASE_URL).getTunnelByDeviceId(7), null);
    });

    it('throws a TunnelAvailabilityError naming the status on 500 when strict', async function () {
      fetchStub.resolves(serverError());
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).getTunnelByDeviceId(7), (err: Error) => {
        assert.ok(err instanceof TunnelAvailabilityError);
        assert.ok(err.message.includes('500'));
        return true;
      });
    });
  });

  describe('fetchRegistry', function () {
    it('returns the registry from GET /tunnels', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...REGISTRY}));
      const registry = await new TunnelApiClient(BASE_URL).fetchRegistry();
      assert.partialDeepStrictEqual(registry, REGISTRY);
      assert.strictEqual(requestedUrl(), BASE_URL);
    });

    it('returns an empty registry on 500 when not strict', async function () {
      fetchStub.resolves(registryServerError());
      const registry = await new TunnelApiClient(BASE_URL).fetchRegistry();
      assert.deepStrictEqual(registry.tunnels, {});
      assert.strictEqual(registry.metadata.totalTunnels, 0);
    });

    it('throws a TunnelAvailabilityError on 500 when strict', async function () {
      fetchStub.resolves(registryServerError());
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).fetchRegistry(), (err: Error) => {
        assert.ok(err instanceof TunnelAvailabilityError);
        assert.ok(err.message.includes('500'));
        return true;
      });
    });
  });

  describe('getAllTunnels', function () {
    it('returns the registry entries', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...REGISTRY}));
      assert.deepStrictEqual(await new TunnelApiClient(BASE_URL).getAllTunnels(), [ENTRY]);
    });

    it('throws a TunnelAvailabilityError on 500 when strict', async function () {
      fetchStub.resolves(registryServerError());
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).getAllTunnels(), TunnelAvailabilityError);
    });
  });

  describe('getAvailableDevices', function () {
    it('returns the udids of the registry', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...REGISTRY}));
      assert.deepStrictEqual(await new TunnelApiClient(BASE_URL).getAvailableDevices(), [UDID]);
    });

    it('throws a TunnelAvailabilityError on 500 when strict', async function () {
      fetchStub.resolves(registryServerError());
      await assert.rejects(
        new TunnelApiClient(BASE_URL, {strict: true}).getAvailableDevices(),
        TunnelAvailabilityError,
      );
    });
  });

  describe('getMetadata', function () {
    it('returns the registry metadata', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {...REGISTRY}));
      assert.deepStrictEqual(await new TunnelApiClient(BASE_URL).getMetadata(), REGISTRY.metadata);
    });

    it('throws a TunnelAvailabilityError on 500 when strict', async function () {
      fetchStub.resolves(registryServerError());
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).getMetadata(), TunnelAvailabilityError);
    });
  });

  describe('updateTunnel', function () {
    it('PUTs the entry as JSON to /tunnels/:udid', async function () {
      fetchStub.resolves(serverResponse(200, 'OK', {success: true, tunnel: ENTRY}));
      assert.strictEqual(await new TunnelApiClient(BASE_URL).updateTunnel(ENTRY), true);
      assert.strictEqual(requestedUrl(), `${BASE_URL}/${UDID}`);
      const init = fetchStub.firstCall.args[1];
      assert.strictEqual(init.method, 'PUT');
      assert.strictEqual(init.headers['Content-Type'], 'application/json');
      assert.deepStrictEqual(JSON.parse(init.body), ENTRY);
    });

    it('returns false when the server fails to update the entry and not strict', async function () {
      fetchStub.resolves(serverResponse(500, 'Internal Server Error', {error: 'Failed to update tunnel'}));
      assert.strictEqual(await new TunnelApiClient(BASE_URL).updateTunnel(ENTRY), false);
    });

    it('returns false when fetch fails and not strict', async function () {
      fetchStub.rejects(new TypeError('fetch failed'));
      assert.strictEqual(await new TunnelApiClient(BASE_URL).updateTunnel(ENTRY), false);
    });

    it('throws a TunnelAvailabilityError when fetch fails and strict', async function () {
      fetchStub.rejects(new TypeError('fetch failed'));
      await assert.rejects(new TunnelApiClient(BASE_URL, {strict: true}).updateTunnel(ENTRY), TunnelAvailabilityError);
    });
  });
});

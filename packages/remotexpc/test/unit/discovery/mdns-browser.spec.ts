import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {EventEmitter} from 'node:events';
import os from 'node:os';
import {describe, it} from 'node:test';
import type {TestContext} from 'node:test';
import timers from 'node:timers';

import type * as MdnsBrowserModule from '../../../src/lib/discovery/mdns-browser.js';
import type {MdnsServiceInstance} from '../../../src/lib/discovery/mdns-browser.js';
// Load the logger (and @appium/support behind it) before any module mock is installed,
// so that it is not first evaluated against the fake node:os/node:timers/node:dgram.
import '../../../src/lib/logger.js';
import {
  CLASS_IN,
  DNS_HEADER_OCTETS,
  RR_TYPE,
  a,
  aaaa,
  ptr,
  response,
  srv,
  txt,
  uncompressedName,
} from '../../helpers/mdns-packet-writer.js';
import {mockImport} from '../../helpers/mock-module.js';

const SERVICE_TYPE = '_remotepairing._tcp';
const SERVICE_FQDN = '_remotepairing._tcp.local.';
const BROWSE_TIMEOUT_MS = 3000;
// RFC 6762 values, written out so that a wrong constant in mdns-protocol.ts fails the tests
// (the record types are written out in mdns-packet-writer.ts for the same reason)
const MDNS_PORT = 5353;
const MDNS_GROUP_V4 = '224.0.0.251';
const MDNS_GROUP_V6 = 'ff02::fb';

/** Strips a `%scope` suffix, so the tests check which interface is joined and not how its scope is spelled. */
const unscoped = (iface: string | undefined) => iface?.split('%')[0];

/** How a fake socket misbehaves; all faults are off when a field is not set. */
interface SocketFaults {
  bindError?: Error;
  failingMemberships?: ReadonlySet<string | undefined>;
  sendError?: Error;
}

class FakeUdpSocket extends EventEmitter {
  readonly type: 'udp4' | 'udp6';
  readonly sent: Array<{packet: Buffer; port: number; address: string}> = [];
  readonly memberships: Array<[string, string | undefined]> = [];
  bound: {port: number; address: string} | undefined;
  closed = false;

  constructor(
    readonly options: dgram.SocketOptions,
    private readonly faults: SocketFaults,
  ) {
    super();
    this.type = options.type as 'udp4' | 'udp6';
  }

  bind(port: number, address: string, callback: () => void): void {
    this.bound = {port, address};
    const err = this.faults.bindError;
    process.nextTick(() => (err ? this.emit('error', err) : callback()));
  }

  addMembership(group: string, iface?: string): void {
    if (this.faults.failingMemberships?.has(unscoped(iface))) {
      throw new Error(`addMembership EINVAL ${iface}`);
    }
    this.memberships.push([group, iface]);
  }

  send(packet: Buffer, port: number, address: string, callback?: (err: Error | null) => void): void {
    this.sent.push({packet, port, address});
    const err = this.faults.sendError ?? null;
    // Without a callback, node:dgram emits a lookup failure as 'error' (and drops a send failure);
    // emitting here makes a dropped callback fail the test
    process.nextTick(() => (callback ? callback(err) : err && this.emit('error', err)));
  }

  close(): void {
    // Like node:dgram, which throws on a second close()
    if (this.closed) {
      throw Object.assign(new Error('Not running'), {code: 'ERR_SOCKET_DGRAM_NOT_RUNNING'});
    }
    this.closed = true;
  }

  receive(packet: Buffer): void {
    this.emit('message', packet, {address: '192.168.1.42', family: 'IPv4', port: MDNS_PORT, size: packet.length});
  }
}

interface FakeNetworkOptions {
  udp4BindError?: Error;
  udp6BindError?: Error;
  sendError?: Error;
  interfaces?: Record<string, Array<{address: string; family: string | number; internal: boolean; scopeid?: number}>>;
  failingMemberships?: string[];
}

const LIVING_ROOM = `Living Room.${SERVICE_FQDN}`;
const LIVING_ROOM_HOST = 'Living-Room.local.';
const KITCHEN = `Kitchen.${SERVICE_FQDN}`;

async function loadBrowser(t: TestContext, options: FakeNetworkOptions = {}) {
  const sockets: FakeUdpSocket[] = [];
  const failingMemberships = new Set<string | undefined>(options.failingMemberships ?? []);
  const createSocket = (socketOptions: dgram.SocketOptions) => {
    const bindError = socketOptions.type === 'udp4' ? options.udp4BindError : options.udp6BindError;
    const socket = new FakeUdpSocket(socketOptions, {bindError, failingMemberships, sendError: options.sendError});
    sockets.push(socket);
    return socket;
  };
  const networkInterfaces = () => options.interfaces ?? {};
  const globalSetTimeout = (callback: () => void, ms: number) => globalThis.setTimeout(callback, ms);
  const warnings: string[] = [];
  const getLogger = () => ({debug() {}, info() {}, warn: (message: string) => warnings.push(message), error() {}});
  // node:test module mocks apply to every importer, so keep the rest of each builtin intact
  const {browseMdnsService} = await mockImport<typeof MdnsBrowserModule>(
    t,
    '../../../src/lib/discovery/mdns-browser.js',
    import.meta.url,
    {
      'node:dgram': {...dgram, createSocket, default: {...dgram, createSocket}},
      'node:os': {...os, networkInterfaces, default: {...os, networkInterfaces}},
      // The node:timers namespace is already loaded when t.mock.timers.enable() runs (this spec
      // imports it above), so t.mock.timers does not patch the browser's named setTimeout
      // import. Route that import through globalThis.setTimeout, which t.mock.timers does patch.
      'node:timers': {...timers, setTimeout: globalSetTimeout, default: {...timers, setTimeout: globalSetTimeout}},
      '../../../src/lib/logger.js': {getLogger},
    },
  );
  const socketOf = (type: 'udp4' | 'udp6'): FakeUdpSocket => {
    const socket = sockets.find((s) => s.type === type);
    assert.ok(socket, `no ${type} socket was created`);
    return socket;
  };
  return {browseMdnsService, sockets, socketOf, warnings};
}

/** Lets a started browse run until `ready()` holds, failing with `failure` if it never does. */
async function runUntil(pending: Promise<unknown>, ready: () => boolean, failure: string) {
  // Surface an early rejection as the failure, instead of `failure` plus an unhandled rejection
  let rejection: {reason: unknown} | undefined;
  pending.catch((reason: unknown) => {
    rejection = {reason};
  });
  for (let turn = 0; !ready(); turn++) {
    if (rejection) {
      throw rejection.reason;
    }
    assert.ok(turn < 100, failure);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Starts a browse on mocked timers and waits until it has sent its query (it listens from then on). */
async function startBrowse(t: TestContext, options: FakeNetworkOptions = {}) {
  t.mock.timers.enable({apis: ['setTimeout']});
  const fake = await loadBrowser(t, options);
  const pending = fake.browseMdnsService(SERVICE_TYPE, 'local', BROWSE_TIMEOUT_MS);
  await runUntil(pending, () => fake.sockets.some((s) => s.sent.length > 0), 'no query was sent');
  return {...fake, pending};
}

/** Delivers `packets` to a started browse, then lets its timeout fire. */
async function browseWith(
  t: TestContext,
  packets: Array<{to: 'udp4' | 'udp6'; data: Buffer}>,
  options: FakeNetworkOptions = {},
) {
  const browse = await startBrowse(t, options);
  for (const {to, data} of packets) {
    browse.socketOf(to).receive(data);
  }
  t.mock.timers.tick(BROWSE_TIMEOUT_MS);
  return {...browse, instances: await browse.pending};
}

const names = (instances: MdnsServiceInstance[]) => instances.map(({instance}) => instance);
const summary = (instances: MdnsServiceInstance[]) => instances.map(({instance, port}) => ({instance, port}));

describe('mdns-browser', function () {
  describe('browseMdnsService', function () {
    it('combines a PTR answer with SRV, TXT, A and AAAA additional records into one instance', async function (t) {
      const data = response(
        [ptr(SERVICE_FQDN, LIVING_ROOM)],
        [
          srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152),
          txt(LIVING_ROOM, ['identifier=5E2D1A7C-3F4B-4C1E-9A2B-7D8E6F5A4B3C', 'authTag=Xk3vQ9mZ', 'ver=24']),
          a(LIVING_ROOM_HOST, '192.168.1.42'),
          aaaa(LIVING_ROOM_HOST, [0xfe80, 0, 0, 0, 0x1c2b, 0x3d4e, 0x5f60, 0x7182]),
        ],
      );
      const {instances} = await browseWith(t, [{to: 'udp4', data}]);

      assert.deepStrictEqual(instances, [
        {
          instance: LIVING_ROOM,
          host: 'Living-Room.local',
          port: 49152,
          addresses: ['192.168.1.42', 'fe80:0:0:0:1c2b:3d4e:5f60:7182'],
          properties: {identifier: '5E2D1A7C-3F4B-4C1E-9A2B-7D8E6F5A4B3C', authTag: 'Xk3vQ9mZ', ver: '24'},
        },
      ]);
    });

    it('joins records of one instance that arrive in reverse order in separate packets on both sockets', async function (t) {
      const {instances} = await browseWith(t, [
        {to: 'udp6', data: response([a(LIVING_ROOM_HOST, '192.168.1.42')])},
        {to: 'udp4', data: response([srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152), txt(LIVING_ROOM, ['ver=24'])])},
        {to: 'udp6', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)])},
      ]);

      assert.deepStrictEqual(instances, [
        {
          instance: LIVING_ROOM,
          host: 'Living-Room.local',
          port: 49152,
          addresses: ['192.168.1.42'],
          properties: {ver: '24'},
        },
      ]);
    });

    it('returns an instance without host and port when no SRV record was seen for it', async function (t) {
      const {instances} = await browseWith(t, [
        {to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)], [txt(LIVING_ROOM, ['ver=24'])])},
      ]);

      assert.deepStrictEqual(instances, [{instance: LIVING_ROOM, properties: {ver: '24'}, addresses: []}]);
    });

    it('returns empty properties for a TXT record that holds only the empty string', async function (t) {
      const {instances} = await browseWith(t, [
        {to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)], [txt(LIVING_ROOM, [])])},
      ]);

      assert.deepStrictEqual(instances, [{instance: LIVING_ROOM, properties: {}, addresses: []}]);
    });

    it('returns no addresses when the SRV target has no A or AAAA record', async function (t) {
      const {instances} = await browseWith(t, [
        {to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)], [srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152)])},
        {to: 'udp4', data: response([a('Kitchen.local.', '192.168.1.43')])},
      ]);

      assert.deepStrictEqual(instances, [
        {instance: LIVING_ROOM, host: 'Living-Room.local', port: 49152, addresses: [], properties: {}},
      ]);
    });

    it('ignores PTR answers for other service types', async function (t) {
      const airplay = 'Living Room._airplay._tcp.local.';
      const {instances} = await browseWith(t, [
        {to: 'udp4', data: response([ptr('_airplay._tcp.local.', airplay)], [srv(airplay, LIVING_ROOM_HOST, 7000)])},
        {to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)], [srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152)])},
      ]);

      assert.deepStrictEqual(summary(instances), [{instance: LIVING_ROOM, port: 49152}]);
    });

    it('drops every record of a truncated packet and keeps the answers of a healthy one', async function (t) {
      // A complete PTR and SRV for KITCHEN come first and the packet is cut inside the A record after
      // them, so applying the records parsed before the cut would add a KITCHEN instance.
      const complete = response(
        [ptr(SERVICE_FQDN, KITCHEN)],
        [srv(KITCHEN, 'Kitchen.local.', 49153), a('Kitchen.local.', '192.168.1.43')],
      );
      const truncated = complete.subarray(0, complete.length - 2);
      const healthy = response([ptr(SERVICE_FQDN, LIVING_ROOM)], [srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152)]);
      const {instances} = await browseWith(t, [
        {to: 'udp4', data: truncated},
        {to: 'udp4', data: healthy},
      ]);

      assert.deepStrictEqual(summary(instances), [{instance: LIVING_ROOM, port: 49152}]);
    });

    it('keeps one SRV entry and one address when a responder repeats its answers', async function (t) {
      const data = response(
        [ptr(SERVICE_FQDN, LIVING_ROOM)],
        [srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152), a(LIVING_ROOM_HOST, '192.168.1.42')],
      );
      const {instances} = await browseWith(t, [
        {to: 'udp4', data},
        {to: 'udp6', data},
      ]);

      assert.deepStrictEqual(
        instances.map(({instance, port, addresses}) => ({instance, port, addresses})),
        [{instance: LIVING_ROOM, port: 49152, addresses: ['192.168.1.42']}],
      );
    });

    it('returns one entry per distinct SRV target and port of an instance', async function (t) {
      const data = response(
        [ptr(SERVICE_FQDN, LIVING_ROOM)],
        [
          srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152),
          srv(LIVING_ROOM, LIVING_ROOM_HOST, 49153),
          srv(LIVING_ROOM, 'Living-Room-2.local.', 49152),
          a(LIVING_ROOM_HOST, '192.168.1.42'),
          a('Living-Room-2.local.', '192.168.1.43'),
        ],
      );
      const {instances} = await browseWith(t, [{to: 'udp4', data}]);

      assert.deepStrictEqual(
        instances.map(({host, port, addresses}) => ({host, port, addresses})),
        [
          {host: 'Living-Room.local', port: 49152, addresses: ['192.168.1.42']},
          {host: 'Living-Room.local', port: 49153, addresses: ['192.168.1.42']},
          {host: 'Living-Room-2.local', port: 49152, addresses: ['192.168.1.43']},
        ],
      );
    });

    it('sorts instances by name', async function (t) {
      const {instances} = await browseWith(t, [
        {to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)])},
        {to: 'udp4', data: response([ptr(SERVICE_FQDN, KITCHEN)])},
      ]);

      assert.deepStrictEqual(names(instances), [KITCHEN, LIVING_ROOM]);
    });

    it('ignores answers that arrive after the browse timeout and closes every socket', async function (t) {
      const {pending, sockets, socketOf} = await startBrowse(t);
      socketOf('udp4').receive(response([ptr(SERVICE_FQDN, LIVING_ROOM)]));
      t.mock.timers.tick(BROWSE_TIMEOUT_MS - 1);
      socketOf('udp4').receive(response([ptr(SERVICE_FQDN, KITCHEN)]));
      t.mock.timers.tick(1);
      socketOf('udp6').receive(response([ptr(SERVICE_FQDN, `Bedroom.${SERVICE_FQDN}`)]));
      const instances = await pending;

      assert.deepStrictEqual(names(instances), [KITCHEN, LIVING_ROOM]);
      assert.deepStrictEqual(
        sockets.map((s) => [s.type, s.closed, s.listenerCount('message')]),
        [
          ['udp4', true, 0],
          ['udp6', true, 0],
        ],
      );
    });

    for (const [type, family] of [
      ['udp4', 'IPv4'],
      ['udp6', 'IPv6'],
    ] as const) {
      it(`logs an ${family} socket error during the browse and keeps listening until the timeout`, async function (t) {
        const {pending, sockets, socketOf, warnings} = await startBrowse(t);
        // A receive error as node:dgram emits it (for example when an interface goes down); the socket stays open
        socketOf(type).emit('error', Object.assign(new Error('recvmsg ENETDOWN'), {code: 'ENETDOWN'}));
        socketOf(type).receive(response([ptr(SERVICE_FQDN, LIVING_ROOM)]));
        t.mock.timers.tick(BROWSE_TIMEOUT_MS);

        assert.deepStrictEqual(names(await pending), [LIVING_ROOM]);
        assert.strictEqual(warnings.length, 1);
        assert.match(warnings[0] ?? '', new RegExp(`${family}.*recvmsg ENETDOWN`));
        assert.deepStrictEqual(
          sockets.map((s) => [s.type, s.closed]),
          [
            ['udp4', true],
            ['udp6', true],
          ],
        );
      });
    }

    // Pins current behaviour, not a requirement: the source sends the query over IPv4 only, although
    // RFC 6762 section 5 also expects it on ff02::fb. Adding an IPv6 query should update this test and
    // the 'keeps listening on IPv6 without sending a query when IPv4 cannot bind' test below.
    it('sends one PTR question for the service type to the IPv4 multicast group only', async function (t) {
      const {socketOf} = await browseWith(t, []);

      const {sent} = socketOf('udp4');
      assert.strictEqual(sent.length, 1);
      const [{packet, port, address}] = sent;
      assert.deepStrictEqual([address, port], [MDNS_GROUP_V4, MDNS_PORT]);
      // ID 0 and all flags clear, QR 0 for a query (RFC 6762 section 18); one question, no records
      const header = [0, 2, 4, 6, 8, 10].map((at) => packet.readUInt16BE(at));
      assert.deepStrictEqual(header, [0, 0, 1, 0, 0, 0]);
      const qname = uncompressedName(SERVICE_FQDN);
      const offset = DNS_HEADER_OCTETS + qname.length;
      assert.deepStrictEqual(packet.subarray(DNS_HEADER_OCTETS, offset), qname);
      assert.deepStrictEqual([packet.readUInt16BE(offset), packet.readUInt16BE(offset + 2)], [RR_TYPE.PTR, CLASS_IN]);
      assert.strictEqual(packet.length, offset + 4);
      assert.strictEqual(socketOf('udp6').sent.length, 0);
    });

    it('logs a warning and keeps browsing when the query cannot be sent', async function (t) {
      const {instances, socketOf, warnings} = await browseWith(
        t,
        [{to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)])}],
        {sendError: Object.assign(new Error('send EHOSTUNREACH 224.0.0.251:5353'), {code: 'EHOSTUNREACH'})},
      );

      assert.strictEqual(socketOf('udp4').sent.length, 1);
      assert.deepStrictEqual(warnings, [
        'Failed to send mDNS query to 224.0.0.251:5353: send EHOSTUNREACH 224.0.0.251:5353',
      ]);
      assert.deepStrictEqual(names(instances), [LIVING_ROOM]);
    });

    it('binds both sockets to port 5353 on the wildcard address with reuseAddr', async function (t) {
      const {sockets} = await browseWith(t, []);

      assert.deepStrictEqual(
        sockets.map((s) => [s.type, s.options.reuseAddr, s.bound]),
        [
          ['udp4', true, {port: MDNS_PORT, address: '0.0.0.0'}],
          ['udp6', true, {port: MDNS_PORT, address: '::'}],
        ],
      );
    });

    it('joins the IPv4 group on 0.0.0.0', async function (t) {
      const {socketOf} = await browseWith(t, []);

      assert.deepStrictEqual(socketOf('udp4').memberships, [[MDNS_GROUP_V4, '0.0.0.0']]);
    });

    it('keeps browsing on IPv4 when the IPv4 group membership is refused', async function (t) {
      const {instances, socketOf} = await browseWith(
        t,
        [{to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)])}],
        {failingMemberships: ['0.0.0.0']},
      );

      assert.deepStrictEqual(socketOf('udp4').memberships, []);
      assert.deepStrictEqual(names(instances), [LIVING_ROOM]);
    });

    // Known gap: the source passes the bare link-local address (no `%scope`), so libuv may direct every
    // join to the default interface instead of the one that owns the address, and the repeated joins then
    // fail and are skipped. This test only checks which addresses are requested, not which interface joins.
    it('requests the IPv6 group for every IPv6 interface address and skips the ones that refuse', async function (t) {
      const {socketOf} = await browseWith(t, [], {
        interfaces: {
          utun3: [{address: 'fe80::3', family: 'IPv6', internal: false, scopeid: 14}],
          en0: [
            {address: '192.168.1.10', family: 'IPv4', internal: false},
            {address: 'fe80::1', family: 'IPv6', internal: false, scopeid: 4},
          ],
          en1: [{address: 'fe80::2', family: 6, internal: false, scopeid: 5}],
        },
        // the refusing interface comes first, so a loop that stops at the first failure joins none
        failingMemberships: ['fe80::3'],
      });

      assert.deepStrictEqual(
        socketOf('udp6').memberships.map(([group, iface]) => [group, unscoped(iface)]),
        [
          [MDNS_GROUP_V6, 'fe80::1'],
          [MDNS_GROUP_V6, 'fe80::2'],
          [MDNS_GROUP_V6, undefined],
        ],
      );
    });

    it('keeps browsing on IPv4 and closes the IPv6 socket when IPv6 cannot bind', async function (t) {
      const {instances, socketOf} = await browseWith(
        t,
        [{to: 'udp4', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)])}],
        {
          udp6BindError: Object.assign(new Error('bind EAFNOSUPPORT :::5353'), {code: 'EAFNOSUPPORT'}),
        },
      );

      assert.deepStrictEqual(names(instances), [LIVING_ROOM]);
      assert.strictEqual(socketOf('udp6').closed, true);
    });

    it('keeps listening on IPv6 without sending a query when IPv4 cannot bind', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const {browseMdnsService, sockets, socketOf} = await loadBrowser(t, {
        udp4BindError: Object.assign(new Error('bind EADDRINUSE 0.0.0.0:5353'), {code: 'EADDRINUSE'}),
      });
      const pending = browseMdnsService(SERVICE_TYPE, 'local', BROWSE_TIMEOUT_MS);
      // The query only goes out over IPv4 (current behaviour, not a requirement; see the query test above),
      // so wait for the browse to listen on the IPv6 socket instead
      await runUntil(
        pending,
        () => sockets.some((s) => s.type === 'udp6' && s.listenerCount('message') > 0),
        'the browse did not listen on the IPv6 socket',
      );
      socketOf('udp6').receive(response([ptr(SERVICE_FQDN, LIVING_ROOM)]));
      t.mock.timers.tick(BROWSE_TIMEOUT_MS);

      assert.deepStrictEqual(names(await pending), [LIVING_ROOM]);
      assert.deepStrictEqual(
        sockets.map((s) => [s.type, s.sent.length]),
        [
          ['udp4', 0],
          ['udp6', 0],
        ],
      );
      assert.deepStrictEqual(
        sockets.map((s) => [s.type, s.closed]),
        [
          ['udp4', true],
          ['udp6', true],
        ],
      );
    });

    it('rejects with the original IPv4 bind error message and closes both sockets when no socket can bind', async function (t) {
      const {browseMdnsService, sockets} = await loadBrowser(t, {
        udp4BindError: Object.assign(new Error('bind EADDRINUSE 0.0.0.0:5353'), {code: 'EADDRINUSE'}),
        udp6BindError: Object.assign(new Error('bind EAFNOSUPPORT :::5353'), {code: 'EAFNOSUPPORT'}),
      });

      // The IPv6 bind failure is not part of the message: bindIpv6Sockets gives up on it without an error
      await assert.rejects(browseMdnsService(SERVICE_TYPE, 'local', BROWSE_TIMEOUT_MS), {
        message: 'Failed to open mDNS sockets on UDP port 5353: bind EADDRINUSE 0.0.0.0:5353',
      });
      assert.deepStrictEqual(
        sockets.map((s) => [s.type, s.closed]),
        [
          ['udp4', true],
          ['udp6', true],
        ],
      );
    });
  });
});

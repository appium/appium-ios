import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {EventEmitter} from 'node:events';
import os from 'node:os';
import {describe, it} from 'node:test';
import type {TestContext} from 'node:test';
import timers from 'node:timers';

import type {MdnsServiceInstance} from '../../../src/lib/discovery/mdns-browser.js';
import {
  QTYPE_A,
  QTYPE_AAAA,
  QTYPE_PTR,
  QTYPE_SRV,
  QTYPE_TXT,
  decodeName,
} from '../../../src/lib/discovery/mdns-protocol.js';
import {mockImport} from '../../helpers/mock-module.js';

const SERVICE_TYPE = '_remotepairing._tcp';
const SERVICE_FQDN = '_remotepairing._tcp.local.';
const BROWSE_TIMEOUT_MS = 3000;
const DNS_HEADER_OCTETS = 12;
const DNS_RR_FIXED_OCTETS = 10;
const CLASS_IN = 1;
const CLASS_IN_FLUSH = 0x8001;
// RFC 6762 values, written out so that a wrong constant in mdns-protocol.ts fails the tests
const MDNS_PORT = 5353;
const MDNS_GROUP_V4 = '224.0.0.251';
const MDNS_GROUP_V6 = 'ff02::fb';

class FakeUdpSocket extends EventEmitter {
  readonly sent: Array<{packet: Buffer; port: number; address: string}> = [];
  readonly memberships: Array<[string, string | undefined]> = [];
  closed = false;

  constructor(
    readonly type: 'udp4' | 'udp6',
    private readonly bindError: Error | undefined,
    private readonly failingMemberships: Set<string | undefined>,
  ) {
    super();
  }

  bind(port: number, _address: string, callback: () => void): void {
    assert.strictEqual(port, MDNS_PORT);
    const err = this.bindError;
    process.nextTick(() => (err ? this.emit('error', err) : callback()));
  }

  addMembership(group: string, iface?: string): void {
    if (this.failingMemberships.has(iface)) {
      throw new Error(`addMembership EINVAL ${iface}`);
    }
    this.memberships.push([group, iface]);
  }

  send(packet: Buffer, port: number, address: string): void {
    this.sent.push({packet, port, address});
  }

  close(): void {
    this.closed = true;
  }

  receive(packet: Buffer): void {
    this.emit('message', packet, {address: '192.168.1.42', family: 'IPv4', port: MDNS_PORT, size: packet.length});
  }
}

interface FakeNetworkOptions {
  udp4BindError?: Error;
  udp6BindError?: Error;
  interfaces?: Record<string, Array<{address: string; family: string | number; internal: boolean}>>;
  failingMemberships?: string[];
}

/**
 * Writes a DNS response the way mDNSResponder does: names are compressed with 0xc0
 * pointers to earlier copies of the same suffix.
 */
class DnsPacketWriter {
  private readonly parts: Buffer[] = [];
  private size = DNS_HEADER_OCTETS;
  private readonly suffixOffsets = new Map<string, number>();

  /** Encodes `fqdn` for placement at packet offset `at`. */
  name(fqdn: string, at: number): Buffer {
    const labels = fqdn.replace(/\.$/, '').split('.');
    const out: Buffer[] = [];
    for (let i = 0; i < labels.length; i++) {
      const suffix = labels.slice(i).join('.');
      const known = this.suffixOffsets.get(suffix);
      if (known !== undefined) {
        out.push(Buffer.from([0xc0 | (known >> 8), known & 0xff]));
        return Buffer.concat(out);
      }
      this.suffixOffsets.set(suffix, at + Buffer.concat(out).length);
      const bytes = Buffer.from(labels[i], 'utf8');
      out.push(Buffer.from([bytes.length]), bytes);
    }
    out.push(Buffer.from([0]));
    return Buffer.concat(out);
  }

  record(rr: Rr): void {
    const name = this.name(rr.name, this.size);
    const rdata = rr.rdata(this, this.size + name.length + DNS_RR_FIXED_OCTETS);
    const fixed = Buffer.alloc(DNS_RR_FIXED_OCTETS);
    fixed.writeUInt16BE(rr.type, 0);
    fixed.writeUInt16BE(rr.type === QTYPE_PTR ? CLASS_IN : CLASS_IN_FLUSH, 2);
    fixed.writeUInt32BE(rr.type === QTYPE_PTR || rr.type === QTYPE_TXT ? 4500 : 120, 4);
    fixed.writeUInt16BE(rdata.length, 8);
    this.parts.push(name, fixed, rdata);
    this.size += name.length + fixed.length + rdata.length;
  }

  finish(ancount: number, arcount: number): Buffer {
    const header = Buffer.alloc(DNS_HEADER_OCTETS);
    header.writeUInt16BE(0x8400, 2);
    header.writeUInt16BE(ancount, 6);
    header.writeUInt16BE(arcount, 10);
    return Buffer.concat([header, ...this.parts]);
  }
}

interface Rr {
  name: string;
  type: number;
  rdata: (writer: DnsPacketWriter, at: number) => Buffer;
}

function ptr(name: string, target: string): Rr {
  return {name, type: QTYPE_PTR, rdata: (writer, at) => writer.name(target, at)};
}

function srv(name: string, target: string, port: number): Rr {
  const head = Buffer.alloc(6);
  head.writeUInt16BE(port, 4);
  return {name, type: QTYPE_SRV, rdata: (writer, at) => Buffer.concat([head, writer.name(target, at + 6)])};
}

function txt(name: string, entries: string[]): Rr {
  const data = Buffer.concat(entries.flatMap((e) => [Buffer.from([Buffer.byteLength(e)]), Buffer.from(e)]));
  return {name, type: QTYPE_TXT, rdata: () => data};
}

function a(name: string, ip: string): Rr {
  return {name, type: QTYPE_A, rdata: () => Buffer.from(ip.split('.').map(Number))};
}

function aaaa(name: string, groups: number[]): Rr {
  const data = Buffer.alloc(16);
  groups.forEach((group, index) => data.writeUInt16BE(group, index * 2));
  return {name, type: QTYPE_AAAA, rdata: () => data};
}

/** A response with `answers` in the answer section and `additionals` in the additional section. */
function response(answers: Rr[], additionals: Rr[] = []): Buffer {
  const writer = new DnsPacketWriter();
  for (const rr of [...answers, ...additionals]) {
    writer.record(rr);
  }
  return writer.finish(answers.length, additionals.length);
}

const LIVING_ROOM = `Living Room.${SERVICE_FQDN}`;
const LIVING_ROOM_HOST = 'Living-Room.local.';
const KITCHEN = `Kitchen.${SERVICE_FQDN}`;

async function loadBrowser(t: TestContext, options: FakeNetworkOptions = {}) {
  const sockets: FakeUdpSocket[] = [];
  const failingMemberships = new Set<string | undefined>(options.failingMemberships ?? []);
  const createSocket = ({type}: {type: 'udp4' | 'udp6'}) => {
    const bindError = type === 'udp4' ? options.udp4BindError : options.udp6BindError;
    const socket = new FakeUdpSocket(type, bindError, failingMemberships);
    sockets.push(socket);
    return socket;
  };
  const networkInterfaces = () => options.interfaces ?? {};
  const globalSetTimeout = (callback: () => void, ms: number) => globalThis.setTimeout(callback, ms);
  // node:test module mocks apply to every importer, so keep the rest of each builtin intact
  const mod = await mockImport(t, '../../../src/lib/discovery/mdns-browser.js', import.meta.url, {
    'node:dgram': {...dgram, createSocket, default: {...dgram, createSocket}},
    'node:os': {...os, networkInterfaces, default: {...os, networkInterfaces}},
    // On Node 24.14, t.mock.timers only replaces a named `setTimeout` import of node:timers
    // when that ESM namespace is first loaded after enable(), which holds for the first test
    // of this file only. Route the browser's timer through the global setTimeout instead.
    'node:timers': {...timers, setTimeout: globalSetTimeout, default: {...timers, setTimeout: globalSetTimeout}},
  });
  const browseMdnsService = mod.browseMdnsService as (
    serviceType: string,
    domain: string,
    timeoutMs: number,
  ) => Promise<MdnsServiceInstance[]>;
  const socketOf = (type: 'udp4' | 'udp6'): FakeUdpSocket => {
    const socket = sockets.find((s) => s.type === type);
    assert.ok(socket, `no ${type} socket was created`);
    return socket;
  };
  return {browseMdnsService, sockets, socketOf};
}

/** Starts a browse on mocked timers and waits until it has sent its query (it listens from then on). */
async function startBrowse(t: TestContext, options: FakeNetworkOptions = {}) {
  t.mock.timers.enable({apis: ['setTimeout']});
  const fake = await loadBrowser(t, options);
  const pending = fake.browseMdnsService(SERVICE_TYPE, 'local', BROWSE_TIMEOUT_MS);
  for (let turn = 0; !fake.sockets.some((s) => s.sent.length > 0); turn++) {
    assert.ok(turn < 100, 'no query was sent');
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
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

    it('joins records of one instance that arrive in separate packets on both sockets', async function (t) {
      const {instances} = await browseWith(t, [
        {to: 'udp6', data: response([ptr(SERVICE_FQDN, LIVING_ROOM)])},
        {to: 'udp4', data: response([srv(LIVING_ROOM, LIVING_ROOM_HOST, 49152), txt(LIVING_ROOM, ['ver=24'])])},
        {to: 'udp6', data: response([a(LIVING_ROOM_HOST, '192.168.1.42')])},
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

    it('skips a malformed packet and keeps the answers of a healthy one', async function (t) {
      const truncated = response([srv(KITCHEN, 'Kitchen.local.', 49153)]).subarray(0, 40);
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

    it('sends one PTR question for the service type to the IPv4 multicast group', async function (t) {
      const {socketOf} = await browseWith(t, []);

      const {sent} = socketOf('udp4');
      assert.strictEqual(sent.length, 1);
      const [{packet, port, address}] = sent;
      assert.deepStrictEqual([address, port], [MDNS_GROUP_V4, MDNS_PORT]);
      assert.strictEqual(packet.readUInt16BE(4), 1);
      const {name, offset} = decodeName(packet, DNS_HEADER_OCTETS);
      assert.strictEqual(name, SERVICE_FQDN);
      assert.deepStrictEqual([packet.readUInt16BE(offset), packet.readUInt16BE(offset + 2)], [QTYPE_PTR, CLASS_IN]);
    });

    it('joins the IPv6 group on every IPv6 interface and skips the ones that refuse', async function (t) {
      const {socketOf} = await browseWith(t, [], {
        interfaces: {
          utun3: [{address: 'fe80::3', family: 'IPv6', internal: false}],
          en0: [
            {address: '192.168.1.10', family: 'IPv4', internal: false},
            {address: 'fe80::1', family: 'IPv6', internal: false},
          ],
          en1: [{address: 'fe80::2', family: 6, internal: false}],
        },
        // the refusing interface comes first, so a loop that stops at the first failure joins none
        failingMemberships: ['fe80::3'],
      });

      assert.deepStrictEqual(socketOf('udp6').memberships, [
        [MDNS_GROUP_V6, 'fe80::1'],
        [MDNS_GROUP_V6, 'fe80::2'],
        [MDNS_GROUP_V6, undefined],
      ]);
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

    it('rejects with the original IPv4 bind error message when no socket can bind', async function (t) {
      const {browseMdnsService} = await loadBrowser(t, {
        udp4BindError: Object.assign(new Error('bind EADDRINUSE 0.0.0.0:5353'), {code: 'EADDRINUSE'}),
        udp6BindError: Object.assign(new Error('bind EAFNOSUPPORT :::5353'), {code: 'EAFNOSUPPORT'}),
      });

      await assert.rejects(browseMdnsService(SERVICE_TYPE, 'local', BROWSE_TIMEOUT_MS), (err: Error) =>
        err.message.includes('bind EADDRINUSE 0.0.0.0:5353'),
      );
    });
  });
});

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  QTYPE_PTR,
  QTYPE_SRV,
  QTYPE_TXT,
  buildQuery,
  buildServiceTypeFqdn,
  decodeDnsSdInstanceName,
  decodeName,
  encodeName,
  parseMdnsMessage,
} from '../../../src/lib/discovery/mdns-protocol.js';
import {DNS_HEADER_OCTETS, ptr, response} from '../../helpers/mdns-packet-writer.js';

describe('mdns-protocol', function () {
  describe('encodeName / decodeName', function () {
    it('round-trips a multi-label DNS name', function () {
      const fqdn = '_remotepairing._tcp.local.';
      const encoded = encodeName(fqdn);
      const {name} = decodeName(encoded, 0);
      assert.strictEqual(name, fqdn);
    });

    it('round-trips Apple long service type names', function () {
      const fqdn = '_remotepairing-manual-pairing._tcp.local.';
      const encoded = encodeName(fqdn);
      const {name} = decodeName(encoded, 0);
      assert.strictEqual(name, fqdn);
    });

    it('follows a compression pointer and returns the offset just past the pointer', function () {
      const serviceType = '_remotepairing._tcp.local.';
      // The PTR target is written as the label "Living Room" plus a 0xc0 pointer to the owner name at offset 12
      const packet = response([ptr(serviceType, `Living Room.${serviceType}`)]);
      const rdataStart = DNS_HEADER_OCTETS + encodeName(serviceType).length + 10;
      assert.deepStrictEqual([...packet.subarray(packet.length - 2)], [0xc0, DNS_HEADER_OCTETS]);

      const {name, offset} = decodeName(packet, rdataStart);
      assert.strictEqual(name, `Living Room.${serviceType}`);
      assert.strictEqual(offset, packet.length);
    });

    it('reports which label exceeds the 63-octet limit', function () {
      const longLabel = 'a'.repeat(65);
      let message = '';
      try {
        encodeName(`${longLabel}.local.`);
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      assert.match(message, /^DNS label "/);
      assert.ok(message.includes('…'));
      assert.ok(message.includes('65 octets in UTF-8'));
      assert.ok(message.includes('at most 63 octets'));
    });
  });

  describe('buildServiceTypeFqdn', function () {
    it('builds a trailing-dot FQDN from type and domain', function () {
      assert.strictEqual(buildServiceTypeFqdn('_remotepairing._tcp', 'local'), '_remotepairing._tcp.local.');
      assert.strictEqual(
        buildServiceTypeFqdn('_remotepairing-manual-pairing._tcp', 'local'),
        '_remotepairing-manual-pairing._tcp.local.',
      );
    });
  });

  describe('decodeDnsSdInstanceName', function () {
    it('decodes decimal-escaped spaces', function () {
      const wireName = `Living${String.fromCharCode(92)}032Room`;
      assert.strictEqual(decodeDnsSdInstanceName(wireName), 'Living Room');
    });
  });

  describe('buildQuery', function () {
    it('encodes a PTR question for the service type', function () {
      const query = buildQuery('_remotepairing._tcp.local.', QTYPE_PTR);
      assert.strictEqual(query.readUInt16BE(4), 1);
      const {name, offset} = decodeName(query, 12);
      assert.strictEqual(name, '_remotepairing._tcp.local.');
      assert.strictEqual(query.readUInt16BE(offset), QTYPE_PTR);
    });
  });

  describe('parseMdnsMessage', function () {
    it('parses PTR, SRV, and TXT records from a synthetic response', function () {
      const instance = 'Bedroom._remotepairing._tcp.local.';
      const serviceType = '_remotepairing._tcp.local.';
      const target = 'appletv.local.';
      const header = Buffer.alloc(12);
      header.writeUInt16BE(0, 4);
      header.writeUInt16BE(3, 6);
      header.writeUInt16BE(0, 8);
      header.writeUInt16BE(0, 10);

      const ptrRdata = encodeName(instance);
      const ptrRR = Buffer.concat([
        encodeName(serviceType),
        uint16(QTYPE_PTR),
        uint16(1),
        uint32(120),
        uint16(ptrRdata.length),
        ptrRdata,
      ]);

      const srvRdataStart = Buffer.alloc(6);
      srvRdataStart.writeUInt16BE(0, 0);
      srvRdataStart.writeUInt16BE(0, 2);
      srvRdataStart.writeUInt16BE(49152, 4);
      const srvRdata = Buffer.concat([srvRdataStart, encodeName(target)]);
      const srvRR = Buffer.concat([
        encodeName(instance),
        uint16(QTYPE_SRV),
        uint16(1),
        uint32(120),
        uint16(srvRdata.length),
        srvRdata,
      ]);

      const txtSegment = Buffer.from('identifier=tv1');
      const txtPayload = Buffer.concat([Buffer.from([txtSegment.length]), txtSegment]);
      const txtRR = Buffer.concat([
        encodeName(instance),
        uint16(QTYPE_TXT),
        uint16(1),
        uint32(120),
        uint16(txtPayload.length),
        txtPayload,
      ]);

      const packet = Buffer.concat([header, ptrRR, srvRR, txtRR]);
      const records = parseMdnsMessage(packet);

      assert.strictEqual(records.length, 3);
      assert.strictEqual(records[0]?.ptrdname, instance);
      assert.strictEqual(records[1]?.port, 49152);
      assert.strictEqual(records[1]?.target, target);
      assert.deepStrictEqual(records[2]?.txt, {identifier: 'tv1'});
    });
  });
});

function uint16(value: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt16BE(value, 0);
  return buf;
}

function uint32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(value, 0);
  return buf;
}

describe('mDNS TXT record keys', function () {
  it('should keep a __proto__ TXT key as an own property', function () {
    const header = Buffer.alloc(12);
    header.writeUInt16BE(1, 6);
    const segments = ['__proto__=x', 'a=b'].map((text) => {
      const segment = Buffer.from(text);
      return Buffer.concat([Buffer.from([segment.length]), segment]);
    });
    const txtPayload = Buffer.concat(segments);
    const txtRR = Buffer.concat([
      encodeName('Bedroom._remotepairing._tcp.local.'),
      uint16(QTYPE_TXT),
      uint16(1),
      uint32(120),
      uint16(txtPayload.length),
      txtPayload,
    ]);
    const [record] = parseMdnsMessage(Buffer.concat([header, txtRR]));
    const txt = record?.txt as Record<string, string>;
    assert.strictEqual(Object.getPrototypeOf(txt), Object.prototype);
    assert.deepStrictEqual(Object.keys(txt), ['__proto__', 'a']);
    assert.strictEqual(Object.getOwnPropertyDescriptor(txt, '__proto__')?.value, 'x');
  });
});

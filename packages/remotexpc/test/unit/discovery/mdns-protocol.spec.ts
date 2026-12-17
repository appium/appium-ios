import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  buildQuery,
  buildServiceTypeFqdn,
  decodeDnsSdInstanceName,
  decodeName,
  encodeName,
  parseMdnsMessage,
} from '../../../src/lib/discovery/mdns-protocol.js';
import {
  DNS_HEADER_OCTETS,
  DNS_RR_FIXED_OCTETS,
  RR_TYPE,
  ptr,
  response,
  srv,
  txt,
  uncompressedName,
} from '../../helpers/mdns-packet-writer.js';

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
      const rdataStart = DNS_HEADER_OCTETS + uncompressedName(serviceType).length + DNS_RR_FIXED_OCTETS;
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
      const query = buildQuery('_remotepairing._tcp.local.', RR_TYPE.PTR);
      assert.strictEqual(query.readUInt16BE(4), 1);
      const qname = uncompressedName('_remotepairing._tcp.local.');
      const offset = DNS_HEADER_OCTETS + qname.length;
      assert.deepStrictEqual(query.subarray(DNS_HEADER_OCTETS, offset), qname);
      assert.strictEqual(query.readUInt16BE(offset), RR_TYPE.PTR);
    });
  });

  describe('parseMdnsMessage', function () {
    it('parses PTR, SRV, and TXT records from a synthetic response', function () {
      const instance = 'Bedroom._remotepairing._tcp.local.';
      const serviceType = '_remotepairing._tcp.local.';
      const target = 'appletv.local.';
      const packet = response([
        ptr(serviceType, instance),
        srv(instance, target, 49152),
        txt(instance, ['identifier=tv1']),
      ]);
      const records = parseMdnsMessage(packet);

      assert.strictEqual(records.length, 3);
      assert.strictEqual(records[0]?.ptrdname, instance);
      assert.strictEqual(records[1]?.port, 49152);
      assert.strictEqual(records[1]?.target, target);
      assert.deepStrictEqual(records[2]?.txt, {identifier: 'tv1'});
    });
  });
});

describe('mDNS TXT record keys', function () {
  it('should keep a __proto__ TXT key as an own property', function () {
    const [record] = parseMdnsMessage(response([txt('Bedroom._remotepairing._tcp.local.', ['__proto__=x', 'a=b'])]));
    const properties = record?.txt as Record<string, string>;
    assert.strictEqual(Object.getPrototypeOf(properties), Object.prototype);
    assert.deepStrictEqual(Object.keys(properties), ['__proto__', 'a']);
    assert.strictEqual(Object.getOwnPropertyDescriptor(properties, '__proto__')?.value, 'x');
  });

  it('should write and parse a TXT record with no entries as one empty string', function () {
    const packet = response([txt('Bedroom._remotepairing._tcp.local.', [])]);
    // RDLENGTH 1 and a single zero octet (RFC 6763 section 6.1)
    assert.deepStrictEqual(packet.subarray(-3), Buffer.from([0, 1, 0]));
    assert.deepStrictEqual(parseMdnsMessage(packet)[0]?.txt, {});
  });
});

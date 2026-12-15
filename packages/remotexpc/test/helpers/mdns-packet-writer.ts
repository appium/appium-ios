import {QTYPE_A, QTYPE_AAAA, QTYPE_PTR, QTYPE_SRV, QTYPE_TXT} from '../../src/lib/discovery/mdns-protocol.js';

export const DNS_HEADER_OCTETS = 12;
export const CLASS_IN = 1;
const DNS_RR_FIXED_OCTETS = 10;
const CLASS_IN_FLUSH = 0x8001;

/**
 * Writes a DNS response the way mDNSResponder does: names are compressed with 0xc0
 * pointers to earlier copies of the same suffix.
 */
export class DnsPacketWriter {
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

export interface Rr {
  name: string;
  type: number;
  rdata: (writer: DnsPacketWriter, at: number) => Buffer;
}

export function ptr(name: string, target: string): Rr {
  return {name, type: QTYPE_PTR, rdata: (writer, at) => writer.name(target, at)};
}

export function srv(name: string, target: string, port: number): Rr {
  const head = Buffer.alloc(6);
  head.writeUInt16BE(port, 4);
  return {name, type: QTYPE_SRV, rdata: (writer, at) => Buffer.concat([head, writer.name(target, at + 6)])};
}

export function txt(name: string, entries: string[]): Rr {
  const data = Buffer.concat(entries.flatMap((e) => [Buffer.from([Buffer.byteLength(e)]), Buffer.from(e)]));
  return {name, type: QTYPE_TXT, rdata: () => data};
}

export function a(name: string, ip: string): Rr {
  return {name, type: QTYPE_A, rdata: () => Buffer.from(ip.split('.').map(Number))};
}

export function aaaa(name: string, groups: number[]): Rr {
  const data = Buffer.alloc(16);
  groups.forEach((group, index) => data.writeUInt16BE(group, index * 2));
  return {name, type: QTYPE_AAAA, rdata: () => data};
}

/** A response with `answers` in the answer section and `additionals` in the additional section. */
export function response(answers: Rr[], additionals: Rr[] = []): Buffer {
  const writer = new DnsPacketWriter();
  for (const rr of [...answers, ...additionals]) {
    writer.record(rr);
  }
  return writer.finish(answers.length, additionals.length);
}

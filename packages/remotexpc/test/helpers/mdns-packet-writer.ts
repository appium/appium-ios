/** CLASS_IN with the mDNS cache-flush bit (RFC 6762, section 10.2) set. */
const CLASS_IN_FLUSH = 0x8001;

/**
 * DNS resource record types, written out from RFC 1035 (A, PTR, TXT), RFC 3596 (AAAA) and
 * RFC 2782 (SRV) rather than imported from `mdns-protocol.ts`, so that a wrong constant there
 * fails the tests instead of changing the writer and the parser together.
 */
export const RR_TYPE = {A: 1, PTR: 12, TXT: 16, AAAA: 28, SRV: 33} as const;

/** Length of the fixed DNS message header (ID, flags and the four section counts). */
export const DNS_HEADER_OCTETS = 12;

/** Length of the TYPE, CLASS, TTL and RDLENGTH fields that follow the name of every resource record. */
export const DNS_RR_FIXED_OCTETS = 10;

/** The IN (Internet) record class. */
export const CLASS_IN = 1;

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

  /**
   * Appends `rr`. The class and TTL follow from the record type: the shared IN class for PTR
   * and the cache-flush class for the others, and a TTL of 4500 s for PTR and TXT and 120 s for
   * SRV, A and AAAA.
   */
  record(rr: Rr): void {
    const name = this.name(rr.name, this.size);
    const rdata = rr.rdata(this, this.size + name.length + DNS_RR_FIXED_OCTETS);
    const fixed = Buffer.alloc(DNS_RR_FIXED_OCTETS);
    fixed.writeUInt16BE(rr.type, 0);
    fixed.writeUInt16BE(rr.type === RR_TYPE.PTR ? CLASS_IN : CLASS_IN_FLUSH, 2);
    fixed.writeUInt32BE(rr.type === RR_TYPE.PTR || rr.type === RR_TYPE.TXT ? 4500 : 120, 4);
    fixed.writeUInt16BE(rdata.length, 8);
    this.parts.push(name, fixed, rdata);
    this.size += name.length + fixed.length + rdata.length;
  }

  /**
   * Returns the message: an authoritative response header (ID 0, flags 0x8400, no questions and
   * no authority records) followed by the appended records. The section
   * counts are passed in rather than derived, because the writer does not track where the
   * answer section ends and the additional section starts.
   */
  finish(ancount: number, arcount: number): Buffer {
    const header = Buffer.alloc(DNS_HEADER_OCTETS);
    header.writeUInt16BE(0x8400, 2);
    header.writeUInt16BE(ancount, 6);
    header.writeUInt16BE(arcount, 10);
    return Buffer.concat([header, ...this.parts]);
  }
}

/** A record to write; `rdata` gets the writer and the packet offset where the RDATA starts, so that it can compress names. */
export interface Rr {
  name: string;
  type: number;
  rdata: (writer: DnsPacketWriter, at: number) => Buffer;
}

/** A PTR record from `name` to `target`. */
export function ptr(name: string, target: string): Rr {
  return {name, type: RR_TYPE.PTR, rdata: (writer, at) => writer.name(target, at)};
}

/** An SRV record with priority and weight 0. */
export function srv(name: string, target: string, port: number): Rr {
  const head = Buffer.alloc(6);
  head.writeUInt16BE(port, 4);
  return {name, type: RR_TYPE.SRV, rdata: (writer, at) => Buffer.concat([head, writer.name(target, at + 6)])};
}

/**
 * A TXT record with one length-prefixed string per entry, such as `ver=24`. With no entries it holds
 * one empty string (a single zero octet), as RFC 6763 section 6.1 requires.
 */
export function txt(name: string, entries: string[]): Rr {
  const strings = entries.length > 0 ? entries : [''];
  const data = Buffer.concat(strings.flatMap((e) => [Buffer.from([Buffer.byteLength(e)]), Buffer.from(e)]));
  return {name, type: RR_TYPE.TXT, rdata: () => data};
}

/** An A record for a dotted IPv4 address. */
export function a(name: string, ip: string): Rr {
  return {name, type: RR_TYPE.A, rdata: () => Buffer.from(ip.split('.').map(Number))};
}

/** An AAAA record from eight 16-bit groups, not from an address string. */
export function aaaa(name: string, groups: number[]): Rr {
  const data = Buffer.alloc(16);
  groups.forEach((group, index) => data.writeUInt16BE(group, index * 2));
  return {name, type: RR_TYPE.AAAA, rdata: () => data};
}

/** `fqdn` as length-prefixed labels and a terminating zero octet, without compression. */
export function uncompressedName(fqdn: string): Buffer {
  return new DnsPacketWriter().name(fqdn, 0);
}

/** A response with `answers` in the answer section and `additionals` in the additional section. */
export function response(answers: Rr[], additionals: Rr[] = []): Buffer {
  const writer = new DnsPacketWriter();
  for (const rr of [...answers, ...additionals]) {
    writer.record(rr);
  }
  return writer.finish(answers.length, additionals.length);
}

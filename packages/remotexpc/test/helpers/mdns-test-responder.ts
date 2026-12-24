import {type Socket, createSocket} from 'node:dgram';

import {MDNS_MCAST_V4, MDNS_PORT, buildServiceTypeFqdn, decodeName} from '../../src/lib/discovery/mdns-protocol.js';
import {DNS_HEADER_OCTETS, a, ptr, response, srv, txt} from './mdns-packet-writer.js';

export interface MdnsAdvertisement {
  instanceName: string;
  serviceType: string;
  domain?: string;
  host?: string;
  port: number;
  ipv4: string;
  txt?: Record<string, string>;
}

export class MdnsTestResponder {
  private constructor(
    private readonly socketHandle: Socket,
    private readonly advertisements: MdnsAdvertisement[],
  ) {
    socketHandle.on('message', (message, rinfo) => {
      this.handleQuery(message, rinfo.address, rinfo.port);
    });
  }

  static async start(advertisements: MdnsAdvertisement[]): Promise<MdnsTestResponder> {
    const socket = createSocket({type: 'udp4', reuseAddr: true});
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(MDNS_PORT, '0.0.0.0', () => {
        socket.removeListener('error', reject);
        resolve();
      });
    });
    try {
      socket.addMembership(MDNS_MCAST_V4, '0.0.0.0');
    } catch {
      // membership may fail in some sandboxes; unicast replies can still work
    }
    return new MdnsTestResponder(socket, advertisements);
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.socketHandle.close(() => resolve());
    });
  }

  private handleQuery(message: Buffer, senderAddress: string, senderPort: number): void {
    const queryName = parseQueryName(message);
    if (!queryName) {
      return;
    }
    const advertisement = this.advertisements.find((entry) => {
      const domain = entry.domain ?? 'local';
      return buildServiceTypeFqdn(entry.serviceType, domain) === queryName;
    });
    if (!advertisement) {
      return;
    }
    const reply = buildDiscoveryResponse(advertisement);
    this.socketHandle.send(reply, senderPort, senderAddress);
    try {
      this.socketHandle.send(reply, MDNS_PORT, MDNS_MCAST_V4);
    } catch {
      // optional multicast echo
    }
  }
}

function parseQueryName(message: Buffer): string | null {
  if (message.length < DNS_HEADER_OCTETS) {
    return null;
  }
  const flags = message.readUInt16BE(2);
  if ((flags & 0x8000) !== 0) {
    return null;
  }
  const questionCount = message.readUInt16BE(4);
  if (questionCount < 1) {
    return null;
  }
  return decodeName(message, DNS_HEADER_OCTETS).name;
}

function buildDiscoveryResponse(advertisement: MdnsAdvertisement): Buffer {
  const domain = advertisement.domain ?? 'local';
  const serviceTypeFqdn = buildServiceTypeFqdn(advertisement.serviceType, domain);
  const instanceFqdn = `${advertisement.instanceName}.${serviceTypeFqdn}`;
  const host = advertisement.host ?? 'apptest-host.local.';
  const target = host.endsWith('.') ? host : `${host}.`;

  // mDNS responses carry message ID 0 (RFC 6762, section 18.1), which the writer uses
  return response(
    [ptr(serviceTypeFqdn, instanceFqdn)],
    [
      srv(instanceFqdn, target, advertisement.port),
      txt(
        instanceFqdn,
        Object.entries(advertisement.txt ?? {}).map(([key, value]) => `${key}=${value}`),
      ),
      a(target, advertisement.ipv4),
    ],
  );
}

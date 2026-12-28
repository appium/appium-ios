import {once} from 'node:events';
import net, {type AddressInfo, type Socket} from 'node:net';

import {LengthBasedSplitter} from '../../src/lib/plist/length-based-splitter.js';
import {createPlist} from '../../src/lib/plist/plist-creator.js';
import {PlistServiceDecoder} from '../../src/lib/plist/plist-decoder.js';
import type {PlistDictionary} from '../../src/lib/types.js';

/** The StartActivity reply of a relay that accepted the request. */
export const STARTED = {Status: 'RequestSuccessful'};

/** A running fake relay and the controls a test has over it. */
export interface FakeRelayDaemon {
  port: number;
  /** Requests received so far on all connections, without the RSDCheckin ones. */
  requests: PlistDictionary[];
  openConnections: () => number;
  /** Drops every open connection with an RST (`reset`, the default) or a FIN (`end`). */
  dropConnections: (how?: 'reset' | 'end') => void;
  /** Destroys the open connections and stops listening. */
  close: () => Promise<void>;
}

/** What the fake relay sends to its clients. */
export interface FakeRelayOptions {
  /**
   * Builds the bytes to answer a request with. `null` leaves the request unanswered and the
   * connection open. Every request is accepted with `STARTED` by default.
   */
  reply?: (request: PlistDictionary) => Buffer | null;
  /** Bytes appended to the checkin replies, in the same write. */
  afterCheckin?: Buffer;
}

/**
 * Frames a StartActivity reply the way os_trace_relay does: a uint32 LE size of the length
 * field, the plist length in that many little-endian bytes, then the plist.
 */
export function frameActivityReply(message: PlistDictionary): Buffer {
  const body = Buffer.from(createPlist(message), 'utf8');
  const lengthSize = Buffer.alloc(4);
  lengthSize.writeUInt32LE(4, 0);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length, 0);
  return Buffer.concat([lengthSize, length, body]);
}

/**
 * Starts a TCP server that behaves like a syslog relay shim. The RSDCheckin echo, the
 * StartService greeting and `afterCheckin` go out in one write, as does each reply, so
 * log data that follows a plist shares a TCP read with it. A `null` reply sends nothing.
 */
export async function startFakeRelayDaemon({
  reply = () => frameActivityReply(STARTED),
  afterCheckin = Buffer.alloc(0),
}: FakeRelayOptions = {}): Promise<FakeRelayDaemon> {
  const requests: PlistDictionary[] = [];
  const sockets = new Set<Socket>();
  const server = net.createServer((socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const decoder = socket.pipe(new LengthBasedSplitter()).pipe(new PlistServiceDecoder());
    decoder.on('data', (request: PlistDictionary) => {
      if (request.Request === 'RSDCheckin') {
        socket.write(
          Buffer.concat([framePlist({Request: 'RSDCheckin'}), framePlist({Request: 'StartService'}), afterCheckin]),
        );
        return;
      }
      requests.push(request);
      const response = reply(request);
      if (response) {
        socket.write(response);
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    openConnections: () => sockets.size,
    dropConnections: (how = 'reset') => {
      for (const socket of sockets) {
        if (how === 'end') {
          socket.end();
        } else {
          socket.resetAndDestroy();
        }
      }
    },
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * Length-prefixes a plist message the way lockdown services frame it on the wire.
 */
function framePlist(message: PlistDictionary): Buffer {
  const body = Buffer.from(createPlist(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

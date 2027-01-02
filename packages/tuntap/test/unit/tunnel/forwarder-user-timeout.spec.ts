import assert from 'node:assert';
import {type ChildProcess, spawn} from 'node:child_process';
import {once} from 'node:events';
import {type AddressInfo, type Socket, connect} from 'node:net';
import {text} from 'node:stream/consumers';
import {afterEach, describe, it} from 'node:test';
import {type Server, createServer} from 'node:tls';

import {TunnelForwarder} from '../../../src/index.js';
import {DEVICE_CERT, DEVICE_KEY, OTHER_CERT, OTHER_KEY} from '../../tls-certificates.js';

const EXPECTED_TIMEOUT_MS = 30000;
const PSK = Buffer.alloc(32, 0x42);
const PSK_IDENTITY = 'Client_identity';

/**
 * Prints the TCP_USER_TIMEOUT of the socket at fd 3 once stdin is closed. Node.js has no getsockopt(),
 * and node-gyp already needs Python to build this package.
 */
const READ_USER_TIMEOUT_SCRIPT = `
import socket, sys
sys.stdin.read()
print(socket.socket(fileno=3).getsockopt(socket.IPPROTO_TCP, socket.TCP_USER_TIMEOUT))
`;

describe('TunnelForwarder TCP_USER_TIMEOUT', {skip: process.platform !== 'linux' && 'Linux only'}, () => {
  let server: Server | undefined;
  let socket: Socket | undefined;
  let forwarder: TunnelForwarder | undefined;
  let reader: ChildProcess | undefined;

  afterEach(() => {
    forwarder?.stop();
    socket?.destroy();
    reader?.kill();
    server?.close();
    server = socket = forwarder = reader = undefined;
  });

  /** Connects to `tlsServer` through `connectTls` and resolves with the timeout set on the socket. */
  async function userTimeoutAfter(
    tlsServer: Server,
    connectTls: (forwarder: TunnelForwarder, socket: Socket) => Promise<void>,
  ): Promise<number> {
    server = tlsServer;
    server.on('secureConnection', (peer) => peer.on('error', () => {}));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
    await once(socket, 'connect');
    // The forwarder closes the JS socket, so the reader gets its own copy of it before
    const {stdin, stdout} = (reader = spawn('python3', ['-c', READ_USER_TIMEOUT_SCRIPT], {
      stdio: ['pipe', 'pipe', 'inherit', socket],
    }));
    assert.ok(stdin && stdout);
    await once(reader, 'spawn');

    forwarder = new TunnelForwarder();
    await connectTls(forwarder, socket);
    stdin.end();
    // NaN and not 0 if the reader fails
    return Number.parseInt(await text(stdout), 10);
  }

  it('is set by connect()', async () => {
    const tlsServer = createServer({
      cert: DEVICE_CERT,
      key: DEVICE_KEY,
      requestCert: true,
      rejectUnauthorized: false,
    });
    const timeout = await userTimeoutAfter(tlsServer, (client, tcpSocket) =>
      client.connect(tcpSocket, {cert: OTHER_CERT, key: OTHER_KEY, deviceCert: DEVICE_CERT}),
    );
    assert.strictEqual(timeout, EXPECTED_TIMEOUT_MS);
  });

  it('is set by connectPsk()', async () => {
    const tlsServer = createServer({
      pskCallback: (_socket, identity) => (identity === PSK_IDENTITY ? PSK : null),
      ciphers: 'PSK-AES256-CBC-SHA:@SECLEVEL=0',
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
    });
    const timeout = await userTimeoutAfter(tlsServer, (client, tcpSocket) =>
      client.connectPsk(tcpSocket, {psk: PSK, identity: PSK_IDENTITY}),
    );
    assert.strictEqual(timeout, EXPECTED_TIMEOUT_MS);
  });
});

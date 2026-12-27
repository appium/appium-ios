import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import sinon from 'sinon';

import {RpcClientSimulator} from '../../../lib/rpc/rpc-client-simulator.js';
import {
  WebInspectorFrameDecoder,
  WebInspectorFrameError,
  encodeWebInspectorFrame,
} from '../../../lib/rpc/web-inspector-framing.js';

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('RpcClientSimulator', function () {
  let tmpDir: string;
  let socketPath: string;
  let server: net.Server;
  let serverSocket: net.Socket | undefined;
  let received: any[];
  let client: any;

  beforeEach(async function () {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-sim-'));
    socketPath = path.join(tmpDir, 'inspector.sock');
    received = [];
    server = net.createServer((sock) => {
      serverSocket = sock;
      const decoder = new WebInspectorFrameDecoder();
      sock.on('data', (chunk: Buffer) => received.push(...decoder.push(chunk)));
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  });

  afterEach(async function () {
    await client?.disconnect();
    serverSocket?.destroy();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('sends framed plists and receives split and batched frames', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    const handled: any[] = [];
    client.messageHandler.handleMessage = async (msg: any) => void handled.push(msg);
    await client.connect();

    const cmd = {__selector: '_rpc_reportIdentifier:', __argument: {WIRConnectionIdentifierKey: 'abc'}};
    await client.sendMessage(cmd);
    await waitFor(() => received.length === 1);
    assert.deepStrictEqual(received[0], cmd);

    await waitFor(() => !!serverSocket);
    // two frames, the first one split mid-way
    const reply = {
      __selector: '_rpc_applicationSentData:',
      __argument: {WIRMessageDataKey: Buffer.from('{"id":1}'), WIRDestinationKey: Buffer.from('dest')},
    };
    const frame = encodeWebInspectorFrame(reply);
    serverSocket!.write(frame.subarray(0, 7));
    await new Promise((r) => setTimeout(r, 20));
    serverSocket!.write(Buffer.concat([frame.subarray(7), encodeWebInspectorFrame(cmd)]));
    await waitFor(() => handled.length === 2);

    assert.strictEqual(handled[0].__selector, reply.__selector);
    assert.strictEqual(handled[0].__argument.WIRMessageDataKey.toString('utf8'), '{"id":1}');
    assert.deepStrictEqual(handled[1], cmd);
  });

  it('delivers messages decoded before a bad frame, then drops the socket', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    const handled: any[] = [];
    client.messageHandler.handleMessage = async (msg: any) => void handled.push(msg);
    await client.connect();
    await waitFor(() => !!serverSocket);
    const garbage = Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from('abc')]);
    serverSocket!.write(Buffer.concat([encodeWebInspectorFrame({__selector: 'ok', __argument: {}}), garbage]));
    await waitFor(() => handled.length === 1);
    await waitFor(() => client.isConnected === false);
    assert.strictEqual(handled[0].__selector, 'ok');
  });

  it('rejects sendMessage right after a decode failure, before the socket close event', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    client.messageHandler.handleMessage = async () => {};
    await client.connect();
    await waitFor(() => !!serverSocket);
    const oversize = Buffer.alloc(4);
    oversize.writeUInt32BE(0x7fffffff, 0);
    const sentAfterFailure = new Promise<void>((resolve, reject) => {
      client.once('_rpc_never:', () => {});
      const origReceive = client.receive.bind(client);
      client.receive = async (msg: any) => {
        await origReceive(msg);
        // a handler reacting to the last good message sends a command
        client.sendMessage({__selector: 'late', __argument: {}}).then(
          () => reject(new Error('sendMessage resolved on a destroyed socket')),
          () => resolve(),
        );
      };
    });
    serverSocket!.write(Buffer.concat([encodeWebInspectorFrame({__selector: 'ok', __argument: {}}), oversize]));
    await sentAfterFailure;
    assert.strictEqual(client.isConnected, false);
  });

  it('rejects sendMessage right after disconnect()', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    await client.connect();
    await client.disconnect();
    await assert.rejects(client.sendMessage({__selector: 'x', __argument: {}}), /not connected/);
  });

  it('converts Buffer fields at the top level of a received message', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    const handled: any[] = [];
    client.messageHandler.handleMessage = async (msg: any) => void handled.push(msg);
    await client.connect();
    await client.receive({WIRMessageDataKey: Buffer.from('a'), WIRSocketDataKey: Buffer.from('b'), other: 1});
    assert.deepStrictEqual(handled, [{WIRMessageDataKey: Buffer.from('a'), WIRSocketDataKey: 'b', other: 1}]);
  });

  it('rejects sendMessage when not connected', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    await assert.rejects(client.sendMessage({__selector: 'x', __argument: {}}), /not connected/);
  });

  it('disconnects and closes the socket', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    await client.connect();
    assert.strictEqual(client.isConnected, true);
    await client.disconnect();
    assert.strictEqual(client.isConnected, false);
    await waitFor(() => serverSocket?.destroyed === true || serverSocket?.readableEnded === true);
  });

  it('ignores old socket events after reconnect without losing target settings', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    await client.connect();
    const oldSocket = client.socket;
    await client.disconnect();
    await client.connect();
    const newSocket = client.socket;
    sinon.stub(client, 'send').resolves();
    const overrides = sinon.stub(client, 'sendToDevice').resolves();
    client._pendingTargetNotification = {appIdKey: 'app', pageIdKey: '1'};
    await client.addTarget(undefined, 'app', {
      targetId: 'new',
      type: 'page',
      isProvisional: false,
      isPaused: true,
    });
    // Reproduce delayed callbacks from the old generation after the new one is ready.
    oldSocket.emit('end');
    oldSocket.emit('error', new Error('Late old socket error'));
    oldSocket.emit('data', Buffer.from([0x7f, 0xff, 0xff, 0xff]));
    oldSocket.emit('close');
    assert.equal(client.isConnected, true);
    assert.equal(client.socket, newSocket);
    assert.equal(client.getTarget('app', '1'), 'new');
    await client.setWebInspectorPageSettings({userAgent: 'AfterReconnect/1'});
    sinon.assert.calledOnceWithMatch(overrides, 'Page.overrideUserAgent', {
      targetId: 'new',
      value: 'AfterReconnect/1',
    });
  });

  it('cancels pending settings on intentional disconnect and detaches the socket', async function () {
    client = new RpcClientSimulator({socketPath, udid: 'sim'});
    await client.connect();
    sinon.stub(client, 'send').resolves();
    client._pendingTargetNotification = {appIdKey: 'app', pageIdKey: '1'};
    await client.addTarget(undefined, 'app', {
      targetId: 'old',
      type: 'page',
      isProvisional: false,
      isPaused: true,
    });
    const rejected = assert.rejects(client.setWebInspectorPageSettings({userAgent: 'Pending/1'}), /disconnected/);
    await waitFor(() => received.length > 0);
    await client.disconnect();
    await rejected;
    assert.equal(client.socket, null);
    assert.equal(client.isConnected, false);
    assert.equal(client.getTarget('app', '1'), undefined);
  });

  it('forwards the real socket path to the message proxy', async function () {
    const proxyPath = path.join(tmpDir, 'proxy.sock');
    const proxyGot: string[] = [];
    const proxy = net.createServer((sock) => sock.on('data', (d) => proxyGot.push(d.toString())));
    await new Promise<void>((resolve) => proxy.listen(proxyPath, resolve));
    try {
      client = new RpcClientSimulator({socketPath, messageProxy: proxyPath, udid: 'sim'});
      await client.connect();
      await waitFor(() => proxyGot.length > 0);
      assert.deepStrictEqual(JSON.parse(proxyGot[0]), {socketPath});
    } finally {
      await client.disconnect();
      await new Promise((resolve) => proxy.close(resolve));
    }
  });
});

describe('RpcClientSimulator in-flight command failures', function () {
  let server: net.Server;
  let port: number;
  let serverSocket: net.Socket | undefined;
  let received: any[];
  let client: RpcClientSimulator | undefined;

  beforeEach(async function () {
    received = [];
    serverSocket = undefined;
    server = net.createServer((sock) => {
      serverSocket = sock;
      const decoder = new WebInspectorFrameDecoder();
      sock.on('data', (chunk: Buffer) => received.push(...decoder.push(chunk)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as net.AddressInfo).port;
  });

  afterEach(async function () {
    await client?.disconnect();
    client = undefined;
    serverSocket?.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  function sendEval(rpcClient: RpcClientSimulator): Promise<any> {
    return rpcClient.send('Runtime.evaluate', {
      appIdKey: 'PID:1',
      pageIdKey: '1',
      expression: '1 + 1',
      returnByValue: true,
    });
  }

  function dataReplyFrame(id: number, value: unknown): Buffer {
    return encodeWebInspectorFrame({
      __selector: '_rpc_applicationSentData:',
      __argument: {
        WIRMessageDataKey: Buffer.from(JSON.stringify({id, result: {result: {value}}})),
        WIRDestinationKey: Buffer.from('dest'),
      },
    });
  }

  it('rejects an in-flight command promptly with WebInspectorFrameError on an oversized frame', async function () {
    client = new RpcClientSimulator({host: '127.0.0.1', port, udid: 'sim', webInspectorMaxFrameLength: 64});
    await client.connect();

    const pending = sendEval(client);
    await waitFor(() => received.length === 1 && !!serverSocket);

    const oversizeHeader = Buffer.alloc(4);
    oversizeHeader.writeUInt32BE(128, 0);
    serverSocket!.write(oversizeHeader);

    await assert.rejects(pending, (err: unknown) => {
      assert.ok(err instanceof WebInspectorFrameError);
      assert.match(err.message, /bigger than expected/i);
      return true;
    });
    assert.strictEqual(client.isConnected, false);
    assert.deepStrictEqual(
      (client as any).messageHandler.eventNames().filter((e: string) => /^\d+$/.test(e)),
      [],
    );
  });

  it('delivers a decoded reply before rejecting another in-flight command on an oversized frame', async function () {
    client = new RpcClientSimulator({host: '127.0.0.1', port, udid: 'sim', webInspectorMaxFrameLength: 256});
    await client.connect();

    const first = sendEval(client);
    const second = sendEval(client);
    const secondRejected = assert.rejects(second, (err: unknown) => err instanceof WebInspectorFrameError);
    await waitFor(() => received.length === 2 && !!serverSocket);

    const outer = JSON.parse(received[0].__argument.WIRSocketDataKey.toString('utf8'));
    const firstId = outer.method === 'Target.sendMessageToTarget' ? JSON.parse(outer.params.message).id : outer.id;
    const oversizeHeader = Buffer.alloc(4);
    oversizeHeader.writeUInt32BE(512, 0);
    serverSocket!.write(Buffer.concat([dataReplyFrame(firstId, 'ok'), oversizeHeader]));

    assert.strictEqual(await first, 'ok');
    await secondRejected;
    assert.strictEqual(client.isConnected, false);
  });

  it('rejects an in-flight command promptly when the simulator socket closes unexpectedly', async function () {
    client = new RpcClientSimulator({host: '127.0.0.1', port, udid: 'sim'});
    await client.connect();

    const pending = sendEval(client);
    await waitFor(() => received.length === 1 && !!serverSocket);
    serverSocket!.destroy();

    await assert.rejects(pending, /disconnected/i);
    assert.strictEqual(client.isConnected, false);
    assert.deepStrictEqual(
      (client as any).messageHandler.eventNames().filter((e: string) => /^\d+$/.test(e)),
      [],
    );
  });

  it('rejects an in-flight command promptly when the simulator socket ends cleanly', async function () {
    client = new RpcClientSimulator({host: '127.0.0.1', port, udid: 'sim'});
    await client.connect();

    const pending = sendEval(client);
    await waitFor(() => received.length === 1 && !!serverSocket);
    serverSocket!.end();

    await assert.rejects(pending, /disconnected/i);
    assert.strictEqual(client.isConnected, false);
    assert.deepStrictEqual(
      (client as any).messageHandler.eventNames().filter((e: string) => /^\d+$/.test(e)),
      [],
    );
  });

  it('rejects an in-flight command promptly on EOF even when buffered writes cannot drain', async function () {
    client = new RpcClientSimulator({host: '127.0.0.1', port, udid: 'sim'});
    await client.connect();

    const pending = sendEval(client);
    await waitFor(() => received.length === 1 && !!serverSocket);

    // Pause server reads and fill the client socket's send buffer so Node would delay 'close' on FIN.
    serverSocket!.removeAllListeners('data');
    serverSocket!.pause();
    const clientSocket = (client as any).socket as net.Socket;
    const chunk = Buffer.alloc(1024 * 1024, 0x61);
    for (let i = 0; i < 64 && clientSocket.write(chunk); i++) {
      // keep writing until backpressure queues data in the client socket
    }
    assert.ok(clientSocket.writableLength > 0, 'expected client socket to have buffered writes');

    serverSocket!.end();

    let timeout: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      pending.then(
        () => 'resolved',
        (err) => err,
      ),
      new Promise((r) => {
        timeout = setTimeout(() => r('timeout'), 1000);
      }),
    ]).finally(() => clearTimeout(timeout));
    assert.ok(result instanceof Error, `expected pending RPC to reject promptly on EOF, got ${String(result)}`);
    assert.match(result.message, /disconnected/i);
    assert.strictEqual(client.isConnected, false);
    assert.strictEqual((client as any).socket, null);
    assert.deepStrictEqual(
      (client as any).messageHandler.eventNames().filter((e: string) => /^\d+$/.test(e)),
      [],
    );
  });

  it('preserves the socket error cause when end is followed by ECONNRESET and close', async function () {
    client = new RpcClientSimulator({host: '127.0.0.1', port, udid: 'sim'});
    await client.connect();

    const pending = sendEval(client);
    await waitFor(() => received.length === 1 && !!serverSocket);

    const resetError = Object.assign(new Error('read ECONNRESET'), {code: 'ECONNRESET'});
    const socket = (client as any).socket as net.Socket;
    socket.emit('end');
    socket.emit('error', resetError);
    socket.emit('close', true);

    await assert.rejects(pending, (err: unknown) => err === resetError);
    assert.strictEqual(client.isConnected, false);
    assert.strictEqual((client as any).socket, null);
    socket.destroy();
    assert.deepStrictEqual(
      (client as any).messageHandler.eventNames().filter((e: string) => /^\d+$/.test(e)),
      [],
    );
  });
});

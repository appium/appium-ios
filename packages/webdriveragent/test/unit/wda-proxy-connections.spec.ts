import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {once} from 'node:events';
import {createServer, type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import {describe, it, type TestContext} from 'node:test';

import {WebDriverAgent} from '../../lib/webdriveragent.js';

async function startFakeWda(t: TestContext, onDelete?: (res: ServerResponse) => void) {
  const sockets = new Map<number, Socket>();
  const clients = new Map<number, Socket>();
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    switch (`${req.method} ${req.url}`) {
      case 'GET /status':
        return res.end(JSON.stringify({value: {ready: true}}));
      case 'POST /session':
        return res.end(JSON.stringify({value: {sessionId: 'test', capabilities: {}}}));
      case 'DELETE /session/test':
        return onDelete ? onDelete(res) : res.end(JSON.stringify({value: null}));
      default:
        return res.writeHead(404).end();
    }
  });
  server.keepAliveTimeout = 0;
  server.on('connection', (socket) => {
    const port = socket.remotePort!;
    sockets.set(port, socket);
    socket.once('close', () => sockets.delete(port));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const {port} = address;
  const webDriverAgentUrl = `http://127.0.0.1:${port}`;

  // Match each loopback connection to its peer, including the private startup probe.
  const channelForClients = channel('net.client.socket');
  function trackClient(message: unknown) {
    const {socket} = message as {socket: Socket};
    socket.once('connect', () => {
      if (socket.remotePort === port) {
        clients.set(socket.localPort!, socket);
      }
    });
  }
  channelForClients.subscribe(trackClient);
  t.after(async () => {
    channelForClients.unsubscribe(trackClient);
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
  });

  return {
    createAgent: () => new WebDriverAgent({device: {udid: 'test'}, webDriverAgentUrl}),
    async openSockets() {
      // Only wait for close events already initiated by the client. A leaked
      // connection stays open indefinitely and must be counted immediately.
      for (const [clientPort, socket] of sockets) {
        if (clients.get(clientPort)?.destroyed) {
          await once(socket, 'close');
        }
      }
      return sockets.size;
    },
  };
}

describe('external WDA proxy connections', function () {
  it('releases the startup status connection before quit', async function (t) {
    const wda = await startFakeWda(t);
    const agent = wda.createAgent();
    assert.deepEqual(await agent.launch('test'), {ready: true});
    assert.equal(await wda.openSockets(), 0);
  });

  it('returns to zero open sockets after each session', async function (t) {
    const wda = await startFakeWda(t);
    const counts = [];
    for (let i = 0; i < 10; ++i) {
      const agent = wda.createAgent();
      assert.deepEqual(await agent.launch('test'), {ready: true});
      assert.ok(agent.jwproxy);
      await agent.jwproxy.command('/session', 'POST', {capabilities: {}});
      await agent.jwproxy.command('/session/test', 'DELETE');
      await agent.quit();
      counts.push(await wda.openSockets());
    }
    t.diagnostic(`Open sockets after each quit: ${counts.join(', ')}`);
    assert.deepEqual(counts, Array(10).fill(0));
  });

  it('lets the same session and sessionless proxies reconnect after quit', async function (t) {
    const wda = await startFakeWda(t);
    const agent = wda.createAgent();
    await agent.launch('test');
    const {jwproxy, noSessionProxy} = agent;
    assert.ok(jwproxy && noSessionProxy);
    for (let i = 0; i < 2; ++i) {
      assert.deepEqual(await jwproxy.command('/status', 'GET'), {ready: true});
      assert.deepEqual(await noSessionProxy.command('/status', 'GET'), {ready: true});
      await agent.quit();
      assert.equal(await wda.openSockets(), 0);
    }
  });

  it('allows an outstanding DELETE to finish before closing its socket', async function (t) {
    const {promise, resolve} = Promise.withResolvers<ServerResponse>();
    const wda = await startFakeWda(t, resolve);
    const agent = wda.createAgent();
    await agent.launch('test');
    assert.ok(agent.jwproxy);
    const deletion = agent.jwproxy.command('/session/test', 'DELETE');
    const response = await promise;
    const quitting = agent.quit();
    response.end(JSON.stringify({value: null}));
    assert.equal(await deletion, null);
    await quitting;
    assert.equal(await wda.openSockets(), 0);
  });
});

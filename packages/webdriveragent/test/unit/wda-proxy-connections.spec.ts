import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {once} from 'node:events';
import {createServer, type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import {describe, it, type TestContext} from 'node:test';

import {WebDriverAgent} from '../../lib/webdriveragent.js';

async function startFakeWda(t: TestContext, onDelete?: (res: ServerResponse) => void) {
  let accepted = 0;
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
    ++accepted;
    const port = socket.remotePort!;
    sockets.set(port, socket);
    socket.once('close', () => {
      sockets.delete(port);
      clients.delete(port);
    });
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
    acceptedConnections: () => accepted,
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

  it('releases both proxies independently of the WDA and session lifecycle', async function (t) {
    const wda = await startFakeWda(t);
    const agent = wda.createAgent();
    agent.releaseProxies();
    await agent.launch('test');
    agent.fullyStarted = true;
    const {jwproxy, noSessionProxy, webDriverAgentUrl} = agent;
    assert.ok(jwproxy && noSessionProxy);
    await jwproxy.command('/session', 'POST', {capabilities: {}});
    await noSessionProxy.command('/status', 'GET');
    assert.equal(await wda.openSockets(), 2);

    agent.releaseProxies();
    assert.equal(await wda.openSockets(), 0);
    agent.releaseProxies();
    assert.equal(await wda.openSockets(), 0);
    assert.equal(agent.fullyStarted, true);
    assert.equal(jwproxy.sessionId, 'test');
    assert.equal(agent.webDriverAgentUrl, webDriverAgentUrl);

    // The server stays available and a new launch gets fresh pools.
    assert.deepEqual(await agent.launch('next'), {ready: true});
    assert.ok(agent.jwproxy && agent.noSessionProxy);
    assert.notEqual(agent.jwproxy.httpAgent, jwproxy.httpAgent);
    assert.notEqual(agent.noSessionProxy.httpAgent, noSessionProxy.httpAgent);
    const before = wda.acceptedConnections();
    await agent.jwproxy.command('/session', 'POST', {capabilities: {}});
    await agent.jwproxy.command('/session/test', 'DELETE');
    assert.equal(wda.acceptedConnections() - before, 1);
    await agent.quit();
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
    // Each POST and DELETE should share one connection throughout the session.
    assert.equal(wda.acceptedConnections(), 20);
  });

  it('closes every idle socket in a pool and lets released proxies reconnect', async function (t) {
    const {promise, resolve} = Promise.withResolvers<ServerResponse>();
    const wda = await startFakeWda(t, resolve);
    const agent = wda.createAgent();
    await agent.launch('test');
    const {jwproxy, noSessionProxy} = agent;
    assert.ok(jwproxy && noSessionProxy);

    // Hold DELETE so the status request needs a second socket in the same pool.
    const deletion = jwproxy.command('/session/test', 'DELETE');
    const response = await promise;
    try {
      await jwproxy.command('/status', 'GET');
      await noSessionProxy.command('/status', 'GET');
    } finally {
      response.end(JSON.stringify({value: null}));
    }
    assert.equal(await deletion, null);
    assert.equal(await wda.openSockets(), 3);
    await agent.quit();
    assert.equal(await wda.openSockets(), 0);

    const before = wda.acceptedConnections();
    for (let i = 0; i < 2; ++i) {
      assert.deepEqual(await jwproxy.command('/status', 'GET'), {ready: true});
      assert.deepEqual(await noSessionProxy.command('/status', 'GET'), {ready: true});
      assert.equal(await wda.openSockets(), 0);
    }
    assert.equal(wda.acceptedConnections() - before, 4);
  });

  it('retires replaced proxies on a second launch and preserves pooling on the new ones', async function (t) {
    const wda = await startFakeWda(t);
    const agent = wda.createAgent();
    await agent.launch('first');
    assert.ok(agent.jwproxy && agent.noSessionProxy);
    await agent.jwproxy.command('/status', 'GET');
    await agent.noSessionProxy.command('/status', 'GET');
    const beforeRelaunch = await wda.openSockets();
    await agent.launch('test');
    const afterRelaunch = await wda.openSockets();
    t.diagnostic(`Open sockets before and after relaunch: ${beforeRelaunch}, ${afterRelaunch}`);
    assert.deepEqual([beforeRelaunch, afterRelaunch], [2, 0]);
    await agent.jwproxy.command('/session', 'POST', {capabilities: {}});
    await agent.jwproxy.command('/session/test', 'DELETE');
    assert.equal(await wda.openSockets(), 1);
    await agent.quit();
    assert.equal(await wda.openSockets(), 0);
  });

  it('releases idle sockets and returns while DELETE still owns a busy socket', async function (t) {
    const {promise, resolve} = Promise.withResolvers<ServerResponse>();
    const wda = await startFakeWda(t, resolve);
    const agent = wda.createAgent();
    await agent.launch('test');
    assert.ok(agent.jwproxy);
    const deletion = agent.jwproxy.command('/session/test', 'DELETE');
    const response = await promise;
    // Leave one idle socket in the busy pool and another in the second proxy.
    await agent.jwproxy.command('/status', 'GET');
    assert.ok(agent.noSessionProxy);
    await agent.noSessionProxy.command('/status', 'GET');
    const beforeQuit = await wda.openSockets();

    const order: string[] = [];
    const quitting = agent.quit().then(() => order.push('quit'));
    // An independent startup completes while the old response is held open.
    const next = wda.createAgent();
    await next.launch('next');
    const remaining = await wda.openSockets();
    order.push('respond');
    response.end(JSON.stringify({value: null}));
    assert.equal(await deletion, null);
    await quitting;
    const afterResponse = await wda.openSockets();
    t.diagnostic(
      `Open sockets before quit, at next launch, after DELETE: ${beforeQuit}, ${remaining}, ${afterResponse}`,
    );
    assert.deepEqual(order, ['quit', 'respond']);
    assert.deepEqual([beforeQuit, remaining, afterResponse], [3, 1, 0]);
  });

  it('lets a queued request use the last busy socket and closes it afterwards', async function (t) {
    const {promise, resolve} = Promise.withResolvers<ServerResponse>();
    const wda = await startFakeWda(t, resolve);
    const agent = wda.createAgent();
    await agent.launch('test');
    assert.ok(agent.jwproxy);
    const {httpAgent} = agent.jwproxy;
    httpAgent.maxSockets = 1;
    const deletion = agent.jwproxy.command('/session/test', 'DELETE');
    const response = await promise;
    const queued = agent.jwproxy.command('/status', 'GET');

    async function quitOnceQueued() {
      try {
        await t.waitFor(() => assert.equal(Object.values(httpAgent.requests).flat().length, 1));
        await agent.quit();
      } finally {
        response.end(JSON.stringify({value: null}));
      }
    }
    const [deleted, status] = await Promise.all([deletion, queued, quitOnceQueued()]);
    assert.equal(deleted, null);
    assert.deepEqual(status, {ready: true});
    assert.equal(wda.acceptedConnections(), 2);
    assert.equal(await wda.openSockets(), 0);
  });
});

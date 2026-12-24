import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';

import {WebSocket} from 'ws';

import {DetoxSession} from '../../../lib/session/detox-session.js';
import {
  DetoxAppDisconnectedError,
  DetoxConnectTimeoutError,
  DetoxRequestTimeoutError,
  DetoxTestFailedError,
} from '../../../lib/session/errors.js';
import {DEFAULT_HIERARCHY, FakeApp} from '../fake-app.js';

describe('DetoxSession', () => {
  let session: DetoxSession | undefined;
  afterEach(async () => {
    await session?.stop();
    session = undefined;
  });

  it('listens on a free local port and exposes launch arguments', async () => {
    session = await DetoxSession.start({sessionId: 'sid'});
    assert.ok(session.port > 0);
    assert.deepEqual(session.launchArguments, [
      '-detoxServer',
      `ws://127.0.0.1:${session.port}`,
      '-detoxSessionId',
      'sid',
    ]);
  });

  it('waits for login and isReady', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments);
    const ready = session.waitForApp(2000);
    await app.connect();
    await ready;
    assert.ok(session.isAppConnected);
    assert.ok(app.received.some((m) => m.type === 'loginSuccess'));
    assert.ok(app.received.some((m) => m.type === 'isReady' && m.messageId === -1000));
  });

  it('times out when the app never connects', async () => {
    session = await DetoxSession.start();
    await assert.rejects(session.waitForApp(100), DetoxConnectTimeoutError);
  });

  it('times out when the app logs in but never answers isReady', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments, () => undefined);
    const ready = session.waitForApp(200);
    await app.connect();
    await assert.rejects(ready, DetoxConnectTimeoutError);
  });

  it('rejects logins with a foreign session id or a non-app role', async () => {
    session = await DetoxSession.start({sessionId: 'sid'});
    await new FakeApp(`ws://127.0.0.1:${session.port}`, 'other').connect();
    await new FakeApp(`ws://127.0.0.1:${session.port}`, 'sid').connect('tester');
    await assert.rejects(session.waitForApp(200), DetoxConnectTimeoutError);
    assert.equal(session.isAppConnected, false);
  });

  it('ignores valid JSON that is not an object', async () => {
    session = await DetoxSession.start({sessionId: 'sid'});
    const ws = new WebSocket(`ws://127.0.0.1:${session.port}`);
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    for (const raw of ['null', '1', '"x"', '[]', 'true']) {
      ws.send(raw);
    }
    await new FakeApp(`ws://127.0.0.1:${session.port}`, 'sid').connect();
    await session.waitForApp(2000);
    ws.close();
  });

  it('correlates concurrent responses by messageId', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments);
    await app.connect();
    await session.waitForApp(2000);
    const [status, xml] = await Promise.all([session.send('currentStatus'), session.send('generateViewHierarchyXml')]);
    assert.equal(status.type, 'currentStatusResult');
    assert.equal(xml.params?.viewHierarchy, DEFAULT_HIERARCHY);
  });

  it('maps invoke answers: result, testFailed and error', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments, (msg) => {
      if (msg.type === 'isReady') {
        return {type: 'ready'};
      }
      switch (msg.params.case) {
        case 'ok':
          return {type: 'invokeResult', params: {value: 1}};
        case 'failed':
          return {type: 'testFailed', params: {details: 'No elements found', viewHierarchy: '<x/>'}};
        default:
          return {type: 'error', params: {error: 'boom'}};
      }
    });
    await app.connect();
    await session.waitForApp(2000);
    assert.deepEqual(await session.invoke({case: 'ok'}), {value: 1});
    await assert.rejects(session.invoke({case: 'failed'}), (err: DetoxTestFailedError) => {
      assert.ok(err instanceof DetoxTestFailedError);
      assert.equal(err.details, 'No elements found');
      assert.equal(err.viewHierarchy, '<x/>');
      return true;
    });
    await assert.rejects(session.invoke({case: 'error'}), /boom/);
  });

  it('fails a request that gets no answer', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments, (msg) =>
      msg.type === 'isReady' ? {type: 'ready'} : undefined,
    );
    await app.connect();
    await session.waitForApp(2000);
    await assert.rejects(session.send('currentStatus', {}, {timeoutMs: 50}), DetoxRequestTimeoutError);
  });

  it('rejects pending requests when the app disconnects', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments, (msg) =>
      msg.type === 'isReady' ? {type: 'ready'} : undefined,
    );
    await app.connect();
    await session.waitForApp(2000);
    const pending = session.send('currentStatus');
    app.disconnect();
    await assert.rejects(pending, DetoxAppDisconnectedError);
    assert.equal(session.isAppConnected, false);
    await assert.rejects(session.send('currentStatus'), DetoxAppDisconnectedError);
  });

  it('accepts a relaunched app', async () => {
    session = await DetoxSession.start();
    const first = FakeApp.fromArgs(session.launchArguments);
    await first.connect();
    await session.waitForApp(2000);
    first.disconnect();
    const second = FakeApp.fromArgs(session.launchArguments);
    await second.connect();
    await session.waitForApp(2000);
    assert.equal((await session.send('currentStatus')).type, 'currentStatusResult');
  });

  it('counts logins, so a relaunch is noticeable', async () => {
    session = await DetoxSession.start();
    assert.equal(session.loginCount, 0);
    const first = FakeApp.fromArgs(session.launchArguments);
    await first.connect();
    await session.waitForApp(2000);
    assert.equal(session.loginCount, 1);
    first.disconnect();
    await FakeApp.fromArgs(session.launchArguments).connect();
    await session.waitForApp(2000);
    assert.equal(session.loginCount, 2);
  });

  it('rejects a second in-flight request with the same message id', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments, (msg) =>
      msg.type === 'isReady' ? {type: 'ready'} : undefined,
    );
    await app.connect();
    await session.waitForApp(2000);
    const first = session.send('reactNativeReload', {}, {messageId: -1000, timeoutMs: 100});
    await assert.rejects(session.send('isReady', {}, {messageId: -1000}), /already in flight/);
    await assert.rejects(first, DetoxRequestTimeoutError);
  });

  it('reports server errors after startup instead of crashing', async () => {
    const errors: Error[] = [];
    session = await DetoxSession.start({onError: (e) => errors.push(e)});
    (session as any).server.emit('error', new Error('accept failed'));
    assert.deepEqual(
      errors.map((e) => e.message),
      ['accept failed'],
    );
  });

  it('stop() asks the app to clean up and closes the server', async () => {
    session = await DetoxSession.start();
    const app = FakeApp.fromArgs(session.launchArguments);
    await app.connect();
    await session.waitForApp(2000);
    const {port} = session;
    await session.stop();
    session = undefined;
    assert.ok(app.received.some((m) => m.type === 'cleanup'));
    await assert.rejects(new FakeApp(`ws://127.0.0.1:${port}`, 'x').connect());
  });
});

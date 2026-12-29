import assert from 'node:assert/strict';
import {once} from 'node:events';
import {Duplex} from 'node:stream';
import {type TestContext, describe, it} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

import type {PlistDictionary} from '../../../src/lib/types.js';
import {BaseService} from '../../../src/services/ios/base-service.js';
import type SyslogServiceClass from '../../../src/services/ios/syslog-service/index.js';
import {SyslogLogLevel} from '../../../src/services/ios/syslog-service/syslog-entry-parser.js';
import {
  type FakeRelayDaemon,
  type FakeRelayOptions,
  STARTED,
  frameActivityReply,
  startFakeRelayDaemon,
} from '../../helpers/fake-relay-daemon.js';
import {mockImport} from '../../helpers/mock-module.js';

const BINARY_SERVICE = {serviceName: 'com.apple.os_trace_relay.shim.remote', port: '1'};
const TEXT_SERVICE = {serviceName: 'com.apple.syslog_relay.shim.remote', port: '1'};
const REFUSED = {Status: 'RequestFailed'};
const SETTLE_MS = 100;
const EVENT_TIMEOUT_MS = 5000;

function createSyslogEntryBuffer(message: string): Buffer {
  const filename = '/usr/bin/myapp\0';
  const imageName = 'MyApp\0';
  const messageBytes = `${message}\0`;
  const headerSize = 129;
  const totalSize =
    headerSize + Buffer.byteLength(filename) + Buffer.byteLength(imageName) + Buffer.byteLength(messageBytes);
  const buffer = Buffer.alloc(totalSize);
  buffer.fill(0, 0, headerSize);
  buffer.writeUInt32LE(1234, 9);
  buffer.writeUInt32LE(1700000000, 55);
  buffer.writeUInt32LE(500000, 63);
  buffer.writeUInt8(SyslogLogLevel.Info, 68);
  buffer.writeUInt16LE(Buffer.byteLength(imageName), 107);
  buffer.writeUInt16LE(Buffer.byteLength(messageBytes), 109);
  let offset = headerSize;
  buffer.write(filename, offset);
  offset += Buffer.byteLength(filename);
  buffer.write(imageName, offset);
  offset += Buffer.byteLength(imageName);
  buffer.write(messageBytes, offset);
  return buffer;
}

function frameSyslogEntry(message: string): Buffer {
  const entry = createSyslogEntryBuffer(message);
  const header = Buffer.alloc(5);
  header.writeUInt8(0x02, 0);
  header.writeUInt32LE(entry.length, 1);
  return Buffer.concat([header, entry]);
}

/**
 * Runs `body` against a SyslogService whose shim services resolve to a fresh fake daemon,
 * then tears both down.
 */
async function withSyslog(
  t: TestContext,
  options: FakeRelayOptions,
  body: (service: SyslogServiceClass, daemon: FakeRelayDaemon) => Promise<void>,
): Promise<void> {
  const daemon = await startFakeRelayDaemon(options);
  const {default: Service} = await mockImport<{default: typeof SyslogServiceClass}>(
    t,
    '../../../src/services/ios/syslog-service/index.js',
    import.meta.url,
    {
      '../../../src/services/ios/base-service.js': {
        BaseService: class extends BaseService {
          protected override async resolveServiceAddress(): Promise<[string, number]> {
            return ['127.0.0.1', daemon.port];
          }
        },
      },
    },
  );
  const service = new Service('test-udid');
  // Unlike a finally block, this also runs if the test times out
  t.after(async () => {
    await service.stop();
    await daemon.close();
  });
  await body(service, daemon);
}

/**
 * Collects every 'message' event the service emits.
 */
function collectMessages(service: SyslogServiceClass): string[] {
  const messages: string[] = [];
  service.on('message', (message: string) => messages.push(message));
  return messages;
}

/**
 * Collects the names of the 'error' and 'stop' events in the order the service emits them,
 * along with the errors.
 */
function collectEndEvents(service: SyslogServiceClass): {names: string[]; errors: Error[]} {
  const names: string[] = [];
  const errors: Error[] = [];
  service.on('error', (error: Error) => {
    names.push('error');
    errors.push(error);
  });
  service.on('stop', () => names.push('stop'));
  return {names, errors};
}

/**
 * Waits for the next 'stop' event. Unlike once(), it does not reject if 'error' comes first.
 */
async function waitForStop(service: SyslogServiceClass): Promise<void> {
  await new Promise<void>((resolve) => {
    service.once('stop', () => resolve());
  });
}

/**
 * Starts a new capture from an 'error' listener once the current one is lost.
 * @returns Promise that settles along with the new capture's start()
 */
async function restartOnError(service: SyslogServiceClass): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    service.once('error', () => void service.start(BINARY_SERVICE).then(resolve, reject));
  });
}

describe('SyslogService against a shim daemon', function () {
  it('reports the StartActivity reply, not the StartService greeting', async function (t) {
    await withSyslog(t, {}, async (service) => {
      const started = once(service, 'start');
      await service.start(BINARY_SERVICE);

      assert.deepEqual(await started, [STARTED]);
    });
  });

  it('rejects when the device refuses StartActivity', async function (t) {
    await withSyslog(t, {reply: () => frameActivityReply(REFUSED)}, async (service) => {
      await assert.rejects(service.start(BINARY_SERVICE), /StartActivity failed/);
    });
  });

  it('closes the connection when StartActivity is refused', async function (t) {
    await withSyslog(t, {reply: () => frameActivityReply(REFUSED)}, async (service, daemon) => {
      await assert.rejects(service.start(BINARY_SERVICE));
      await delay(SETTLE_MS);

      assert.equal(daemon.openConnections(), 0);
    });
  });

  it('closes the connection when stopped while starting', async function (t) {
    await withSyslog(t, {}, async (service, daemon) => {
      const starting = service.start(BINARY_SERVICE);
      await service.stop();

      await assert.rejects(starting, /while starting/);
      await delay(SETTLE_MS);
      assert.equal(daemon.openConnections(), 0);
    });
  });

  it('closes the text relay connection when stopped while starting', async function (t) {
    await withSyslog(t, {}, async (service, daemon) => {
      const starting = service.start(TEXT_SERVICE, {textMode: true});
      await service.stop();

      await assert.rejects(starting, /while starting/);
      await delay(SETTLE_MS);
      assert.equal(daemon.openConnections(), 0);
    });
  });

  it('keeps syslog entries that arrive with the StartActivity reply', async function (t) {
    const reply = () => Buffer.concat([frameActivityReply(STARTED), frameSyslogEntry('first entry')]);
    await withSyslog(t, {reply}, async (service) => {
      const messages = collectMessages(service);
      await service.start(BINARY_SERVICE);
      await delay(SETTLE_MS);

      assert.ok(messages.some((message) => message.includes('first entry')));
    });
  });

  it('keeps text lines that arrive with the StartService greeting', async function (t) {
    await withSyslog(t, {afterCheckin: Buffer.from('line one\n\0line two\n\0')}, async (service) => {
      const messages = collectMessages(service);
      await service.start(TEXT_SERVICE, {textMode: true});
      await delay(SETTLE_MS);

      assert.deepEqual(messages, ['line one', 'line two']);
    });
  });

  for (const [mode, service, textMode, how, message] of [
    ['binary', BINARY_SERVICE, false, 'reset', /^Syslog connection was lost: .*ECONNRESET/],
    ['binary', BINARY_SERVICE, false, 'end', /^Syslog connection was lost$/],
    ['text', TEXT_SERVICE, true, 'reset', /^Syslog connection was lost: .*ECONNRESET/],
    ['text', TEXT_SERVICE, true, 'end', /^Syslog connection was lost$/],
  ] as const) {
    it(`reports a lost connection in ${mode} mode (${how})`, {timeout: EVENT_TIMEOUT_MS}, async function (t) {
      await withSyslog(t, {}, async (syslog, daemon) => {
        const {names, errors} = collectEndEvents(syslog);
        await syslog.start(service, {textMode});
        const stopped = waitForStop(syslog);
        daemon.dropConnections(how);
        await stopped;

        assert.deepEqual(names, ['error', 'stop']);
        assert.match(errors[0].message, message);
      });
    });
  }

  it('does not report an error when stopped by the caller', async function (t) {
    await withSyslog(t, {}, async (service) => {
      const {names} = collectEndEvents(service);
      await service.start(BINARY_SERVICE);
      await service.stop();
      await delay(SETTLE_MS);

      assert.deepEqual(names, ['stop']);
    });
  });

  it('only emits stop for a lost connection when nobody listens for errors', async function (t) {
    await withSyslog(t, {}, async (service, daemon) => {
      await service.start(BINARY_SERVICE);
      const stopped = once(service, 'stop', {signal: AbortSignal.timeout(1000)});
      // once() adds its own error listener
      service.removeAllListeners('error');
      daemon.dropConnections();

      await stopped;
    });
  });

  it('can start again after the connection was lost', {timeout: EVENT_TIMEOUT_MS}, async function (t) {
    const reply = () => Buffer.concat([frameActivityReply(STARTED), frameSyslogEntry('an entry')]);
    await withSyslog(t, {reply}, async (service, daemon) => {
      const messages = collectMessages(service);
      const {names} = collectEndEvents(service);
      await service.start(BINARY_SERVICE);
      const stopped = waitForStop(service);
      daemon.dropConnections();
      await stopped;
      await service.start(BINARY_SERVICE);

      assert.equal(messages.length, 2);
      assert.deepEqual(names, ['error', 'stop']);
      assert.equal(daemon.openConnections(), 1);
    });
  });

  it(
    'does not emit stop if an error listener has started a new capture',
    {timeout: EVENT_TIMEOUT_MS},
    async function (t) {
      const reply = () => Buffer.concat([frameActivityReply(STARTED), frameSyslogEntry('an entry')]);
      await withSyslog(t, {reply}, async (service, daemon) => {
        const messages = collectMessages(service);
        const {names} = collectEndEvents(service);
        const restarted = restartOnError(service);
        await service.start(BINARY_SERVICE);
        daemon.dropConnections();
        await restarted;

        assert.deepEqual(names, ['error']);
        assert.equal(messages.length, 2);
        assert.equal(daemon.openConnections(), 1);
      });
    },
  );

  it(
    'emits stop once if the capture started by an error listener fails',
    {timeout: EVENT_TIMEOUT_MS},
    async function (t) {
      const replies = [STARTED, REFUSED];
      const reply = () => frameActivityReply(replies.shift() ?? REFUSED);
      await withSyslog(t, {reply}, async (service, daemon) => {
        const {names} = collectEndEvents(service);
        const restarted = restartOnError(service);
        await service.start(BINARY_SERVICE);
        daemon.dropConnections();

        await assert.rejects(restarted, /StartActivity failed/);
        assert.deepEqual(names, ['error', 'stop']);
      });
    },
  );

  it(
    'emits stop once if error listeners start and stop a new capture',
    {timeout: EVENT_TIMEOUT_MS},
    async function (t) {
      await withSyslog(t, {}, async (service, daemon) => {
        const {names} = collectEndEvents(service);
        const restarted = restartOnError(service);
        service.once('error', () => void service.stop());
        await service.start(BINARY_SERVICE);
        daemon.dropConnections();

        await assert.rejects(restarted, /while starting/);
        assert.deepEqual(names, ['error', 'stop']);
      });
    },
  );

  it(
    'emits stop once if a newer start replaces the one of an error listener and fails',
    {timeout: EVENT_TIMEOUT_MS},
    async function (t) {
      const replies = [STARTED];
      const reply = () => frameActivityReply(replies.shift() ?? REFUSED);
      await withSyslog(t, {reply}, async (service, daemon) => {
        const {names} = collectEndEvents(service);
        const restarted = restartOnError(service);
        await service.start(BINARY_SERVICE);
        const lost = once(service, 'error');
        daemon.dropConnections();
        await lost;

        await Promise.all([assert.rejects(service.start(BINARY_SERVICE)), assert.rejects(restarted)]);
        assert.deepEqual(names, ['error', 'stop']);
      });
    },
  );

  for (const olderReply of [REFUSED, STARTED]) {
    it(
      `keeps the newest capture if start calls overlap (${olderReply.Status} for the older one)`,
      {timeout: EVENT_TIMEOUT_MS},
      async function (t) {
        const reply = ({Pid}: PlistDictionary) => frameActivityReply(Pid === 99 ? olderReply : STARTED);
        await withSyslog(t, {reply}, async (service, daemon) => {
          await service.start(BINARY_SERVICE);

          const older = service.start(BINARY_SERVICE, {pid: 99});
          const newer = service.start(BINARY_SERVICE, {pid: 2});
          await Promise.all([assert.rejects(older), newer]);
          await delay(SETTLE_MS);
          assert.equal(daemon.openConnections(), 1);

          await service.stop();
          await delay(SETTLE_MS);
          assert.equal(daemon.openConnections(), 0);
        });
      },
    );
  }

  it('can be stopped while replacing a running capture', {timeout: EVENT_TIMEOUT_MS}, async function (t) {
    await withSyslog(t, {}, async (service, daemon) => {
      await service.start(BINARY_SERVICE);

      const starting = service.start(BINARY_SERVICE);
      await Promise.all([assert.rejects(starting, /while starting/), service.stop()]);
      await delay(SETTLE_MS);
      assert.equal(daemon.openConnections(), 0);
    });
  });

  it('keeps the capture that a stop listener starts', {timeout: EVENT_TIMEOUT_MS}, async function (t) {
    await withSyslog(t, {}, async (service, daemon) => {
      await service.start(BINARY_SERVICE);
      const restarted = new Promise<void>((resolve, reject) => {
        service.once('stop', () => void service.start(BINARY_SERVICE).then(resolve, reject));
      });

      await assert.rejects(service.start(BINARY_SERVICE), /while starting/);
      await restarted;
      await delay(SETTLE_MS);
      assert.equal(daemon.openConnections(), 1);
    });
  });

  it('stays stopped if a stop listener starts a capture and stops it', {timeout: EVENT_TIMEOUT_MS}, async function (t) {
    await withSyslog(t, {}, async (service, daemon) => {
      await service.start(BINARY_SERVICE);
      const starts: Promise<void>[] = [];
      service.once('stop', () => {
        starts.push(service.start(BINARY_SERVICE));
        void service.stop();
      });
      starts.push(service.start(BINARY_SERVICE));

      await Promise.all(starts.map((starting) => assert.rejects(starting, /while starting/)));
      await delay(SETTLE_MS);
      assert.equal(daemon.openConnections(), 0);
    });
  });

  it('ends the capture if a start listener throws', {timeout: EVENT_TIMEOUT_MS}, async function (t) {
    await withSyslog(t, {}, async (service) => {
      const {names} = collectEndEvents(service);
      const failure = new Error('listener failed');
      service.once('start', () => {
        throw failure;
      });

      await assert.rejects(service.start(BINARY_SERVICE), (error) => error === failure);
      assert.deepEqual(names, ['stop']);

      await service.start(BINARY_SERVICE);
      assert.deepEqual(names, ['stop']);
    });
  });

  it('keeps the start error if a stop listener throws too', {timeout: EVENT_TIMEOUT_MS}, async function (t) {
    await withSyslog(t, {}, async (service, daemon) => {
      const failure = new Error('start listener failed');
      service.once('start', () => {
        throw failure;
      });
      service.once('stop', () => {
        throw new Error('stop listener failed');
      });

      await assert.rejects(service.start(BINARY_SERVICE), (error) => error === failure);
      await delay(SETTLE_MS);
      assert.equal(daemon.openConnections(), 0);
    });
  });

  it('sends Restart without waiting for a reply', async function (t) {
    await withSyslog(t, {reply: () => null}, async (service, daemon) => {
      await service.restart(BINARY_SERVICE);
      await delay(SETTLE_MS);

      assert.deepEqual(daemon.requests, [{Request: 'Restart'}]);
    });
  });

  it('closes the connection used for Restart', async function (t) {
    await withSyslog(t, {reply: () => null}, async (service, daemon) => {
      await service.restart(BINARY_SERVICE);
      await delay(SETTLE_MS);

      assert.equal(daemon.openConnections(), 0);
    });
  });
});

describe('SyslogService binary mode', function () {
  it('reads framed syslog entries from the service socket after StartActivity', async function (t) {
    const socket = new Duplex({
      read() {},
      write(chunk, encoding, callback) {
        callback();
      },
    });
    socket.push(frameActivityReply(STARTED));

    const {default: SyslogService} = await mockImport(
      t,
      '../../../src/services/ios/syslog-service/index.js',
      import.meta.url,
      {
        '../../../src/services/ios/base-service.js': {
          BaseService: class {
            async startRawShimService() {
              return socket;
            }
          },
        },
      },
    );

    const service = new SyslogService('test-udid');
    const messages: string[] = [];
    service.on('message', (msg: string) => messages.push(msg));

    const startPromise = service.start({serviceName: 'com.apple.os_trace_relay.shim.remote', port: '1'}, {pid: -1});

    await startPromise;

    socket.push(frameSyslogEntry('hello from socket'));

    await new Promise((resolve) => setTimeout(resolve, 50));

    await service.stop();

    assert.strictEqual(
      messages.some((m) => m.includes('hello from socket')),
      true,
    );
  });
});

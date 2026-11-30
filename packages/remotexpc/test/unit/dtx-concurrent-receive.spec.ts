import assert from 'node:assert/strict';
import {type TestContext, describe, it} from 'node:test';

import {ChannelFragmenter, isReplyTo} from '../../src/services/ios/dvt/channel-fragmenter.js';
import {DTX_CONSTANTS, DTXMessage} from '../../src/services/ios/dvt/dtx-message.js';
import {DVTSecureSocketProxyService} from '../../src/services/ios/dvt/index.js';
import {DvtTestmanagedProxyService} from '../../src/services/ios/testmanagerd/index.js';
import {type DtxService, buildDtxMessage, connectOverStub, createSocketStub, tick} from './dvt/dtx-fixtures.js';

const TEST_OPTIONS = {timeout: 2000};

const SERVICES: Array<[string, new (udid: string) => DtxService]> = [
  ['DVTSecureSocketProxyService', DVTSecureSocketProxyService],
  ['DvtTestmanagedProxyService', DvtTestmanagedProxyService],
];

/** The service's per-channel message queues. */
function channelQueues(service: DtxService): Map<number, ChannelFragmenter> {
  return (service as unknown as {channelMessages: Map<number, ChannelFragmenter>}).channelMessages;
}

/** Registers channels the way makeChannel does, so receivers can wait on them. */
function openChannels(service: DtxService, ...channels: number[]): void {
  for (const channel of channels) {
    channelQueues(service).set(channel, new ChannelFragmenter());
  }
}

function byLength(a: Buffer | null, b: Buffer | null): number {
  return (a?.length ?? 0) - (b?.length ?? 0);
}

/** Reconnects `service` over a fresh socket and checks that it receives normally. */
async function assertReceivesAfterReconnect(t: TestContext, service: DtxService): Promise<void> {
  const socket = await connectOverStub(t, service, {skipHandshake: true});
  const body = Buffer.alloc(8, 0x55);
  const received = service.recvMessage(0);
  socket.push(buildDtxMessage(body));
  const [data] = await received;
  assert.deepStrictEqual(data, body);
}

/** A device-initiated message on `channelCode` that expects a reply, the way testmanagerd sends callbacks. */
function buildCallbackExpectingReply(channelCode: number, identifier: number): Buffer {
  const payload = buildDtxMessage(8).subarray(DTX_CONSTANTS.MESSAGE_HEADER_SIZE);
  const header = DTXMessage.buildMessageHeader({
    magic: DTX_CONSTANTS.MESSAGE_HEADER_MAGIC,
    cb: DTX_CONSTANTS.MESSAGE_HEADER_SIZE,
    fragmentId: 0,
    fragmentCount: 1,
    length: payload.length,
    identifier,
    conversationIndex: 0,
    channelCode,
    expectsReply: 1,
  });
  return Buffer.concat([header, payload]);
}

for (const [name, Service] of SERVICES) {
  describe(`${name} concurrent receivers`, function () {
    it('should give concurrent receivers on different channels their own messages', TEST_OPTIONS, async function (t) {
      const service = new Service('test-udid');
      const socket = await connectOverStub(t, service, {skipHandshake: true});
      openChannels(service, 1, 2);
      const body1 = Buffer.alloc(12, 0x11);
      const body2 = Buffer.alloc(8, 0x22);

      const first = service.recvMessage(1);
      const second = service.recvMessage(2);
      socket.push(buildDtxMessage(body2, {channelCode: 2}));
      await tick();
      socket.push(buildDtxMessage(body1, {channelCode: 1}));

      const [[data1], [data2]] = await Promise.all([first, second]);
      assert.deepStrictEqual(data1, body1);
      assert.deepStrictEqual(data2, body2);
    });

    it(
      'should deliver each message once to concurrent receivers on the same channel',
      TEST_OPTIONS,
      async function (t) {
        const service = new Service('test-udid');
        const socket = await connectOverStub(t, service, {skipHandshake: true});
        const bodyA = Buffer.alloc(8, 0xaa);
        const bodyB = Buffer.alloc(12, 0xbb);

        const first = service.recvMessage(0);
        const second = service.recvMessage(0);
        socket.push(buildDtxMessage(bodyA));
        await tick();
        socket.push(buildDtxMessage(bodyB));

        const [[dataA], [dataB]] = await Promise.all([first, second]);
        assert.deepStrictEqual([dataA, dataB].sort(byLength), [bodyA, bodyB]);
      },
    );

    it(
      'should not duplicate a payload when a second receiver starts while the first waits for it',
      TEST_OPTIONS,
      async function (t) {
        const service = new Service('test-udid');
        const socket = await connectOverStub(t, service, {skipHandshake: true});
        openChannels(service, 1, 2);
        const body1 = Buffer.alloc(40, 0x11);
        const body2 = Buffer.alloc(8, 0x22);
        const message1 = buildDtxMessage(body1, {channelCode: 1});

        const first = service.recvMessage(1);
        socket.push(message1.subarray(0, DTX_CONSTANTS.MESSAGE_HEADER_SIZE));
        await tick();
        const second = service.recvMessage(2);
        await tick();
        socket.push(message1.subarray(DTX_CONSTANTS.MESSAGE_HEADER_SIZE));
        await tick();
        socket.push(buildDtxMessage(body2, {channelCode: 2}));

        const [[data1], [data2]] = await Promise.all([first, second]);
        assert.deepStrictEqual(data1, body1);
        assert.deepStrictEqual(data2, body2);
      },
    );

    it(
      'should hand a queued message to its receiver while another receiver waits for data',
      TEST_OPTIONS,
      async function (t) {
        const service = new Service('test-udid');
        const socket = await connectOverStub(t, service, {skipHandshake: true});
        openChannels(service, 1, 2, 3);
        const body3 = Buffer.alloc(8, 0x33);

        const first = service.recvMessage(1);
        const second = service.recvMessage(2);
        const third = service.recvMessage(3);
        await tick();
        socket.push(buildDtxMessage(body3, {channelCode: 3}));

        const [data3] = await third;
        assert.deepStrictEqual(data3, body3);

        socket.push(buildDtxMessage(4, {channelCode: 1}));
        socket.push(buildDtxMessage(4, {channelCode: 2}));
        await Promise.all([first, second]);
      },
    );

    it(
      'should give a reply to the receiver waiting for it, not to a concurrent unfiltered receiver',
      TEST_OPTIONS,
      async function (t) {
        const service = new Service('test-udid');
        const socket = await connectOverStub(t, service, {skipHandshake: true});
        const replyBody = Buffer.alloc(9, 0x77);
        const callbackBody = Buffer.alloc(5, 0x55);

        const unfiltered = service.recvMessage(0);
        const reply = service.recvMessage(0, undefined, isReplyTo(7));
        socket.push(buildDtxMessage(replyBody, {identifier: 7, conversationIndex: 1}));
        socket.push(buildDtxMessage(callbackBody, {identifier: 8}));

        const [[replyData], [unfilteredData]] = await Promise.all([reply, unfiltered]);
        assert.deepStrictEqual(replyData, replyBody);
        assert.deepStrictEqual(unfilteredData, callbackBody);
      },
    );

    it('should let a waiting receiver abort without disturbing the one reading', TEST_OPTIONS, async function (t) {
      const service = new Service('test-udid');
      const socket = await connectOverStub(t, service, {skipHandshake: true});
      openChannels(service, 1, 2);
      const body1 = Buffer.alloc(12, 0x11);
      const body2 = Buffer.alloc(8, 0x22);

      const first = service.recvMessage(1);
      const controller = new AbortController();
      const aborted = service.recvMessage(2, controller.signal);
      await tick();
      controller.abort();
      await assert.rejects(aborted, {name: 'AbortError'});

      socket.push(buildDtxMessage(body1, {channelCode: 1}));
      const [data1] = await first;
      assert.deepStrictEqual(data1, body1);

      const second = service.recvMessage(2);
      socket.push(buildDtxMessage(body2, {channelCode: 2}));
      const [data2] = await second;
      assert.deepStrictEqual(data2, body2);
    });

    it('should let a waiting receiver take over when the reader aborts mid-header', TEST_OPTIONS, async function (t) {
      const service = new Service('test-udid');
      const socket = await connectOverStub(t, service, {skipHandshake: true});
      openChannels(service, 1, 2);
      const body2 = Buffer.alloc(8, 0x22);
      const message2 = buildDtxMessage(body2, {channelCode: 2});

      const controller = new AbortController();
      const reader = service.recvMessage(1, controller.signal);
      const waiter = service.recvMessage(2);
      socket.push(message2.subarray(0, 10));
      await tick();
      controller.abort();
      await assert.rejects(reader, {name: 'AbortError'});

      socket.push(message2.subarray(10));
      const [data2] = await waiter;
      assert.deepStrictEqual(data2, body2);
    });

    it('should end pending receives on close and start clean after reconnecting', TEST_OPTIONS, async function (t) {
      const service = new Service('test-udid');
      const oldSocket = await connectOverStub(t, service, {skipHandshake: true});

      const pending = [service.recvMessage(0), service.recvMessage(0)];
      oldSocket.push(buildDtxMessage(8).subarray(0, 10));
      await tick();
      await service.close();
      for (const receive of pending) {
        await assert.rejects(receive);
      }

      await assertReceivesAfterReconnect(t, service);
    });

    it('should drop data that arrives just as the service closes', TEST_OPTIONS, async function (t) {
      const service = new Service('test-udid');
      const oldSocket = await connectOverStub(t, service, {skipHandshake: true});

      const pending = service.recvMessage(0);
      await tick();
      oldSocket.push(buildDtxMessage(8).subarray(0, 10));
      await service.close();
      await assert.rejects(pending);

      await assertReceivesAfterReconnect(t, service);
    });

    it(
      'should not give the next connection a message read just as the service closes',
      TEST_OPTIONS,
      async function (t) {
        for (let hops = 0; hops <= 8; hops++) {
          const service = new Service('test-udid');
          const oldSocket = await connectOverStub(t, service, {skipHandshake: true});
          const pending = service.recvMessage(0);
          pending.catch(() => {});
          await tick();

          oldSocket.push(buildDtxMessage(Buffer.alloc(8, 0xee)));
          for (let hop = 0; hop < hops; hop++) {
            await Promise.resolve();
          }
          await service.close();

          await assertReceivesAfterReconnect(t, service);
        }
      },
    );

    it(
      'should not add channels to the next connection from a header read just as the service closes',
      TEST_OPTIONS,
      async function (t) {
        for (let hops = 0; hops <= 8; hops++) {
          const service = new Service('test-udid');
          const oldSocket = await connectOverStub(t, service, {skipHandshake: true});
          const pending = service.recvMessage(0);
          pending.catch(() => {});
          await tick();

          oldSocket.push(buildDtxMessage(8, {channelCode: 5}));
          for (let hop = 0; hop < hops; hop++) {
            await Promise.resolve();
          }
          await service.close();
          await connectOverStub(t, service, {skipHandshake: true});

          assert.ok(!channelQueues(service).has(5));
        }
      },
    );

    it(
      'should start clean after reconnecting when the device dropped the connection',
      TEST_OPTIONS,
      async function (t) {
        const service = new Service('test-udid');
        const oldSocket = await connectOverStub(t, service, {skipHandshake: true});

        oldSocket.destroy();
        await tick();
        await service.close();

        await assertReceivesAfterReconnect(t, service);
      },
    );
  });
}

describe('DvtTestmanagedProxyService auto-reply', function () {
  it('should auto-reply to a callback on a channel nobody is receiving on', TEST_OPTIONS, async function (t) {
    const writes: Buffer[] = [];
    const service = new DvtTestmanagedProxyService('test-udid');
    const socket = await connectOverStub(t, service, {
      socket: createSocketStub((chunk) => writes.push(chunk)),
      skipHandshake: true,
    });
    openChannels(service, 1, 2);

    const receiving = service.recvMessage(1);
    socket.push(buildCallbackExpectingReply(2, 5));
    socket.push(buildDtxMessage(4, {channelCode: 1}));
    await receiving;

    assert.strictEqual(writes.length, 1);
    const reply = DTXMessage.parseMessageHeader(writes[0]);
    assert.deepStrictEqual([reply.channelCode, reply.identifier, reply.conversationIndex], [2, 5, 1]);
  });

  it('should not report an auto-replied callback as still expecting a reply', TEST_OPTIONS, async function (t) {
    const service = new DvtTestmanagedProxyService('test-udid');
    const socket = await connectOverStub(t, service, {skipHandshake: true});
    openChannels(service, 1, 2);

    const receiving = service.recvMessage(1);
    socket.push(buildCallbackExpectingReply(2, 5));
    socket.push(buildDtxMessage(4, {channelCode: 1}));
    await receiving;
    await service.recvMessage(2);

    assert.strictEqual(service.lastMessageExpectsReply(2), false);
  });

  it('should leave the reply to the receiver waiting on that channel', TEST_OPTIONS, async function (t) {
    const writes: Buffer[] = [];
    const service = new DvtTestmanagedProxyService('test-udid');
    const socket = await connectOverStub(t, service, {
      socket: createSocketStub((chunk) => writes.push(chunk)),
      skipHandshake: true,
    });
    openChannels(service, 1, 2);

    const first = service.recvMessage(1);
    const second = service.recvMessage(2);
    socket.push(buildCallbackExpectingReply(2, 5));
    await second;
    assert.strictEqual(writes.length, 0);

    socket.push(buildDtxMessage(4, {channelCode: 1}));
    await first;
  });
});

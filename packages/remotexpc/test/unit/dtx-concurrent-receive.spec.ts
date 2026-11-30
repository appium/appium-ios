import assert from 'node:assert/strict';
import {type TestContext, describe, it} from 'node:test';

import {ChannelFragmenter} from '../../src/services/ios/dvt/channel-fragmenter.js';
import {DTX_CONSTANTS} from '../../src/services/ios/dvt/dtx-message.js';
import {DVTSecureSocketProxyService} from '../../src/services/ios/dvt/index.js';
import {DvtTestmanagedProxyService} from '../../src/services/ios/testmanagerd/index.js';
import {type DtxService, buildDtxMessage, connectOverStub, tick} from './dvt/dtx-fixtures.js';

const TEST_OPTIONS = {timeout: 2000};

const SERVICES: Array<[string, new (udid: string) => DtxService]> = [
  ['DVTSecureSocketProxyService', DVTSecureSocketProxyService],
  ['DvtTestmanagedProxyService', DvtTestmanagedProxyService],
];

/** Registers channels the way makeChannel does, so receivers can wait on them. */
function openChannels(service: DtxService, ...channels: number[]): void {
  const fragmenters = (service as unknown as {channelMessages: Map<number, ChannelFragmenter>}).channelMessages;
  for (const channel of channels) {
    fragmenters.set(channel, new ChannelFragmenter());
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

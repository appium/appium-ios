import assert from 'node:assert/strict';
import type {Duplex} from 'node:stream';
import {describe, it} from 'node:test';

import type {ChannelFragmenter} from '../../src/services/ios/dvt/channel-fragmenter.js';
import {DVTSecureSocketProxyService} from '../../src/services/ios/dvt/index.js';
import {DvtTestmanagedProxyService} from '../../src/services/ios/testmanagerd/index.js';
import {
  type DtxService,
  buildDtxMessage,
  buildFragmentedDtxMessage,
  connectOverStub,
  createSocketStub,
  isSettled,
  tick,
} from './dvt/dtx-fixtures.js';

const BROADCAST_CHANNEL = 0;
const RECEIVE_TIMEOUT_MS = 2000;

const SERVICES: Array<[string, new (udid: string) => DtxService]> = [
  ['DVTSecureSocketProxyService', DVTSecureSocketProxyService],
  ['DvtTestmanagedProxyService', DvtTestmanagedProxyService],
];

/**
 * Channel-0 messages that are not the reply to request `identifier`: one the
 * device started itself that reuses the identifier, and a reply to another request.
 */
function buildUnrelatedMessages(identifier: number): {frames: Buffer; bodies: Buffer[]} {
  const deviceInitiated = Buffer.alloc(7, 0x43);
  const otherReply = Buffer.alloc(9, 0x44);
  return {
    frames: Buffer.concat([
      buildDtxMessage(deviceInitiated, {identifier}),
      buildDtxMessage(otherReply, {identifier: identifier + 1000, conversationIndex: 1}),
    ]),
    bodies: [deviceInitiated, otherReply],
  };
}

/**
 * A socket that answers the first frame written to it (the handshake) by echoing
 * it back, the way the device replies with its own capabilities, with `trailing`
 * in the same chunk.
 */
function createHandshakeSocket(trailing: Buffer): Duplex {
  let answered = false;
  return createSocketStub((chunk, socket) => {
    if (!answered) {
      answered = true;
      socket.push(Buffer.concat([chunk, trailing]));
    }
  });
}

/** How many complete messages wait in the service's queue for `channel`. */
function queuedMessageCount(service: DtxService, channel: number): number {
  const fragmenters = (service as unknown as {channelMessages: Map<number, ChannelFragmenter>}).channelMessages;
  const fragmenter = fragmenters.get(channel) as unknown as {messages: unknown[]} | undefined;
  return fragmenter?.messages.length ?? 0;
}

async function withTimeout<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), RECEIVE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitUntil(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + RECEIVE_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await tick();
  }
}

for (const [name, Service] of SERVICES) {
  describe(`${name} handshake`, function () {
    it('should deliver a message that arrives in the same chunk as the handshake reply', async function (t) {
      const service = new Service('test-udid');
      const body = Buffer.alloc(12, 0x41);
      await connectOverStub(t, service, {socket: createHandshakeSocket(buildDtxMessage(body, {identifier: 100}))});

      const [data] = await withTimeout(service.recvMessage(BROADCAST_CHANNEL), 'the buffered message');

      assert.deepStrictEqual(data, body);
    });

    it('should reassemble a multi-fragment message that arrives with the handshake reply', async function (t) {
      const service = new Service('test-udid');
      const body = Buffer.alloc(300, 0x42);
      const fragmented = buildFragmentedDtxMessage(body, 3, {identifier: 101});
      await connectOverStub(t, service, {socket: createHandshakeSocket(fragmented)});

      const [data] = await withTimeout(service.recvMessage(BROADCAST_CHANNEL), 'the fragmented message');

      assert.deepStrictEqual(data, body);
    });

    for (const buffered of [false, true]) {
      const when = buffered ? 'arrive with the handshake reply' : 'arrive while makeChannel waits';
      it(`should give makeChannel its own reply when unrelated channel-0 messages ${when}`, async function (t) {
        const service = new Service('test-udid');
        const early = buffered ? buildUnrelatedMessages(500) : null;
        const socket = await connectOverStub(t, service, {
          socket: createHandshakeSocket(early?.frames ?? Buffer.alloc(0)),
        });
        const sendMessage = t.mock.method(service, 'sendMessage');

        const channelPromise = service.makeChannel('com.example.service');
        const channelSettled = isSettled(channelPromise);
        const requestId = await sendMessage.mock.calls[0]?.result;
        assert.ok(typeof requestId === 'number', 'makeChannel did not send its request');

        // Reusing the request's identifier for the device-initiated message checks the collision case.
        const unrelated = early ?? buildUnrelatedMessages(requestId);
        if (!early) {
          socket.push(unrelated.frames);
        }
        // Wait until the reader has taken every unrelated message off the socket, by
        // queueing it or (wrongly) handing it to makeChannel.
        await waitUntil(
          () => channelSettled() || queuedMessageCount(service, BROADCAST_CHANNEL) === unrelated.bodies.length,
          'the unrelated messages to be read',
        );
        assert.ok(!channelSettled(), 'makeChannel took an unrelated channel-0 message as its reply');

        socket.push(buildDtxMessage(0, {identifier: requestId, conversationIndex: 1}));
        const channel = await withTimeout(channelPromise, 'makeChannel');
        assert.strictEqual(channel.getCode(), 1);

        for (const body of unrelated.bodies) {
          const [data] = await withTimeout(service.recvMessage(BROADCAST_CHANNEL), 'an unrelated message');
          assert.deepStrictEqual(data, body, 'unrelated messages must stay queued for channel 0, in order');
        }
      });
    }
  });
}

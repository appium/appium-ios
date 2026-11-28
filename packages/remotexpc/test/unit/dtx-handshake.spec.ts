import assert from 'node:assert/strict';
import {Duplex} from 'node:stream';
import {type TestContext, describe, it} from 'node:test';

import {ServiceConnection} from '../../src/service-connection.js';
import {DTX_CONSTANTS, DTXMessage} from '../../src/services/ios/dvt/dtx-message.js';
import {DVTSecureSocketProxyService} from '../../src/services/ios/dvt/index.js';
import {DvtTestmanagedProxyService} from '../../src/services/ios/testmanagerd/index.js';

type DtxService = DVTSecureSocketProxyService | DvtTestmanagedProxyService;

const BROADCAST_CHANNEL = 0;
const RECEIVE_TIMEOUT_MS = 2000;

const SERVICES: Array<[string, new (udid: string) => DtxService]> = [
  ['DVTSecureSocketProxyService', DVTSecureSocketProxyService],
  ['DvtTestmanagedProxyService', DvtTestmanagedProxyService],
];

interface FrameOptions {
  identifier: number;
  conversationIndex?: number;
  fragmentId?: number;
  fragmentCount?: number;
}

function buildFrameHeader(length: number, options: FrameOptions): Buffer {
  return DTXMessage.buildMessageHeader({
    magic: DTX_CONSTANTS.MESSAGE_HEADER_MAGIC,
    cb: DTX_CONSTANTS.MESSAGE_HEADER_SIZE,
    fragmentId: options.fragmentId ?? 0,
    fragmentCount: options.fragmentCount ?? 1,
    length,
    identifier: options.identifier,
    conversationIndex: options.conversationIndex ?? 0,
    channelCode: BROADCAST_CHANNEL,
    expectsReply: 0,
  });
}

/** A payload header followed by `body`, with no auxiliary data. */
function buildPayload(body: Buffer): Buffer {
  const payloadHeader = DTXMessage.buildPayloadHeader({
    flags: 0,
    auxiliaryLength: 0,
    totalLength: BigInt(body.length),
  });
  return Buffer.concat([payloadHeader, body]);
}

function buildMessage(body: Buffer, options: FrameOptions): Buffer {
  const payload = buildPayload(body);
  return Buffer.concat([buildFrameHeader(payload.length, options), payload]);
}

/**
 * Splits a message the way DTX does: a header-only first fragment carrying the
 * full payload length, then the payload spread over the remaining fragments.
 */
function buildFragmentedMessage(body: Buffer, fragmentCount: number, identifier: number): Buffer {
  const payload = buildPayload(body);
  const pieceLength = Math.ceil(payload.length / (fragmentCount - 1));
  const frames = [buildFrameHeader(payload.length, {identifier, fragmentId: 0, fragmentCount})];
  for (let fragmentId = 1; fragmentId < fragmentCount; fragmentId++) {
    const piece = payload.subarray((fragmentId - 1) * pieceLength, fragmentId * pieceLength);
    frames.push(buildFrameHeader(piece.length, {identifier, fragmentId, fragmentCount}), piece);
  }
  return Buffer.concat(frames);
}

/**
 * Channel-0 messages that are not the reply to request `identifier`: one the
 * device started itself that reuses the identifier, and a reply to another request.
 */
function buildUnrelatedMessages(identifier: number): {frames: Buffer; bodies: Buffer[]} {
  const deviceInitiated = Buffer.alloc(7, 0x43);
  const otherReply = Buffer.alloc(9, 0x44);
  return {
    frames: Buffer.concat([
      buildMessage(deviceInitiated, {identifier}),
      buildMessage(otherReply, {identifier: identifier + 1000, conversationIndex: 1}),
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
  const socket = new Duplex({
    read: () => {},
    write: (chunk: Buffer, _encoding, callback) => {
      if (!answered) {
        answered = true;
        socket.push(Buffer.concat([chunk, trailing]));
      }
      callback();
    },
  });
  return socket;
}

/** Runs the real connect() and handshake over a socket stub, skipping the RSD lookup. */
async function connectOverStub(t: TestContext, service: DtxService, trailing: Buffer): Promise<Duplex> {
  const socket = createHandshakeSocket(trailing);
  const connection = new ServiceConnection(socket as any);
  t.mock.method(service, 'startLockdownWithoutCheckin', async () => connection);
  await service.connect();
  return socket;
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

/** Tracks whether a promise has settled, without awaiting it. */
function isSettled(promise: Promise<unknown>): () => boolean {
  let settled = false;
  const mark = () => {
    settled = true;
  };
  promise.then(mark, mark);
  return () => settled;
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

for (const [name, Service] of SERVICES) {
  describe(`${name} handshake`, function () {
    it('should deliver a message that arrives in the same chunk as the handshake reply', async function (t) {
      const service = new Service('test-udid');
      const body = Buffer.alloc(12, 0x41);
      await connectOverStub(t, service, buildMessage(body, {identifier: 100}));

      const [data] = await withTimeout(service.recvMessage(BROADCAST_CHANNEL), 'the buffered message');

      assert.deepStrictEqual(data, body);
    });

    it('should reassemble a multi-fragment message that arrives with the handshake reply', async function (t) {
      const service = new Service('test-udid');
      const body = Buffer.alloc(300, 0x42);
      await connectOverStub(t, service, buildFragmentedMessage(body, 3, 101));

      const [data] = await withTimeout(service.recvMessage(BROADCAST_CHANNEL), 'the fragmented message');

      assert.deepStrictEqual(data, body);
    });

    for (const buffered of [false, true]) {
      const when = buffered ? 'arrive with the handshake reply' : 'arrive while makeChannel waits';
      it(`should give makeChannel its own reply when unrelated channel-0 messages ${when}`, async function (t) {
        const service = new Service('test-udid');
        const early = buffered ? buildUnrelatedMessages(500) : null;
        const socket = await connectOverStub(t, service, early?.frames ?? Buffer.alloc(0));
        const sendMessage = t.mock.method(service, 'sendMessage');

        const channelPromise = service.makeChannel('com.example.service');
        const channelSettled = isSettled(channelPromise);
        await tick();
        const requestId = await sendMessage.mock.calls[0]?.result;
        assert.ok(typeof requestId === 'number', 'makeChannel did not send its request');

        // Reusing the request's identifier for the device-initiated message checks the collision case.
        const unrelated = early ?? buildUnrelatedMessages(requestId);
        if (!early) {
          socket.push(unrelated.frames);
        }
        await tick();
        await tick();
        assert.ok(!channelSettled(), 'makeChannel took an unrelated channel-0 message as its reply');

        socket.push(buildMessage(Buffer.alloc(0), {identifier: requestId, conversationIndex: 1}));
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

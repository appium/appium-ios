import {Duplex} from 'node:stream';
import type {TestContext} from 'node:test';

import {ServiceConnection} from '../../../src/service-connection.js';
import {DTX_CONSTANTS, DTXMessage} from '../../../src/services/ios/dvt/dtx-message.js';
import type {DVTSecureSocketProxyService} from '../../../src/services/ios/dvt/index.js';
import type {DvtTestmanagedProxyService} from '../../../src/services/ios/testmanagerd/index.js';

export type DtxService = DVTSecureSocketProxyService | DvtTestmanagedProxyService;

export interface DtxFrameOptions {
  channelCode?: number;
  identifier?: number;
  conversationIndex?: number;
  fragmentId?: number;
  fragmentCount?: number;
}

export function buildDtxFrameHeader(length: number, options: DtxFrameOptions = {}): Buffer {
  return DTXMessage.buildMessageHeader({
    magic: DTX_CONSTANTS.MESSAGE_HEADER_MAGIC,
    cb: DTX_CONSTANTS.MESSAGE_HEADER_SIZE,
    fragmentId: options.fragmentId ?? 0,
    fragmentCount: options.fragmentCount ?? 1,
    length,
    identifier: options.identifier ?? 0,
    conversationIndex: options.conversationIndex ?? 0,
    channelCode: options.channelCode ?? 0,
    expectsReply: 0,
  });
}

/** A payload header followed by `body` (or that many zero bytes), with no auxiliary data. */
function buildDtxPayload(body: Buffer | number): Buffer {
  const bytes = typeof body === 'number' ? Buffer.alloc(body) : body;
  const payloadHeader = DTXMessage.buildPayloadHeader({
    flags: 0,
    auxiliaryLength: 0,
    totalLength: BigInt(bytes.length),
  });
  return Buffer.concat([payloadHeader, bytes]);
}

/** A complete single-fragment message carrying `body` (or that many zero bytes). */
export function buildDtxMessage(
  body: Buffer | number,
  options: Omit<DtxFrameOptions, 'fragmentId' | 'fragmentCount'> = {},
): Buffer {
  const payload = buildDtxPayload(body);
  return Buffer.concat([buildDtxFrameHeader(payload.length, options), payload]);
}

/**
 * Splits a message the way DTX does: a header-only first fragment carrying the
 * full payload length, then the payload spread over the remaining fragments.
 */
export function buildFragmentedDtxMessage(
  body: Buffer,
  fragmentCount: number,
  options: Omit<DtxFrameOptions, 'fragmentId' | 'fragmentCount'> = {},
): Buffer {
  const payload = buildDtxPayload(body);
  const pieceLength = Math.ceil(payload.length / (fragmentCount - 1));
  const frames = [buildDtxFrameHeader(payload.length, {...options, fragmentId: 0, fragmentCount})];
  for (let fragmentId = 1; fragmentId < fragmentCount; fragmentId++) {
    const piece = payload.subarray((fragmentId - 1) * pieceLength, fragmentId * pieceLength);
    frames.push(buildDtxFrameHeader(piece.length, {...options, fragmentId, fragmentCount}), piece);
  }
  return Buffer.concat(frames);
}

/** A socket stub that accepts every write; `onWrite` sees each written chunk. */
export function createSocketStub(onWrite?: (chunk: Buffer, socket: Duplex) => void): Duplex {
  const socket: Duplex = new Duplex({
    read: () => {},
    write: (chunk: Buffer, _encoding, callback) => {
      onWrite?.(chunk, socket);
      callback();
    },
  });
  return socket;
}

/**
 * Runs the real connect() over a socket stub, skipping the RSD lookup.
 * `skipHandshake` also skips the DTX handshake.
 */
export async function connectOverStub(
  t: TestContext,
  service: DtxService,
  {socket = createSocketStub(), skipHandshake = false}: {socket?: Duplex; skipHandshake?: boolean} = {},
): Promise<Duplex> {
  const connection = new ServiceConnection(socket as any);
  t.mock.method(service, 'startLockdownWithoutCheckin', async () => connection);
  if (skipHandshake) {
    t.mock.method(service as any, 'performHandshake', async () => {});
  }
  await service.connect();
  return socket;
}

/** Tracks whether a promise has settled, without awaiting it. */
export function isSettled(promise: Promise<unknown>): () => boolean {
  let settled = false;
  const mark = () => {
    settled = true;
  };
  promise.then(mark, mark);
  return () => settled;
}

export function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

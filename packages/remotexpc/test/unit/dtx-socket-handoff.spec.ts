import assert from 'node:assert/strict';
import type {Duplex} from 'node:stream';
import {describe, it} from 'node:test';

import {DVTSecureSocketProxyService} from '../../src/services/ios/dvt/index.js';
import {DvtTestmanagedProxyService} from '../../src/services/ios/testmanagerd/index.js';
import {type DtxService, buildDtxMessage, connectOverStub} from './dvt/dtx-fixtures.js';

const BROADCAST_CHANNEL = 0;
const MESSAGE_COUNT = 16;
const PAYLOAD_LENGTH = 256 * 1024;
const CHUNK_LENGTH = 64 * 1024;
const RECEIVE_TIMEOUT_MS = 3000;

/** Delivers data the way TCP would: one chunk per event loop turn. */
async function feed(socket: Duplex, data: Buffer): Promise<void> {
  for (let offset = 0; offset < data.length; offset += CHUNK_LENGTH) {
    socket.push(data.subarray(offset, offset + CHUNK_LENGTH));
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Receives messages back to back and returns how many arrived before the timeout. */
async function receiveMessages(service: DtxService, count: number): Promise<number> {
  let received = 0;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, RECEIVE_TIMEOUT_MS);
  });
  const receiving = (async () => {
    while (received < count) {
      await service.recvMessage(BROADCAST_CHANNEL);
      received++;
    }
  })();
  await Promise.race([receiving, timedOut]);
  clearTimeout(timer);
  return received;
}

describe('DTX services socket handoff on connect', function () {
  const traffic = Buffer.concat(Array.from({length: MESSAGE_COUNT}, () => buildDtxMessage(PAYLOAD_LENGTH)));

  it('DvtTestmanagedProxyService should keep receiving after a few MB of DTX traffic', async function (t) {
    const service = new DvtTestmanagedProxyService('test-udid');
    const socket = await connectOverStub(t, service, {skipHandshake: true});

    const receiving = receiveMessages(service, MESSAGE_COUNT);
    await feed(socket, traffic);

    assert.strictEqual(await receiving, MESSAGE_COUNT, 'testmanagerd stopped receiving DTX messages');
  });

  it('DvtTestmanagedProxyService should keep data that arrives while nothing is reading', async function (t) {
    const service = new DvtTestmanagedProxyService('test-udid');
    const socket = await connectOverStub(t, service, {skipHandshake: true});

    await feed(socket, buildDtxMessage(PAYLOAD_LENGTH));

    assert.strictEqual(await receiveMessages(service, 1), 1, 'testmanagerd lost data sent between reads');
  });

  it('DVTSecureSocketProxyService should be the only reader of the socket', async function (t) {
    const service = new DVTSecureSocketProxyService('test-udid');
    const socket = await connectOverStub(t, service, {skipHandshake: true});

    const receiving = receiveMessages(service, MESSAGE_COUNT);
    await feed(socket, traffic);

    assert.strictEqual(await receiving, MESSAGE_COUNT);
    assert.strictEqual(socket.listenerCount('data'), 1, 'the plist layer is still reading the DTX stream');
  });
});

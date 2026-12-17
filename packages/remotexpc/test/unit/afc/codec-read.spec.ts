import assert from 'node:assert/strict';
import {Socket} from 'node:net';
import {afterEach, beforeEach, describe, it} from 'node:test';
import {setImmediate} from 'node:timers/promises';

import {
  cleanupServiceSocket,
  encodeHeader,
  readAfcResponse,
  readExact,
  writeUInt64LE,
} from '../../../src/services/ios/afc/codec.js';
import {AFC_HEADER_SIZE, MAXIMUM_READ_SIZE} from '../../../src/services/ios/afc/constants.js';
import {AfcError, AfcOpcode} from '../../../src/services/ios/afc/enums.js';

describe('AFC buffered reads', function () {
  let socket: Socket;

  beforeEach(function () {
    // Deliver exact chunk boundaries without relying on TCP to preserve write boundaries.
    socket = new Socket();
  });

  afterEach(function () {
    socket.destroy();
  });

  it('returns views of a contiguous chunk for both waiting and buffered reads', async function () {
    const chunk = Buffer.alloc(16 * 1024);
    const pending = readExact(socket, AFC_HEADER_SIZE);
    socket.emit('data', chunk);

    const header = await pending;
    assert.ok(header.buffer === chunk.buffer);
    assert.equal(header.byteOffset, chunk.byteOffset);
    assert.equal(header.length, AFC_HEADER_SIZE);
    assert.equal((await readExact(socket, 0)).length, 0);
    const rest = await readExact(socket, chunk.length - header.length);
    assert.ok(rest.buffer === chunk.buffer);
    assert.equal(rest.byteOffset, chunk.byteOffset + header.length);
  });

  it('assembles a full-size read from 16 KiB fragments and leaves the next bytes in place', async function () {
    const fragmentSize = 16 * 1024;
    const fragments = Array.from({length: MAXIMUM_READ_SIZE / fragmentSize}, (_, i) => Buffer.alloc(fragmentSize, i));
    const last = Buffer.concat([fragments[fragments.length - 1], Buffer.from('next')]);
    const pending = readExact(socket, MAXIMUM_READ_SIZE);
    for (const fragment of fragments.slice(0, -1)) {
      socket.emit('data', fragment);
    }
    socket.emit('data', last);

    assert.deepEqual(await pending, Buffer.concat(fragments));
    const next = await readExact(socket, 4);
    assert.equal(next.toString(), 'next');
    assert.ok(next.buffer === last.buffer);
  });

  it('decodes consecutive responses split across the header, payload and next header', async function () {
    const payload = Buffer.from('abcdef');
    const first = encodeHeader(AfcOpcode.DATA, 7n, payload.length);
    const second = encodeHeader(AfcOpcode.STATUS, 8n, 8);
    const pending = readAfcResponse(socket);
    socket.emit('data', first.subarray(0, 9));
    socket.emit('data', Buffer.concat([first.subarray(9), payload.subarray(0, 2)]));
    socket.emit('data', Buffer.concat([payload.subarray(2), second.subarray(0, 3)]));
    socket.emit('data', Buffer.concat([second.subarray(3), writeUInt64LE(AfcError.OBJECT_NOT_FOUND)]));

    const data = await pending;
    assert.equal(data.rawHeader.packetNum, 7n);
    assert.deepEqual(data.data, payload);
    const status = await readAfcResponse(socket);
    assert.equal(status.rawHeader.packetNum, 8n);
    assert.equal(status.status, AfcError.OBJECT_NOT_FOUND);
  });

  it('completes a pending payload read when the remaining bytes arrive on a later turn', async function () {
    const payload = Buffer.from('abcdef');
    const header = encodeHeader(AfcOpcode.DATA, 7n, payload.length);
    const pending = readAfcResponse(socket);
    socket.emit('data', Buffer.concat([header, payload.subarray(0, 2)]));

    // Let readAfcResponse finish awaiting the header and queue the payload read.
    await setImmediate();
    socket.emit('data', payload.subarray(2));
    assert.deepEqual((await pending).data, payload);
  });

  it('keeps a smaller read behind an earlier, partially filled read', async function () {
    const first = readExact(socket, 5);
    socket.emit('data', Buffer.from('ab'));
    const second = readExact(socket, 2);
    socket.emit('data', Buffer.from('cdefgh'));

    assert.equal((await first).toString(), 'abcde');
    assert.equal((await second).toString(), 'fg');
    assert.equal((await readExact(socket, 1)).toString(), 'h');
  });

  it('rejects pending reads and discards partial data when the reader is detached', async function () {
    const first = readExact(socket, 8);
    const second = readExact(socket, 4);
    socket.emit('data', Buffer.from('old'));
    cleanupServiceSocket(socket, new Error('detached'));
    await assert.rejects(first, /detached/);
    await assert.rejects(second, /detached/);

    const next = readExact(socket, 3);
    socket.emit('data', Buffer.from('new'));
    assert.equal((await next).toString(), 'new');
  });
});

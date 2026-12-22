import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {writeUInt64LE} from '../../../src/services/ios/afc/codec.js';
import {AfcError, AfcOpcode} from '../../../src/services/ios/afc/enums.js';
import {AfcService} from '../../../src/services/ios/afc/index.js';
import {waitForClose} from '../../helpers/stream-events.js';

interface AfcReply {
  status: AfcError;
  data: Buffer;
}

const REMOTE_DST = '/Downloads/pushed.bin';
const CONTENT = Buffer.from('afc push payload');
const NO_DATA = Buffer.alloc(0);
const OPENED: AfcReply = {status: AfcError.SUCCESS, data: writeUInt64LE(1n)};
const REFUSED: AfcReply = {status: AfcError.PERM_DENIED, data: NO_DATA};

/**
 * Creates an AfcService that records every request it would send to the device instead of
 * sending it. `fileOpenReply` produces the device's answer to FILE_OPEN, so a test can delay
 * or refuse the remote open. Every other request succeeds, and the bytes of WRITE requests
 * are collected in `written`.
 */
function createService(fileOpenReply: () => Promise<AfcReply>): {
  service: AfcService;
  sent: string[];
  written: Buffer[];
} {
  const service = AfcService.fromSocket({} as net.Socket, true);
  const sent: string[] = [];
  const written: Buffer[] = [];
  Object.assign(service, {
    _sendAndWait: async (op: AfcOpcode, _headerPayload?: Buffer, content?: Buffer): Promise<AfcReply> => {
      sent.push(AfcOpcode[op]);
      if (op === AfcOpcode.FILE_OPEN) {
        return await fileOpenReply();
      }
      if (op === AfcOpcode.WRITE && content) {
        written.push(content);
      }
      return {status: AfcError.SUCCESS, data: NO_DATA};
    },
  });
  return {service, sent, written};
}

describe('AfcService uploads', function () {
  let tmpDir: string;
  let localSrc: string;
  let missingSrc: string;

  beforeEach(async function () {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'afc-push-'));
    localSrc = path.join(tmpDir, 'source.bin');
    missingSrc = path.join(tmpDir, 'missing.bin');
    await fsp.writeFile(localSrc, CONTENT);
  });

  afterEach(async function () {
    await fsp.rm(tmpDir, {recursive: true, force: true});
  });

  describe('push', function () {
    it('should reject with ENOENT and send nothing to the device when the local source is missing', async function () {
      const {service, sent} = createService(async () => OPENED);
      await assert.rejects(service.push(missingSrc, REMOTE_DST), {code: 'ENOENT'});
      assert.deepStrictEqual(sent, []);
    });

    it('should reject a local directory without opening the destination', async function () {
      const {service, sent} = createService(async () => OPENED);
      await assert.rejects(service.push(tmpDir, REMOTE_DST), {code: 'EISDIR'});
      assert.deepStrictEqual(sent, []);
    });

    it('should write the local file contents to the destination', async function () {
      const {service, sent, written} = createService(async () => OPENED);
      await service.push(localSrc, REMOTE_DST);
      assert.deepStrictEqual(Buffer.concat(written), CONTENT);
      assert.deepStrictEqual(sent, ['FILE_OPEN', 'WRITE', 'FILE_CLOSE']);
    });
  });

  describe('writeFromStream', function () {
    it('should reject with the source error and stop listening to it when the source fails while the remote file is opening', async function () {
      const source = fs.createReadStream(missingSrc);
      const {service, sent} = createService(async () => {
        await waitForClose(source);
        return OPENED;
      });
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), {code: 'ENOENT'});
      assert.deepStrictEqual(sent, ['FILE_OPEN', 'REMOVE_PATH', 'FILE_CLOSE']);
      assert.strictEqual(source.listenerCount('error'), 0);
    });

    it('should destroy a source that does not destroy itself when it fails while the remote file is opening', async function () {
      const source = new Readable({autoDestroy: false, read() {}});
      const {service} = createService(async () => {
        source.emit('error', new Error('source failed'));
        return OPENED;
      });
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), {message: 'source failed'});
      assert.strictEqual(source.destroyed, true);
    });

    it('should leave the source unread for a retry when the device refuses the destination', async function () {
      const source = fs.createReadStream(localSrc);
      let refuse = true;
      const {service, written} = createService(async () => (refuse ? REFUSED : OPENED));
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          await assert.rejects(service.writeFromStream(REMOTE_DST, source), /FILE_OPEN failed with PERM_DENIED/);
          assert.strictEqual(source.destroyed, false);
          assert.strictEqual(source.bytesRead, 0);
          assert.strictEqual(source.listenerCount('error'), 1);
        }
        refuse = false;
        await service.writeFromStream(REMOTE_DST, source);
        assert.deepStrictEqual(Buffer.concat(written), CONTENT);
      } finally {
        source.destroy();
      }
    });

    it('should reject a destroyed source without opening the destination', async function () {
      const {service, sent} = createService(async () => OPENED);
      const source = new Readable({read() {}});
      const closed = waitForClose(source);
      source.destroy();
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), /source stream has already been destroyed/);
      await closed;
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), /source stream has already been destroyed/);
      assert.strictEqual(source.listenerCount('error'), 0);
      assert.deepStrictEqual(sent, []);
    });

    it('should reject with the original error of a source that has already failed', async function () {
      const {service, sent} = createService(async () => OPENED);
      const source = new Readable({read() {}});
      const closed = waitForClose(source);
      const failure = new Error('queued source error');
      source.destroy(failure);
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), failure);
      await closed;
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), failure);
      assert.strictEqual(source.listenerCount('error'), 0);
      assert.deepStrictEqual(sent, []);
    });

    it('should reject with ENOENT when the source has already failed to open', async function () {
      const {service, sent} = createService(async () => OPENED);
      const source = fs.createReadStream(missingSrc);
      await assert.rejects(once(source, 'open'), {code: 'ENOENT'});
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), {code: 'ENOENT'});
      assert.deepStrictEqual(sent, []);
    });

    it('should not leave a source failure unhandled when the device has already refused the destination', async function () {
      const source = fs.createReadStream(missingSrc);
      const closed = waitForClose(source);
      const {service} = createService(async () => REFUSED);
      await assert.rejects(service.writeFromStream(REMOTE_DST, source), /FILE_OPEN failed with PERM_DENIED/);
      await closed;
    });
  });
});

import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {PassThrough, Readable, Writable} from 'node:stream';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {CoreDeviceError, CoreDeviceFileService, type FileServiceSessionOptions} from '../../../src/index.js';
import {Http2Constants, XpcConstants} from '../../../src/lib/remote-xpc/constants.js';
import type {RemoteXpcMessageInfo} from '../../../src/lib/remote-xpc/remote-xpc-framed-transport.js';
import {decodeMessage} from '../../../src/lib/remote-xpc/xpc-protocol.js';
import type {XPCDictionary, XPCValue} from '../../../src/lib/types.js';
import {DATA_CHANNEL_MESSAGE_TYPE} from '../../../src/services/ios/file-service/constants.js';
import {decodeDataChannelHeader, encodeDataChannelHeader} from '../../../src/services/ios/file-service/data-channel.js';
import {waitForClose} from '../../helpers/stream-events.js';

interface SentMessage {
  streamId: number;
  flags: number;
  id: number;
  body: XPCDictionary;
  payload: Buffer;
}

const REPLY_FLAGS =
  XpcConstants.XPC_FLAGS_ALWAYS_SET | XpcConstants.XPC_FLAGS_DATA_PRESENT | XpcConstants.XPC_FLAGS_REPLY;
const PEER_REQUEST_FLAGS =
  XpcConstants.XPC_FLAGS_ALWAYS_SET | XpcConstants.XPC_FLAGS_DATA_PRESENT | XpcConstants.XPC_FLAGS_WANTING_REPLY;

/**
 * Fake control connection that behaves like `dtfileserviced`: it replies on the
 * reply channel, and delivers listings as its own requests (even ids) that must
 * be answered before it replies to the listing command.
 */
class FakeFileServiceTransport extends EventEmitter {
  isConnected = true;
  closeCalls = 0;
  readonly sent: SentMessage[] = [];
  listing: XPCValue[][] = [];
  fileReply: XPCDictionary = {NewFileID: 1, Response: 1, FilePermissions: 0o100644, FileLastModificationTime: 10};
  proposeReply: XPCDictionary = {NewFileID: 7, Response: 1};
  /** Sends a reply to an unrelated message id before replying to `CreateSession`. */
  sendStaleReply = false;
  /** Session id this connection hands out. */
  sessionId = 'SESSION-1';
  /** Rejects a request carrying a session id this connection did not create. */
  isSessionIdChecked = false;
  /** Never answers listing commands. */
  isListingSilent = false;
  /** Listings for the next listing commands, one per command; `listing` once they run out. */
  listingQueue: XPCValue[][][] = [];
  /** `FileSystemOperation`s (`'<OperationType> <Path>'`) that fail once, with the error reply to send. */
  failingOperations = new Map<string, XPCDictionary>();
  private peerMessageId = 2;
  private pendingListing: {id: number; acksLeft: number} | undefined;

  sendDataFrame(payload: Buffer, streamId = Http2Constants.ROOT_CHANNEL): void {
    const {message} = decodeMessage(payload);
    const sent = {streamId, flags: message.flags, id: Number(message.id), body: message.body as XPCDictionary, payload};
    this.sent.push(sent);
    queueMicrotask(() => this.respond(sent));
  }

  async close(): Promise<void> {
    this.closeCalls++;
    this.isConnected = false;
  }

  requests(): SentMessage[] {
    return this.sent.filter(({streamId}) => streamId === Http2Constants.ROOT_CHANNEL);
  }

  private emitMessage(body: XPCDictionary, info: RemoteXpcMessageInfo): void {
    this.emit('message', body, info);
  }

  private reply(id: number, body: XPCDictionary): void {
    this.emitMessage(body, {streamId: Http2Constants.REPLY_CHANNEL, flags: REPLY_FLAGS, id: BigInt(id)});
  }

  /** Sends the listing the way the device does, as its own requests that must be answered. */
  private emitListing(body: XPCDictionary): void {
    for (const fileList of this.listing) {
      const peerId = this.peerMessageId;
      this.peerMessageId += 2;
      this.emitMessage(
        {MessageUUID: body.MessageUUID, FileList: fileList},
        {streamId: Http2Constants.ROOT_CHANNEL, flags: PEER_REQUEST_FLAGS, id: BigInt(peerId)},
      );
    }
  }

  private replyWithStaleSession(id: number): void {
    this.reply(id, {
      Response: 3,
      EncodedError: {
        ErrorDomain: 'com.apple.dt.remoteservices.error',
        ErrorCode: 11004,
        NSLocalizedDescription: 'The provided session ID is not valid',
      },
    });
  }

  private respond({streamId, id, body}: SentMessage): void {
    if (streamId === Http2Constants.REPLY_CHANNEL) {
      const pending = this.pendingListing;
      if (pending && --pending.acksLeft === 0) {
        this.pendingListing = undefined;
        this.reply(pending.id, {Response: 1});
      }
      return;
    }
    if (this.isSessionIdChecked && body.SessionID !== undefined && body.SessionID !== this.sessionId) {
      this.replyWithStaleSession(id);
      return;
    }
    switch (body.Cmd) {
      case 'CreateSession':
        if (this.sendStaleReply) {
          this.reply(id + 100, {NewSessionID: 'STALE', Response: 1});
        }
        this.reply(id, {NewSessionID: this.sessionId, Response: 1});
        return;
      case 'ListDirectoryFileNodes':
      case 'RetrieveDirectoryList':
        if (this.isListingSilent) {
          return;
        }
        if (this.listingQueue.length > 0) {
          this.listing = this.listingQueue.shift()!;
        }
        if (this.listing.length === 0) {
          this.reply(id, {Response: 1});
          return;
        }
        this.pendingListing = {id, acksLeft: this.listing.length};
        this.emitListing(body);
        return;
      case 'RetrieveFile':
        this.reply(id, this.fileReply);
        return;
      case 'ProposeFile':
        this.reply(id, this.proposeReply);
        return;
      case 'ProposeEmptyFile':
        this.reply(id, {Response: 1});
        return;
      case 'FileSystemOperation': {
        const key = `${body.OperationType} ${body.Path ?? body.NewPath}`;
        const failure = this.failingOperations.get(key);
        this.failingOperations.delete(key);
        this.reply(id, failure ?? {Response: 1});
        return;
      }
      case 'EndSession':
        this.reply(id, {Response: 1});
        return;
      default:
        this.reply(id, {Error: 'The command provided by the client is not valid.', Response: 3});
    }
  }
}

class TestFileService extends CoreDeviceFileService {
  dataPort = 0;
  createTransportCalls = 0;
  beforeDataChannel: () => Promise<void> = async () => {};
  /** Transports handed out after the first one, e.g. for reconnects. */
  readonly nextFakes: FakeFileServiceTransport[] = [];

  constructor(
    public fake: FakeFileServiceTransport,
    options: FileServiceSessionOptions = {domain: 'appDataContainer', identifier: 'com.example.app'},
  ) {
    super('test-udid', options);
  }

  protected override async createTransport(): Promise<any> {
    // Yield once so concurrent callers overlap while a connection is being opened.
    await new Promise((resolve) => setImmediate(resolve));
    if (this.createTransportCalls++ > 0 && this.nextFakes.length > 0) {
      this.fake = this.nextFakes.shift()!;
    }
    return this.fake;
  }

  protected override async resolveServiceAddress(): Promise<[string, number]> {
    await this.beforeDataChannel();
    return ['127.0.0.1', this.dataPort];
  }
}

function fileNode(relative: string, size: number): XPCDictionary {
  return {
    url: {base: {relative: 'file:///container/'}, relative},
    metadata: {lastModTime: 1, permissions: 0o644, size, ownerUid: 501, ownerGid: 501},
    resources: relative.endsWith('/') ? 13 : 12,
  };
}

describe('CoreDeviceFileService', function () {
  it('rejects an unknown domain', function () {
    for (const domain of ['bogus', 'toString']) {
      assert.throws(
        () => new TestFileService(new FakeFileServiceTransport(), {domain: domain as any}),
        /Unsupported file service domain/,
      );
    }
  });

  it('requires an identifier for app container domains', function () {
    for (const domain of ['appDataContainer', 'appGroupDataContainer'] as const) {
      assert.throws(
        () => new TestFileService(new FakeFileServiceTransport(), {domain}),
        new RegExp(`'${domain}' file service domain requires an identifier`),
      );
    }
    assert.doesNotThrow(() => new TestFileService(new FakeFileServiceTransport(), {domain: 'systemCrashLogs'}));
  });

  it('ignores a reply to another message', async function () {
    const fake = new FakeFileServiceTransport();
    fake.sendStaleReply = true;
    const service = new TestFileService(fake);

    await service.listFilePaths();

    assert.strictEqual(fake.requests()[1].body.SessionID, 'SESSION-1');
  });

  it('reconnects with a new session after a timed-out request', async function () {
    const stuck = new FakeFileServiceTransport();
    stuck.isListingSilent = true;
    const service = new TestFileService(stuck);
    const fresh = new FakeFileServiceTransport();
    fresh.listing = [['a.txt']];
    service.nextFakes.push(fresh);

    await assert.rejects(service.listFilePaths('.', {timeoutMs: 50}), /timed out after 50ms/);
    assert.strictEqual(stuck.closeCalls, 1);

    assert.deepStrictEqual(await service.listFilePaths(), ['a.txt']);
    assert.deepStrictEqual(
      fresh.requests().map(({body}) => body.Cmd),
      ['CreateSession', 'RetrieveDirectoryList'],
    );
  });

  it('sends a request on the session of the connection it goes out on', async function () {
    const stuck = new FakeFileServiceTransport();
    stuck.isListingSilent = true;
    const service = new TestFileService(stuck);
    const fresh = new FakeFileServiceTransport();
    fresh.sessionId = 'SESSION-2';
    fresh.isSessionIdChecked = true;
    service.nextFakes.push(fresh);

    // The listing times out and drops the connection while the mkdir waits its
    // turn in the invocation queue. The mkdir resolves its session only once it
    // has that turn, so it never carries the dropped connection's id.
    const listing = assert.rejects(service.listFilePaths('.', {timeoutMs: 50}), /timed out after 50ms/);
    const mkdir = service.mkdir('tmp/new');

    await listing;
    await mkdir;

    assert.deepStrictEqual(
      fresh.requests().map(({body}) => [String(body.Cmd), body.SessionID]),
      [
        ['CreateSession', undefined],
        ['FileSystemOperation', 'SESSION-2'],
      ],
    );
  });

  it('reuses one session for the requests queued behind a dropped connection', async function () {
    const stuck = new FakeFileServiceTransport();
    stuck.isListingSilent = true;
    const service = new TestFileService(stuck);
    const fresh = new FakeFileServiceTransport();
    fresh.sessionId = 'SESSION-2';
    fresh.isSessionIdChecked = true;
    fresh.listing = [['a.txt']];
    service.nextFakes.push(fresh);

    // Two requests queue up behind the listing that drops the connection. The
    // first to get its turn starts the session on the new connection, and the
    // second has to reuse it rather than start a third.
    const listing = assert.rejects(service.listFilePaths('.', {timeoutMs: 50}), /timed out after 50ms/);
    const first = service.mkdir('tmp/one');
    const second = service.mkdir('tmp/two');

    await listing;
    await first;
    await second;

    assert.strictEqual(fresh.requests().filter(({body}) => body.Cmd === 'CreateSession').length, 1);
    assert.strictEqual(
      fresh.requests().filter(({body}) => body.Cmd === 'FileSystemOperation' && body.SessionID === 'SESSION-2').length,
      2,
    );
  });

  it('opens a single connection for concurrent first calls', async function () {
    const fake = new FakeFileServiceTransport();
    fake.listing = [['a.txt']];
    const service = new TestFileService(fake);

    await Promise.all([service.listFilePaths(), service.listFilePaths(), service.listDirectory()]);

    assert.strictEqual(service.createTransportCalls, 1);
    assert.strictEqual(fake.requests().filter(({body}) => body.Cmd === 'CreateSession').length, 1);
  });

  it('creates one session and answers every listing message', async function () {
    const fake = new FakeFileServiceTransport();
    // Relative to the listed directory, which is not itself among the entries
    fake.listing = [[fileNode('Attachments/', 64)], [fileNode('Attachments/A.mov', 1234)]];
    const service = new TestFileService(fake);

    const entries = await service.listDirectory('tmp', {recursive: true});
    const again = await service.listDirectory('tmp', {recursive: true});

    assert.deepStrictEqual(
      entries.map(({path: p, isDirectory, metadata}) => [p, isDirectory, metadata?.size]),
      [
        ['Attachments', true, 64],
        ['Attachments/A.mov', false, 1234],
      ],
    );
    assert.deepStrictEqual(again, entries);

    const requests = fake.requests();
    assert.deepStrictEqual(
      requests.map(({body}) => body.Cmd),
      ['CreateSession', 'ListDirectoryFileNodes', 'ListDirectoryFileNodes'],
    );
    // devicectl-compatible odd request ids
    assert.deepStrictEqual(
      requests.map(({id}) => id),
      [1, 3, 5],
    );
    assert.deepStrictEqual(requests[0].body, {
      Cmd: 'CreateSession',
      // Sent as an XPC uint64, which decodes to a number.
      Domain: 1,
      Identifier: 'com.example.app',
      Session: '',
      User: 'mobile',
    });
    const list = requests[1].body;
    assert.strictEqual(list.Path, 'tmp');
    assert.strictEqual(list.SessionID, 'SESSION-1');
    assert.match(String(list.MessageUUID), /^[0-9A-F-]{36}$/);

    const acks = fake.sent.filter(({streamId}) => streamId === Http2Constants.REPLY_CHANNEL);
    assert.deepStrictEqual(
      acks.map(({id, flags, body}) => [id, flags, body.MessageUUID]),
      [
        [2, REPLY_FLAGS, requests[1].body.MessageUUID],
        [4, REPLY_FLAGS, requests[1].body.MessageUUID],
        [6, REPLY_FLAGS, requests[2].body.MessageUUID],
        [8, REPLY_FLAGS, requests[2].body.MessageUUID],
      ],
    );
  });

  it('listDirectory returns only direct children unless recursive, or the listed file itself', async function () {
    const fake = new FakeFileServiceTransport();
    fake.listing = [[fileNode('a.txt', 1), fileNode('b/', 64), fileNode('b/c.txt', 2)]];
    const service = new TestFileService(fake);

    assert.deepStrictEqual(
      (await service.listDirectory()).map((e) => e.path),
      ['a.txt', 'b'],
    );
    assert.deepStrictEqual(
      (await service.listDirectory('.', {recursive: true})).map((e) => e.path),
      ['a.txt', 'b', 'b/c.txt'],
    );
    fake.listing = [['b/c.txt']];
    assert.deepStrictEqual(await service.listDirectory('b/c.txt'), [{path: 'b/c.txt', isDirectory: false}]);
  });

  it('listFilePaths returns only direct children unless recursive, or the listed file itself', async function () {
    const fake = new FakeFileServiceTransport();
    fake.listing = [['a.txt', 'b/c.txt']];
    const service = new TestFileService(fake);

    assert.deepStrictEqual(await service.listFilePaths(), ['a.txt']);
    const [, request] = fake.requests();
    assert.strictEqual(request.body.Cmd, 'RetrieveDirectoryList');
    assert.strictEqual(request.body.Path, '.');
    assert.deepStrictEqual(await service.listFilePaths('.', {recursive: true}), ['a.txt', 'b/c.txt']);
    fake.listing = [['b/c.txt']];
    for (const remotePath of ['b/c.txt', './b/c.txt', '/b/c.txt', 'b/c.txt/', 'b//c.txt']) {
      assert.deepStrictEqual(await service.listFilePaths(remotePath), ['b/c.txt'], remotePath);
    }
  });

  it('ends the session on close', async function () {
    const fake = new FakeFileServiceTransport();
    const service = new TestFileService(fake);
    await service.listFilePaths();

    await service.close();

    assert.strictEqual(fake.requests().at(-1)?.body.Cmd, 'EndSession');
    assert.strictEqual(fake.requests().at(-1)?.body.SessionID, 'SESSION-1');
    assert.strictEqual(fake.closeCalls, 1);
  });

  describe('rm and mkdir', function () {
    function fileSystemOperations(fake: FakeFileServiceTransport): string[] {
      return fake
        .requests()
        .filter(({body}) => body.Cmd === 'FileSystemOperation')
        .map(({body}) => `${body.OperationType} ${body.Path}`);
    }

    it('removes a file', async function () {
      const fake = new FakeFileServiceTransport();
      fake.listing = [['tmp/a.mov']];
      const service = new TestFileService(fake);

      await service.rm('/tmp/a.mov');

      assert.deepStrictEqual(fileSystemOperations(fake), ['RemoveFile tmp/a.mov']);
    });

    it('removes an empty directory', async function () {
      const fake = new FakeFileServiceTransport();
      const service = new TestFileService(fake);

      await service.rm('tmp/empty/');

      assert.deepStrictEqual(fileSystemOperations(fake), ['RemoveDirectory tmp/empty']);
    });

    it('refuses to remove a non-empty directory unless recursive', async function () {
      const fake = new FakeFileServiceTransport();
      fake.listing = [[fileNode('a.txt', 1)]];
      const service = new TestFileService(fake);

      await assert.rejects(service.rm('tmp/dir'), /Cannot remove 'tmp\/dir': the directory is not empty/);
      assert.deepStrictEqual(fileSystemOperations(fake), []);
    });

    it('removes a directory tree files first, then directories deepest first', async function () {
      const fake = new FakeFileServiceTransport();
      fake.listing = [[fileNode('a/', 0), fileNode('a/b/', 0), fileNode('a/b/c.txt', 1), fileNode('d.txt', 1)]];
      const service = new TestFileService(fake);

      await service.rm('tmp/dir', {recursive: true});

      assert.deepStrictEqual(fileSystemOperations(fake), [
        'RemoveFile tmp/dir/a/b/c.txt',
        'RemoveFile tmp/dir/d.txt',
        'RemoveDirectory tmp/dir/a/b',
        'RemoveDirectory tmp/dir/a',
        'RemoveDirectory tmp/dir',
      ]);
    });

    it('keeps listing again while each pass removes something', async function () {
      const fake = new FakeFileServiceTransport();
      const notEmpty = {
        Response: 3,
        Error: 'Failed to remove directory',
        EncodedError: {ErrorCode: 11001, NSUnderlyingError: {ErrorCode: 66, ErrorDomain: 'NSPOSIXErrorDomain'}},
      };
      // Each level hides the next one until its link is gone
      fake.listingQueue = [
        [[fileNode('l1', 1), fileNode('a/', 0)]],
        [[fileNode('a/', 0), fileNode('a/l2', 1), fileNode('a/b/', 0)]],
        [[fileNode('a/', 0), fileNode('a/b/', 0), fileNode('a/b/l3', 1), fileNode('a/b/c/', 0)]],
        [[fileNode('a/', 0), fileNode('a/b/', 0), fileNode('a/b/c/', 0), fileNode('a/b/c/f.txt', 1)]],
      ];
      // Each hidden level is not empty the first time a pass tries to remove it
      for (const directory of ['a', 'a/b', 'a/b/c']) {
        fake.failingOperations.set(`RemoveDirectory tmp/dir/${directory}`, notEmpty);
      }
      const service = new TestFileService(fake);

      await service.rm('tmp/dir', {recursive: true});

      assert.deepStrictEqual(fileSystemOperations(fake), [
        'RemoveFile tmp/dir/l1',
        'RemoveDirectory tmp/dir/a',
        'RemoveFile tmp/dir/a/l2',
        'RemoveDirectory tmp/dir/a/b',
        'RemoveFile tmp/dir/a/b/l3',
        'RemoveDirectory tmp/dir/a/b/c',
        'RemoveFile tmp/dir/a/b/c/f.txt',
        'RemoveDirectory tmp/dir/a/b/c',
        'RemoveDirectory tmp/dir/a/b',
        'RemoveDirectory tmp/dir/a',
        'RemoveDirectory tmp/dir',
      ]);
    });

    it('gives up when a pass removes nothing', async function () {
      const fake = new FakeFileServiceTransport();
      fake.failingOperations.set('RemoveDirectory tmp/dir', {
        Response: 3,
        Error: 'Failed to remove directory',
        EncodedError: {ErrorCode: 11001, NSUnderlyingError: {ErrorCode: 66, ErrorDomain: 'NSPOSIXErrorDomain'}},
      });
      const service = new TestFileService(fake);

      await assert.rejects(service.rm('tmp/dir', {recursive: true}), /Failed to remove directory/);
      assert.deepStrictEqual(fileSystemOperations(fake), ['RemoveDirectory tmp/dir']);
    });

    it('does not list the tree again for other failures after removing something', async function () {
      const fake = new FakeFileServiceTransport();
      fake.listing = [[fileNode('a.txt', 1), fileNode('b.txt', 1)]];
      fake.failingOperations.set('RemoveFile tmp/dir/b.txt', {Response: 3, Error: 'Operation not permitted'});
      const service = new TestFileService(fake);

      await assert.rejects(service.rm('tmp/dir', {recursive: true}), /Operation not permitted/);
      assert.deepStrictEqual(fileSystemOperations(fake), ['RemoveFile tmp/dir/a.txt', 'RemoveFile tmp/dir/b.txt']);
    });

    it('refuses to remove the session root', async function () {
      const service = new TestFileService(new FakeFileServiceTransport());

      for (const remotePath of ['', '.', '/', './']) {
        await assert.rejects(service.rm(remotePath, {recursive: true}), /root of a file service session/);
      }
      assert.strictEqual(service.fake.sent.length, 0);
    });

    it('renames with the old and new paths', async function () {
      const fake = new FakeFileServiceTransport();
      const service = new TestFileService(fake);

      await service.rename('tmp/a.mov', 'Documents/b.mov');

      const [operation] = fake.requests().filter(({body}) => body.Cmd === 'FileSystemOperation');
      assert.strictEqual(operation.body.OperationType, 'Rename');
      assert.strictEqual(operation.body.OldPath, 'tmp/a.mov');
      assert.strictEqual(operation.body.NewPath, 'Documents/b.mov');
      assert.strictEqual(operation.body.Path, undefined);
    });

    it('sends rename paths without a leading `/` or `./`', async function () {
      const fake = new FakeFileServiceTransport();
      const service = new TestFileService(fake);

      await service.rename('./tmp/a.mov', '/tmp/b.mov');

      const [, operation] = fake.requests();
      assert.strictEqual(operation.body.OperationType, 'Rename');
      assert.strictEqual(operation.body.OldPath, 'tmp/a.mov');
      assert.strictEqual(operation.body.NewPath, 'tmp/b.mov');
    });

    it('refuses to rename the session root', async function () {
      const fake = new FakeFileServiceTransport();
      const service = new TestFileService(fake, {domain: 'temporary'});

      for (const [oldPath, newPath] of [
        ['', 'a'],
        ['.', 'a'],
        ['/', 'a'],
        ['./', 'a'],
        ['a', '.'],
        ['a', './'],
      ]) {
        await assert.rejects(
          service.rename(oldPath, newPath),
          /root of a file service session cannot be renamed/,
          `${oldPath} -> ${newPath}`,
        );
      }
      assert.strictEqual(fake.sent.length, 0);
    });

    it('refuses to rename outside the writable app container directories', async function () {
      const service = new TestFileService(new FakeFileServiceTransport());

      for (const [oldPath, newPath] of [
        ['tmp/a', 'SystemData/a'],
        ['SystemData/a', 'tmp/a'],
        ['.com.apple.mobile_container_manager.metadata.plist', 'tmp/x'],
        ['tmp', 'tmp2'],
        ['tmp/a', '/Library'],
      ]) {
        await assert.rejects(service.rename(oldPath, newPath), /Access restricted/, `${oldPath} -> ${newPath}`);
      }
      assert.strictEqual(service.fake.sent.length, 0);
    });

    it('leaves rename checks to the device for other domains', async function () {
      const fake = new FakeFileServiceTransport();
      const service = new TestFileService(fake, {domain: 'temporary'});

      await service.rename('a', 'b');

      assert.strictEqual(fake.requests().filter(({body}) => body.Cmd === 'FileSystemOperation').length, 1);
    });

    it('creates a directory', async function () {
      const fake = new FakeFileServiceTransport();
      const service = new TestFileService(fake);

      await service.mkdir('tmp/new');

      assert.deepStrictEqual(fileSystemOperations(fake), ['CreateDirectory tmp/new']);
      const [request] = fake.requests().filter(({body}) => body.Cmd === 'FileSystemOperation');
      // The device ignores a Mode encoded as int64: it must go out as uint64
      const uint64Mode = Buffer.alloc(20);
      uint64Mode.write('Mode', 0, 'ascii');
      uint64Mode.writeUInt32LE(0x4000, 8);
      uint64Mode.writeBigUInt64LE(BigInt(0o755), 12);
      assert.ok(request.payload.includes(uint64Mode));
    });
  });

  describe('pull', function () {
    let server: net.Server;
    let tmpDir: string;
    const payload = Buffer.from('movie bytes '.repeat(1000));

    beforeEach(async function () {
      tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'file-service-'));
      server = net.createServer((socket) => {
        socket.once('data', (request: Buffer) => {
          const {fileId} = decodeDataChannelHeader(request);
          socket.write(
            encodeDataChannelHeader({
              type: DATA_CHANNEL_MESSAGE_TYPE.FILE_DATA,
              fileId,
              size: BigInt(payload.length),
            }),
          );
          // Send the body in two writes so the client sees it split.
          socket.write(payload.subarray(0, 100));
          socket.write(payload.subarray(100));
          socket.write(encodeDataChannelHeader({type: DATA_CHANNEL_MESSAGE_TYPE.TRANSFER_COMPLETE, fileId, size: 0n}));
        });
        socket.on('error', () => undefined);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    });

    afterEach(async function () {
      server.close();
      await fs.promises.rm(tmpDir, {recursive: true, force: true});
    });

    function newService(): TestFileService {
      const service = new TestFileService(new FakeFileServiceTransport());
      service.dataPort = (server.address() as net.AddressInfo).port;
      return service;
    }

    it('downloads a file to a local path, creating missing parent directories', async function () {
      const service = newService();
      const destination = path.join(tmpDir, 'a', 'b', 'out.mov');

      const metadata = await service.pull('tmp/Attachments/A', destination);

      assert.deepStrictEqual(await fs.promises.readFile(destination), payload);
      assert.deepStrictEqual(metadata, {
        size: payload.length,
        permissions: 0o644,
        ownerUid: 0,
        ownerGid: 0,
        modifiedAt: new Date(10_000),
      });
      const retrieve = service.fake.requests()[1].body;
      assert.strictEqual(retrieve.Cmd, 'RetrieveFile');
      assert.strictEqual(retrieve.Path, 'tmp/Attachments/A');
    });

    it('downloads a file to a stream', async function () {
      const service = newService();
      const stream = new PassThrough();
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));

      await service.pull('a', stream);

      assert.deepStrictEqual(Buffer.concat(chunks), payload);
      assert.strictEqual(stream.writableEnded, true);
    });

    it('surfaces device errors as CoreDeviceError and destroys the destination stream', async function () {
      const fake = new FakeFileServiceTransport();
      fake.fileReply = {
        EncodedError: {ErrorCode: 260, NSLocalizedDescription: 'no such file', ErrorDomain: 'NSCocoaErrorDomain'},
        Response: 3,
      };
      const service = new TestFileService(fake);
      service.dataPort = (server.address() as net.AddressInfo).port;

      const stream = new PassThrough();

      await assert.rejects(
        service.pull('missing', stream),
        (error: unknown) =>
          error instanceof CoreDeviceError && /no such file \[NSCocoaErrorDomain 260\]/.test(error.message),
      );
      assert.strictEqual(stream.destroyed, true);
    });

    it('sends a pull on the session of the connection it goes out on', async function () {
      let connections = 0;
      server.removeAllListeners('connection');
      server.on('connection', (socket) => {
        connections++;
        socket.once('data', (request: Buffer) => {
          const {fileId} = decodeDataChannelHeader(request);
          socket.write(encodeDataChannelHeader({type: DATA_CHANNEL_MESSAGE_TYPE.FILE_DATA, fileId, size: 2n}));
          socket.write(Buffer.from('ok'));
          socket.write(encodeDataChannelHeader({type: DATA_CHANNEL_MESSAGE_TYPE.TRANSFER_COMPLETE, fileId, size: 2n}));
        });
      });
      const stuck = new FakeFileServiceTransport();
      stuck.isListingSilent = true;
      const service = new TestFileService(stuck);
      service.dataPort = (server.address() as net.AddressInfo).port;
      const fresh = new FakeFileServiceTransport();
      fresh.sessionId = 'SESSION-2';
      fresh.isSessionIdChecked = true;
      service.nextFakes.push(fresh);

      // The listing times out and drops the connection while the pull waits its
      // turn in the invocation queue, and the pull resolves its session only
      // once it has that turn.
      const destination = path.join(tmpDir, 'resent.mov');
      const [, pull] = await Promise.allSettled([
        service.listFilePaths('.', {timeoutMs: 50}),
        service.pull('a', destination),
      ]);

      assert.strictEqual(pull.status, 'fulfilled', `pull failed: ${(pull as PromiseRejectedResult).reason}`);
      assert.deepStrictEqual(await fs.promises.readFile(destination), Buffer.from('ok'));
      // No request carries SESSION-1, so the fake never has to reject one
      assert.deepStrictEqual(
        fresh.requests().map(({body}) => `${body.Cmd}:${body.SessionID ?? '-'}`),
        ['CreateSession:-', 'RetrieveFile:SESSION-2'],
      );
      assert.strictEqual(connections, 1);
    });

    it('removes a partial local file when the transfer fails', async function () {
      server.removeAllListeners('connection');
      server.on('connection', (socket) => {
        socket.once('data', () => socket.end(Buffer.from('not a header at all, but long enough to parse!')));
      });
      const service = newService();
      const destination = path.join(tmpDir, 'broken.mov');

      await assert.rejects(service.pull('a', destination), /invalid magic/);
      assert.strictEqual(fs.existsSync(destination), false);
      // The device resets the control connection after an aborted transfer
      assert.strictEqual(service.fake.closeCalls, 1);
    });

    it('leaves the directories it created for a failed pull in place', async function () {
      server.removeAllListeners('connection');
      server.on('connection', (socket) => {
        socket.once('data', () => socket.end(Buffer.from('not a header at all, but long enough to parse!')));
      });
      const service = newService();
      const created = path.join(tmpDir, 'made', 'up');

      await assert.rejects(service.pull('a', path.join(created, 'broken.mov')), /invalid magic/);

      // Removing them would race a concurrent pull into the same new directory
      assert.strictEqual(fs.existsSync(created), true);
      assert.deepStrictEqual(await fs.promises.readdir(created), []);
    });

    it('does not disturb a concurrent pull into the same new directory', async function () {
      server.removeAllListeners('connection');
      server.on('connection', (socket) => {
        socket.once('data', () => socket.end(Buffer.from('not a header at all, but long enough to parse!')));
      });
      // The second pull is started while the first is failing, which is when a
      // cleanup of the created directories pulls the ground out from under it.
      const unrelated: string[] = [];
      for (let delay = 0; delay < 40; delay++) {
        const fresh = path.join(tmpDir, `concurrent-${delay}`, 'new');
        const first = newService();
        const second = newService();
        const pullA = first.pull('a', path.join(fresh, 'a.mov')).catch((err: Error) => err.message);
        for (let tick = 0; tick < delay; tick++) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        const pullB = second.pull('b', path.join(fresh, 'b.mov')).catch((err: Error) => err.message);
        const [, resultB] = await Promise.all([pullA, pullB]);
        if (!/invalid magic/.test(String(resultB))) {
          unrelated.push(`delay ${delay}: ${resultB}`);
        }
      }
      assert.deepStrictEqual(unrelated, []);
    });

    it('fails before asking the device when the destination cannot be written', async function () {
      const service = newService();

      await assert.rejects(service.pull('a', tmpDir), {code: 'EISDIR'});
      assert.strictEqual(service.fake.sent.length, 0);
    });

    it('rejects a destination stream that cannot be written', async function () {
      const service = newService();
      const ended = new PassThrough();
      ended.end();

      await assert.rejects(service.pull('a', ended), /already been ended or destroyed/);
      await assert.rejects(service.pull('a', undefined as any), /must be a local file path or a writable stream/);
      assert.strictEqual(service.fake.sent.length, 0);
    });

    it('rejects a directory without waiting for the data channel', async function () {
      const service = newService();
      service.fake.fileReply = {NewFileID: 1, Response: 1, FilePermissions: 0o40755};
      const destination = path.join(tmpDir, 'dir');

      await assert.rejects(service.pull('Library', destination, {timeoutMs: 5000}), /'Library' is a directory/);
      assert.strictEqual(fs.existsSync(destination), false);
    });

    it('does not count time spent waiting for a slow destination as idle', async function () {
      const service = newService();
      const chunks: Buffer[] = [];
      const slow = new Writable({
        highWaterMark: 1,
        write(chunk: Buffer, _encoding, callback) {
          chunks.push(chunk);
          setTimeout(callback, 150);
        },
      });

      await service.pull('a', slow, {idleTimeoutMs: 100});

      assert.deepStrictEqual(Buffer.concat(chunks), payload);
    });

    it('does not use the control timeout as the transfer idle timeout', async function () {
      const service = newService();
      const slowDevice = (socket: net.Socket): void => {
        socket.once('data', (request: Buffer) => {
          const {fileId} = decodeDataChannelHeader(request);
          const header = {type: DATA_CHANNEL_MESSAGE_TYPE.FILE_DATA, fileId, size: BigInt(payload.length)};
          socket.write(encodeDataChannelHeader(header));
          setTimeout(() => {
            socket.write(payload);
            socket.write(
              encodeDataChannelHeader({type: DATA_CHANNEL_MESSAGE_TYPE.TRANSFER_COMPLETE, fileId, size: 0n}),
            );
          }, 150);
        });
      };
      server.removeAllListeners('connection');
      server.on('connection', slowDevice);
      const stream = new PassThrough();
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));

      await service.pull('a', stream, {timeoutMs: 50});

      assert.deepStrictEqual(Buffer.concat(chunks), payload);
    });

    it('finishes the transfer and keeps the connection when the destination fails', async function () {
      const service = newService();
      const failing = new Writable({
        write(_chunk, _encoding, callback) {
          callback(new Error('disk full'));
        },
      });

      await assert.rejects(service.pull('a', failing), /disk full/);
      assert.strictEqual(service.fake.closeCalls, 0);
      assert.strictEqual(failing.destroyed, true);
    });

    it('cuts a running transfer short on close()', async function () {
      server.removeAllListeners('connection');
      // The device announces the file but never sends it.
      server.on('connection', (socket) => {
        socket.once('data', (request: Buffer) => {
          const {fileId} = decodeDataChannelHeader(request);
          socket.write(encodeDataChannelHeader({type: DATA_CHANNEL_MESSAGE_TYPE.FILE_DATA, fileId, size: 10n}));
        });
        socket.on('error', () => undefined);
      });
      const service = newService();
      const outcome = assert.rejects(service.pull('a', path.join(tmpDir, 'out.mov')), /closed during the transfer/);
      await new Promise((resolve) => setTimeout(resolve, 50));

      await service.close();

      await outcome;
      // Neither the destination nor its temporary file is left behind
      assert.deepStrictEqual(await fs.promises.readdir(tmpDir), []);
    });

    it('keeps an existing local file when the pull fails', async function () {
      const service = newService();
      service.fake.fileReply = {Error: 'no such file', Response: 3};
      const destination = path.join(tmpDir, 'existing.mov');
      await fs.promises.writeFile(destination, 'keep me');

      await assert.rejects(service.pull('missing', destination), CoreDeviceError);

      assert.strictEqual(await fs.promises.readFile(destination, 'utf8'), 'keep me');
      assert.deepStrictEqual(await fs.promises.readdir(tmpDir), ['existing.mov']);
    });

    it('replaces an existing local file once the download is complete', async function () {
      const service = newService();
      const destination = path.join(tmpDir, 'existing.mov');
      await fs.promises.writeFile(destination, 'old content that is longer than nothing');

      await service.pull('a', destination);

      assert.deepStrictEqual(await fs.promises.readFile(destination), payload);
      assert.deepStrictEqual(await fs.promises.readdir(tmpDir), ['existing.mov']);
    });

    it('cuts a pull waiting for its destination short on close()', async function () {
      const service = newService();
      // Nobody reads it, so it never drains
      const stuck = new PassThrough({highWaterMark: 1});
      const outcome = assert.rejects(service.pull('a', stuck), /closed during the transfer/);
      await new Promise((resolve) => setTimeout(resolve, 100));

      await service.close();

      await outcome;
      assert.strictEqual(stuck.destroyed, true);
    });
  });

  describe('push', function () {
    let server: net.Server;
    let tmpDir: string;
    /** What the fake device does once it has the header and the announced bytes. */
    let deviceBehavior: 'confirm' | 'no-confirmation' | 'stop-reading';
    let received: {header?: ReturnType<typeof decodeDataChannelHeader>; data: Buffer};

    beforeEach(async function () {
      tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'file-service-push-'));
      deviceBehavior = 'confirm';
      received = {data: Buffer.alloc(0)};
      server = net.createServer((socket) => {
        if (deviceBehavior === 'stop-reading') {
          socket.pause();
          return;
        }
        let buffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
          buffer = Buffer.concat([buffer, chunk]);
          if (!received.header && buffer.length >= 40) {
            received.header = decodeDataChannelHeader(buffer.subarray(0, 40));
            buffer = buffer.subarray(40);
          }
          if (received.header && buffer.length >= Number(received.header.size)) {
            received.data = buffer;
            if (deviceBehavior === 'confirm') {
              socket.write(
                encodeDataChannelHeader({
                  type: DATA_CHANNEL_MESSAGE_TYPE.TRANSFER_COMPLETE,
                  fileId: received.header.fileId,
                  size: 0n,
                }),
              );
            }
          }
        });
        socket.on('error', () => undefined);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    });

    afterEach(async function () {
      server.close();
      await fs.promises.rm(tmpDir, {recursive: true, force: true});
    });

    function newService(): TestFileService {
      const service = new TestFileService(new FakeFileServiceTransport());
      service.dataPort = (server.address() as net.AddressInfo).port;
      return service;
    }

    function proposals(service: TestFileService): XPCDictionary[] {
      return service.fake
        .requests()
        .map(({body}) => body)
        .filter((body) => String(body.Cmd).startsWith('Propose'));
    }

    function removals(service: TestFileService): string[] {
      return service.fake
        .requests()
        .filter(({body}) => body.OperationType === 'RemoveFile')
        .map(({body}) => String(body.Path));
    }

    function renames(service: TestFileService): string[][] {
      return service.fake
        .requests()
        .filter(({body}) => body.OperationType === 'Rename')
        .map(({body}) => [String(body.OldPath), String(body.NewPath)]);
    }

    /** The hidden temporary path a push to `remotePath` uploads to. */
    function temporaryPathOf(service: TestFileService): string {
      return String(proposals(service)[0].Path);
    }

    function assertTemporaryPathFor(temporaryPath: string, remotePath: string): void {
      const dir = path.posix.dirname(remotePath);
      const name = path.posix.basename(remotePath);
      assert.match(temporaryPath, new RegExp(`^${dir}/\\.${name.replaceAll('.', '\\.')}\\.[0-9a-f-]{36}\\.partial$`));
    }

    it('uploads a local file with its size and metadata', async function () {
      const service = newService();
      const source = path.join(tmpDir, 'in.txt');
      await fs.promises.writeFile(source, 'local bytes');
      await fs.promises.chmod(source, 0o640);
      await fs.promises.utimes(source, new Date(5000), new Date(5000));

      await service.push(source, 'tmp/in.txt');

      const [proposal] = proposals(service);
      assert.strictEqual(proposal.Cmd, 'ProposeFile');
      assertTemporaryPathFor(String(proposal.Path), 'tmp/in.txt');
      assert.deepStrictEqual(renames(service), [[proposal.Path, 'tmp/in.txt']]);
      // Sent as a uint64 (the device rejects an int64); the decoder turns small uint64s into numbers
      assert.strictEqual(Number(proposal.FileSize), 11);
      assert.strictEqual(proposal.FilePermissions, 0o640);
      assert.strictEqual(proposal.FileLastModificationTime, 5);
      assert.strictEqual(received.header?.type, DATA_CHANNEL_MESSAGE_TYPE.FILE_UPLOAD);
      assert.strictEqual(received.header?.fileId, 7n);
      assert.strictEqual(received.header?.size, 11n);
      assert.strictEqual(received.data.toString(), 'local bytes');
    });

    it('uploads a buffer and a sized stream', async function () {
      const service = newService();
      await service.push(Buffer.from('buffer bytes'), 'tmp/a.txt', {permissions: 0o600});
      assert.strictEqual(received.data.toString(), 'buffer bytes');
      assert.strictEqual(proposals(service)[0].FilePermissions, 0o600);

      received = {data: Buffer.alloc(0)};
      await service.push(Readable.from([Buffer.from('str'), Buffer.from('eam')]), 'tmp/b.txt', {size: 6});
      assert.strictEqual(received.data.toString(), 'stream');
    });

    it('creates an empty file without the data channel', async function () {
      const service = newService();

      await service.push(Buffer.alloc(0), 'tmp/empty.txt');

      assert.deepStrictEqual(
        proposals(service).map(({Cmd}) => Cmd),
        ['ProposeEmptyFile'],
      );
      assert.strictEqual(received.header, undefined);
      assertTemporaryPathFor(temporaryPathOf(service), 'tmp/empty.txt');
      assert.deepStrictEqual(renames(service), [[temporaryPathOf(service), 'tmp/empty.txt']]);
    });

    it('fails instead of dropping the data of a stream announced as empty', async function () {
      const service = newService();

      await assert.rejects(
        service.push(Readable.from([Buffer.from('abc')]), 'tmp/x.txt', {size: 0}),
        /The source has more than the announced 0 bytes/,
      );

      // The file is never announced, so there is nothing to clean up either
      assert.deepStrictEqual(proposals(service), []);
      assert.deepStrictEqual(removals(service), []);
    });

    it('gives up on a stream announced as empty that never ends', async function () {
      const service = newService();
      const neverEnds = new PassThrough();

      await assert.rejects(
        service.push(neverEnds, 'tmp/x.txt', {size: 0, idleTimeoutMs: 50}),
        /The source of an empty file did not end within 50ms/,
      );
      assert.deepStrictEqual(proposals(service), []);
    });

    it('accepts a readable stream that is not a Readable instance', async function () {
      const service = newService();
      const inner = Readable.from([Buffer.from('duck')]);
      const duckTyped = {
        read: inner.read.bind(inner),
        pipe: inner.pipe.bind(inner),
        on: inner.on.bind(inner),
        once: inner.once.bind(inner),
        off: inner.off.bind(inner),
        destroy: inner.destroy.bind(inner),
        [Symbol.asyncIterator]: inner[Symbol.asyncIterator].bind(inner),
      };

      await service.push(duckTyped as unknown as Readable, 'tmp/duck.txt', {size: 4});

      assert.deepStrictEqual(
        proposals(service).map(({Cmd}) => Cmd),
        ['ProposeFile'],
      );
    });

    it('creates an empty file from a stream that really is empty', async function () {
      const service = newService();

      await service.push(Readable.from([]), 'tmp/empty.txt', {size: 0});

      assert.deepStrictEqual(
        proposals(service).map(({Cmd}) => Cmd),
        ['ProposeEmptyFile'],
      );
      assert.deepStrictEqual(renames(service), [[temporaryPathOf(service), 'tmp/empty.txt']]);
    });

    it('rejects with the original error of a source stream that has already failed', async function () {
      const service = newService();
      const source = fs.createReadStream(path.join(tmpDir, 'missing.bin'));
      await assert.rejects(once(source, 'open'), {code: 'ENOENT'});
      await assert.rejects(service.push(source, 'tmp/x.txt', {size: 1}), {code: 'ENOENT'});
      assert.deepStrictEqual(proposals(service), []);
    });

    it('refuses a source stream that has already been destroyed', async function () {
      const service = newService();
      const dead = Readable.from([Buffer.from('x')]);
      dead.destroy();

      await assert.rejects(service.push(dead, 'tmp/x.txt', {size: 1}), /source stream has already been destroyed/);
      assert.deepStrictEqual(proposals(service), []);
    });

    it('refuses a writable stream as the source', async function () {
      const service = newService();
      const destination = new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      });

      await assert.rejects(
        service.push(destination as unknown as Readable, 'tmp/x.txt', {size: 1}),
        /must be a local file path, a Buffer or a readable stream/,
      );
      assert.deepStrictEqual(proposals(service), []);
    });

    it('handles a late source error even when validation rejects the push', async function () {
      const service = newService();
      for (const [target, options, message] of [
        ['tmp/x.txt', {}, /size of the data to push/],
        ['tmp/x.txt', {size: -1}, /size of the data to push/],
        ['tmp/x.txt', {size: 1, permissions: 0}, /permissions of a pushed file/],
        ['tmp/x.txt', {size: 1, modifiedAt: new Date(0)}, /modification time of a pushed file/],
        ['tmp/', {size: 1}, /must be a file path/],
        ['x.txt', {size: 1}, /Access restricted/],
      ] as const) {
        const source = fs.createReadStream(path.join(tmpDir, 'missing.bin'));
        const closed = waitForClose(source);
        await assert.rejects(service.push(source, target, options), {name: 'TypeError', message});
        await closed;
        assert.strictEqual(source.listenerCount('error'), 0);
      }
      assert.strictEqual(service.fake.sent.length, 0);
    });

    it('lets the caller correct invalid options and retry with the same stream', async function () {
      const service = newService();
      const payload = Buffer.from('retry');
      const source = Readable.from([payload]);
      await assert.rejects(service.push(source, 'tmp/x.txt'), /size of the data to push/);
      await assert.rejects(service.push(source, 'tmp/x.txt', {size: -1}), /size of the data to push/);
      assert.strictEqual(source.listenerCount('error'), 1);
      await service.push(source, 'tmp/x.txt', {size: payload.length});
      assert.deepStrictEqual(received.data, payload);
    });

    it('rejects with the source error when a source stream fails while the data channel is opening', async function () {
      const service = newService();
      const source = fs.createReadStream(path.join(tmpDir, 'missing.bin'));
      service.beforeDataChannel = async () => await waitForClose(source);

      await assert.rejects(service.push(source, 'tmp/x.txt', {size: 1}), {code: 'ENOENT'});
      assert.deepStrictEqual(removals(service), [temporaryPathOf(service)]);
      assert.deepStrictEqual(renames(service), []);
    });

    it('keeps a source failure handled when the device has already refused the file', async function () {
      const service = newService();
      service.fake.proposeReply = {Response: 1};
      let failOpening!: (error: Error) => void;
      const source = new Readable({
        construct(callback) {
          failOpening = callback;
        },
        read() {},
      });
      const closed = waitForClose(source);

      await assert.rejects(service.push(source, 'tmp/x.txt', {size: 1}), /refused to create 'tmp\/x.txt'/);
      failOpening(new Error('source failed'));
      await closed;
    });

    it('keeps the abort of the source handled when close() cuts a push short while the data channel is opening', async function () {
      const service = newService();
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      service.beforeDataChannel = async () => {
        reached.resolve();
        await release.promise;
      };
      const outcome = assert.rejects(service.push(Buffer.from('abc'), 'tmp/c.txt'), /closed during the transfer/);
      await reached.promise;

      const closing = service.close();
      release.resolve();

      await outcome;
      await closing;
      assert.deepStrictEqual(proposals(service), []);
    });

    it('handles cancellation after the device accepts a file but before the source is read', async function () {
      const service = newService();
      const source = Readable.from([Buffer.from('abc')]);
      const closed = waitForClose(source);
      let closing: Promise<void> | undefined;
      service.fake.on('message', (reply: XPCDictionary) => {
        if (reply.NewFileID !== undefined) {
          closing = service.close();
        }
      });

      await assert.rejects(service.push(source, 'tmp/c.txt', {size: 3}), /closed during the transfer/);
      await closing;
      await closed;
      assert.deepStrictEqual(removals(service), [temporaryPathOf(service)]);
      assert.deepStrictEqual(renames(service), []);
    });

    it('sends a push on the session of the connection it goes out on', async function () {
      const stuck = new FakeFileServiceTransport();
      stuck.isListingSilent = true;
      const service = new TestFileService(stuck);
      service.dataPort = (server.address() as net.AddressInfo).port;
      const fresh = new FakeFileServiceTransport();
      fresh.sessionId = 'SESSION-2';
      fresh.isSessionIdChecked = true;
      service.nextFakes.push(fresh);

      const [, push] = await Promise.allSettled([
        service.listFilePaths('.', {timeoutMs: 50}),
        service.push(Buffer.from('bytes'), 'tmp/resent.txt'),
      ]);

      assert.strictEqual(push.status, 'fulfilled', `push failed: ${(push as PromiseRejectedResult).reason}`);
      assert.deepStrictEqual(
        fresh
          .requests()
          .map(({body}) => `${body.Cmd}:${body.SessionID ?? '-'}`)
          .filter((entry) => entry.startsWith('Propose') || entry.startsWith('CreateSession')),
        ['CreateSession:-', 'ProposeFile:SESSION-2'],
      );
    });

    it('fails when the device will not create the file', async function () {
      const service = newService();
      service.fake.proposeReply = {Response: 1};

      await assert.rejects(service.push(Buffer.from('x'), 'tmp/x.txt'), /refused to create 'tmp\/x.txt'/);
      // Nothing was created, so nothing is removed
      assert.deepStrictEqual(removals(service), []);
      assert.deepStrictEqual(renames(service), []);
    });

    it('removes the temporary file when the rename over the destination fails', async function () {
      const service = newService();
      service.fake.failingOperations.set('Rename tmp/dir', {Response: 3, Error: 'Failed to rename'});

      await assert.rejects(service.push(Buffer.from('x'), 'tmp/dir'), /Failed to rename/);
      assert.deepStrictEqual(removals(service), [temporaryPathOf(service)]);
    });

    it('accepts a destination with a leading slash, which the rename would not', async function () {
      const service = newService();

      await service.push(Buffer.from('x'), '/tmp/a.txt');
      await service.push(Buffer.from('x'), './tmp/b.txt');

      assert.deepStrictEqual(
        renames(service).map(([, newPath]) => newPath),
        ['tmp/a.txt', 'tmp/b.txt'],
      );
    });

    it('leaves `..` in the destination for the device to reject', async function () {
      const service = newService();

      await service.push(Buffer.from('x'), 'tmp/a/../b.txt');

      assert.strictEqual(path.posix.dirname(temporaryPathOf(service)), 'tmp/a/..');
    });

    it('keeps the temporary name within the file name length limit', async function () {
      const service = newService();
      // 255 bytes in UTF-8, with multi-byte and surrogate-pair characters
      for (const name of ['n'.repeat(255), '文'.repeat(85), `${'😀'.repeat(63)}abc`]) {
        await service.push(Buffer.from('x'), `tmp/${name}`);

        const temporaryName = path.posix.basename(String(proposals(service).at(-1)!.Path));
        assert.ok(Buffer.byteLength(temporaryName) <= 255, `${Buffer.byteLength(temporaryName)} bytes`);
        // No character is cut in half
        assert.strictEqual(Buffer.from(temporaryName).toString(), temporaryName);
        assert.ok(name.startsWith(temporaryName.slice(1, temporaryName.indexOf('.', 1))));
      }
    });

    it('rejects an unreadable local file before contacting the device', async function () {
      const service = newService();
      const source = path.join(tmpDir, 'unreadable.txt');
      await fs.promises.writeFile(source, 'secret');
      await fs.promises.chmod(source, 0);
      try {
        await assert.rejects(service.push(source, 'tmp/x.txt'), {code: 'EACCES'});
      } finally {
        await fs.promises.chmod(source, 0o600);
      }
      assert.strictEqual(service.fake.sent.length, 0);
    });

    it('cuts a push waiting for its source short on close()', async function () {
      const service = newService();
      const stalled = new Readable({read() {}});
      stalled.push(Buffer.from('12345'));
      const outcome = assert.rejects(
        service.push(stalled, 'tmp/stalled.txt', {size: 10}),
        /closed during the transfer/,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));

      await service.close();

      await outcome;
      assert.deepStrictEqual(removals(service), [temporaryPathOf(service)]);
      assert.deepStrictEqual(renames(service), []);
    });

    it('removes the incomplete file when the stream has fewer or more bytes than announced', async function () {
      for (const [chunk, size, message] of [
        ['12345', 10, /ended after 5 of the announced 10 bytes/],
        ['1234567890', 4, /more than the announced 4 bytes/],
      ] as const) {
        const service = newService();

        await assert.rejects(service.push(Readable.from([Buffer.from(chunk)]), 'tmp/x.txt', {size}), message);
        assert.deepStrictEqual(removals(service), [temporaryPathOf(service)]);
      }
    });

    it('fails when the device does not confirm the upload', async function () {
      deviceBehavior = 'no-confirmation';
      const service = newService();

      await assert.rejects(service.push(Buffer.from('abc'), 'tmp/c.txt', {idleTimeoutMs: 200}), /did not confirm/);
      assert.deepStrictEqual(removals(service), [temporaryPathOf(service)]);
    });

    it('fails when the device stops taking data', async function () {
      deviceBehavior = 'stop-reading';
      const service = newService();

      await assert.rejects(
        service.push(Buffer.alloc(64 * 1024 * 1024, 1), 'tmp/big.bin', {idleTimeoutMs: 300}),
        /took no upload data for 300ms/,
      );
    });

    it('rejects invalid sources and paths before contacting the device', async function () {
      const service = newService();

      await assert.rejects(service.push(Readable.from([Buffer.from('x')]), 'tmp/x.txt'), /size of the data to push/);
      await assert.rejects(service.push(tmpDir, 'tmp/x.txt'), /is not a regular file/);
      await assert.rejects(service.push(undefined as any, 'tmp/x.txt'), /must be a local file path/);
      await assert.rejects(service.push(Buffer.from('x'), 'tmp/dir/'), /must be a file path/);
      for (const remotePath of ['SystemData/x.txt', 'x.txt', '../x.txt']) {
        await assert.rejects(service.push(Buffer.from('x'), remotePath), /Access restricted/, remotePath);
      }
      assert.strictEqual(service.fake.sent.length, 0);
    });

    it('rejects file metadata the device would not store before contacting the device', async function () {
      const service = newService();

      for (const permissions of [0, -1, 1.5, 0o1000, 0o4755, NaN]) {
        await assert.rejects(
          service.push(Buffer.from('x'), 'tmp/x.txt', {permissions}),
          {name: 'TypeError', message: /permissions of a pushed file/},
          String(permissions),
        );
      }
      for (const modifiedAt of [new Date(NaN), new Date(0), new Date(-1000), 5000 as any]) {
        await assert.rejects(
          service.push(Buffer.from('x'), 'tmp/x.txt', {modifiedAt}),
          {name: 'TypeError', message: /modification time of a pushed file/},
          String(modifiedAt),
        );
      }
      assert.strictEqual(service.fake.sent.length, 0);
    });
  });
});

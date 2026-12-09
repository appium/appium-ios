import type net from 'node:net';

import {getLogger} from '../../../lib/logger.js';
import {createBinaryPlist, parseBinaryPlist} from '../../../lib/plist/index.js';
import type {PlistDictionary, PlistValue} from '../../../lib/types.js';
import {type ServiceConnection} from '../../../service-connection.js';
import {BaseService, stripSSL} from '../base-service.js';
import {ChannelFragmenter, type MessageFilter, isReplyTo} from '../dvt/channel-fragmenter.js';
import type {SendMessageOptions} from '../dvt/channel.js';
import {Channel} from '../dvt/channel.js';
import {type DTXMessageHeader, DTXMessage, DTX_CONSTANTS, MessageAux} from '../dvt/dtx-message.js';
import {decodeNSKeyedArchiver} from '../dvt/nskeyedarchiver-decoder.js';
import {
  extractCapabilityStrings,
  extractNSDictionary,
  extractNSKeyedArchiverObjects,
  hasNSErrorIndicators,
  isNSDictionaryFormat,
} from '../dvt/utils.js';
import {TestmanagerdEncoder} from './testmanagerd-encoder.js';

const log = getLogger('DvtTestmanagedProxyService');

const MIN_ERROR_DESCRIPTION_LENGTH = 20;

/** Error codes that indicate normal socket closure. */
const EXPECTED_CLOSE_CODES = ['EPIPE', 'ECONNRESET'];

/** Error message substrings that indicate normal socket closure. */
const EXPECTED_CLOSE_MESSAGES = [
  'write after fin',
  'write after end',
  'socket has been ended by the other party',
  'socket closed',
];

/**
 * DvtTestmanagedProxyService provides access to Apple's testmanagerd functionality
 * over the DTX binary protocol. This service enables XCTest session management
 * for running tests without xcodebuild.
 *
 * It uses the same DTX protocol as DVTSecureSocketProxyService but connects
 * to a different RSD service (com.apple.dt.testmanagerd.remote).
 */
export class DvtTestmanagedProxyService extends BaseService {
  static readonly RSD_SERVICE_NAME = 'com.apple.dt.testmanagerd.remote';
  static readonly BROADCAST_CHANNEL = 0;

  private connection: ServiceConnection | null = null;
  private socket: net.Socket | null = null;
  private supportedIdentifiers: PlistDictionary = {};
  private lastChannelCode: number = 0;
  private curMessageId: number = 0;
  private lastReceivedMessageId: number = 0;
  private readonly lastReceivedMessageIdByChannel: Map<number, number> = new Map();
  private readonly lastReceivedExpectsReplyByChannel: Map<number, boolean> = new Map();
  private readonly channelCache: Map<string, Channel> = new Map();
  private readonly channelMessages: Map<number, ChannelFragmenter> = new Map();
  private isHandshakeComplete: boolean = false;
  private readBuffer: Buffer = Buffer.alloc(0);
  private isReadingFrame: boolean = false;
  private readonly frameReadWaiters: Array<() => void> = [];
  private readonly pendingReceivers: Map<number, Array<{filter: MessageFilter | undefined}>> = new Map();

  /** Captures socket death between reads so readExact() can fail immediately. */
  private _socketError: Error | null = null;

  constructor(udid: string) {
    super(udid);
    this.channelMessages.set(DvtTestmanagedProxyService.BROADCAST_CHANNEL, new ChannelFragmenter());
  }

  /**
   * Connect to the testmanagerd service and perform DTX handshake.
   * The socket's error and close handlers ignore it once close() lets it go,
   * so a late event from an old socket cannot fail a later connection.
   */
  async connect(): Promise<void> {
    if (this.connection) {
      return;
    }

    // testmanagerd uses DTX binary protocol, connect without plist-based RSDCheckin
    this.connection = await this.startLockdownWithoutCheckin(DvtTestmanagedProxyService.RSD_SERVICE_NAME);
    const socket = this.connection.detachSocket();
    this.socket = socket;
    stripSSL(socket);

    // Persistent handlers capture socket death between readExact() calls.
    socket.on('error', (err: Error) => {
      if (this.socket === socket && !this._socketError) {
        log.debug(`Socket error (persistent handler): ${err.message}`);
        this._socketError = err;
      }
    });
    socket.on('close', () => {
      if (this.socket === socket && !this._socketError) {
        log.debug('Socket closed (persistent handler)');
        this._socketError = new Error('Socket closed unexpectedly');
      }
    });

    await this.performHandshake();
  }

  /**
   * Get supported service identifiers (capabilities)
   */
  getSupportedIdentifiers(): PlistDictionary {
    return this.supportedIdentifiers;
  }

  /**
   * Create a communication channel for a specific service identifier
   * @param identifier The channel identifier (e.g., 'dtxproxy:XCTestManager_IDEInterface:XCTestManager_DaemonConnectionInterface')
   * @returns The created channel instance
   */
  async makeChannel(identifier: string): Promise<Channel> {
    if (!this.isHandshakeComplete) {
      throw new Error('Handshake not complete. Call connect() first.');
    }

    const cachedChannel = this.channelCache.get(identifier);
    if (cachedChannel) {
      return cachedChannel;
    }

    this.lastChannelCode++;
    const channelCode = this.lastChannelCode;

    const args = new MessageAux();
    args.appendInt(channelCode);
    args.appendObj(identifier);

    const messageId = await this.sendMessage(0, '_requestChannelWithCode:identifier:', {args});

    const [ret] = await this.recvReplyPlist(0, messageId);

    // Check for NSError in response
    this.checkForNSError(ret, 'Failed to create channel');

    const channel = new Channel(channelCode, this);
    this.channelCache.set(identifier, channel);
    this.channelMessages.set(channelCode, new ChannelFragmenter());

    return channel;
  }

  /**
   * Send a DTX message on a channel
   * @param channel The channel code
   * @param selector The ObjectiveC method selector
   * @param options Optional message options
   */
  async sendMessage(
    channel: number,
    selector: string | null = null,
    options: SendMessageOptions = {},
  ): Promise<number> {
    const {args = null, expectsReply = true} = options;
    if (!this.socket) {
      throw new Error('Not connected to testmanagerd service');
    }

    this.curMessageId++;
    const identifier = this.curMessageId;

    const auxBuffer = args ? this.buildAuxiliaryData(args) : Buffer.alloc(0);
    const selectorBuffer = selector ? this.archiveSelector(selector) : Buffer.alloc(0);

    let flags = DTX_CONSTANTS.INSTRUMENTS_MESSAGE_TYPE;
    if (expectsReply) {
      flags |= DTX_CONSTANTS.EXPECTS_REPLY_MASK;
    }

    const payloadHeader = DTXMessage.buildPayloadHeader({
      flags,
      auxiliaryLength: auxBuffer.length,
      totalLength: BigInt(auxBuffer.length + selectorBuffer.length),
    });

    const messageHeader = DTXMessage.buildMessageHeader({
      magic: DTX_CONSTANTS.MESSAGE_HEADER_MAGIC,
      cb: DTX_CONSTANTS.MESSAGE_HEADER_SIZE,
      fragmentId: 0,
      fragmentCount: 1,
      length: DTX_CONSTANTS.PAYLOAD_HEADER_SIZE + auxBuffer.length + selectorBuffer.length,
      identifier,
      conversationIndex: 0,
      channelCode: channel,
      expectsReply: Number(expectsReply),
    });

    const message = Buffer.concat([messageHeader, payloadHeader, auxBuffer, selectorBuffer]);
    const socket = this.socket;
    if (!socket) {
      throw new Error('Not connected to testmanagerd service');
    }

    await new Promise<void>((resolve, reject) => {
      socket.write(message, (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });

    return identifier;
  }

  /** Whether the last received message on this channel expects a reply. */
  lastMessageExpectsReply(channel: number): boolean {
    return this.lastReceivedExpectsReplyByChannel.get(Math.abs(channel)) ?? false;
  }

  /**
   * Send a DTX reply message for the last received message on a channel.
   * Used for responding to callbacks like _XCT_testRunnerReadyWithCapabilities:.
   *
   * @param channel The channel code
   * @param payload Optional archived payload to include in the reply
   */
  async sendReply(channel: number, payload: Buffer | null = null): Promise<void> {
    if (!this.socket) {
      throw new Error('Not connected to testmanagerd service');
    }

    const normalizedChannel = Math.abs(channel);
    const replyIdentifier = this.lastReceivedMessageIdByChannel.get(normalizedChannel) ?? this.lastReceivedMessageId;
    if (!replyIdentifier) {
      throw new Error(
        `No received message ID available for channel ${channel}. Call recvPlist/recvMessage before sendReply.`,
      );
    }

    const payloadBuffer = payload ?? Buffer.alloc(0);

    const payloadHeader = DTXMessage.buildPayloadHeader({
      flags: DTX_CONSTANTS.REPLY_TYPE,
      auxiliaryLength: 0,
      totalLength: BigInt(payloadBuffer.length),
    });

    const messageHeader = DTXMessage.buildMessageHeader({
      magic: DTX_CONSTANTS.MESSAGE_HEADER_MAGIC,
      cb: DTX_CONSTANTS.MESSAGE_HEADER_SIZE,
      fragmentId: 0,
      fragmentCount: 1,
      length: DTX_CONSTANTS.PAYLOAD_HEADER_SIZE + payloadBuffer.length,
      identifier: replyIdentifier,
      conversationIndex: 1,
      channelCode: channel,
      expectsReply: 0,
    });

    const message = Buffer.concat([messageHeader, payloadHeader, payloadBuffer]);
    const socket = this.socket;
    if (!socket) {
      throw new Error('Not connected to testmanagerd service');
    }

    await new Promise<void>((resolve, reject) => {
      socket.write(message, (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * Receive a plist message from a channel
   * @param channel The channel to receive from
   * @param signal Optional AbortSignal for cancellation
   * @returns Tuple of [decoded data, auxiliary values]
   */
  async recvPlist(
    channel: number = DvtTestmanagedProxyService.BROADCAST_CHANNEL,
    signal?: AbortSignal,
  ): Promise<[any, any[]]> {
    return await this.recvPlistFiltered(channel, signal);
  }

  /**
   * Receive the reply to one request, matched on the identifier `sendMessage`
   * returned, so another read on the channel cannot take it.
   *
   * @param channel The channel to receive from
   * @param identifier The value returned by the `sendMessage` being answered
   * @param signal Optional AbortSignal for cancellation
   */
  async recvReplyPlist(channel: number, identifier: number, signal?: AbortSignal): Promise<[any, any[]]> {
    return await this.recvPlistFiltered(channel, signal, isReplyTo(identifier));
  }

  private async recvPlistFiltered(
    channel: number,
    signal?: AbortSignal,
    filter?: MessageFilter,
  ): Promise<[unknown, PlistValue[]]> {
    const [data, aux] = await this.recvMessage(channel, signal, filter);

    let decodedData: unknown = null;
    if (data?.length) {
      try {
        decodedData = parseBinaryPlist(data);
        decodedData = decodeNSKeyedArchiver(decodedData);
      } catch (error) {
        log.debug('Failed to parse plist data:', error);
      }
    }

    return [decodedData, aux];
  }

  /**
   * Receive a plist message with a timeout. Returns null on timeout instead of
   * throwing, and properly cleans up socket listeners to prevent leaks.
   * @param channel The channel to receive from
   * @param timeoutMs Timeout in milliseconds
   * @returns Tuple of [decoded data, auxiliary values], or null on timeout
   */
  async recvPlistWithTimeout(
    channel: number = DvtTestmanagedProxyService.BROADCAST_CHANNEL,
    timeoutMs: number = 2000,
  ): Promise<[any, any[]] | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.recvPlist(channel, controller.signal);
    } catch (err) {
      if (controller.signal.aborted) {
        return null;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Receive a raw message from a channel
   * @param channel The channel to receive from
   * @param signal Optional AbortSignal for cancellation
   * @returns Tuple of [raw data, auxiliary values]
   */
  async recvMessage(
    channel: number = DvtTestmanagedProxyService.BROADCAST_CHANNEL,
    signal?: AbortSignal,
    filter?: MessageFilter,
  ): Promise<[Buffer | null, PlistValue[]]> {
    const packetData = await this.recvPacketFragments(channel, signal, filter);

    const payloadHeader = DTXMessage.parsePayloadHeader(packetData);

    const compression = (payloadHeader.flags & DTX_CONSTANTS.COMPRESSION_MASK) >> DTX_CONSTANTS.COMPRESSION_SHIFT;
    if (compression) {
      log.debug(
        `Skipping compressed DTX message (type=${compression}, flags=0x${payloadHeader.flags.toString(16)}, size=${payloadHeader.totalLength})`,
      );
      return [null, []];
    }

    let offset = DTX_CONSTANTS.PAYLOAD_HEADER_SIZE;

    let aux: PlistValue[] = [];
    if (payloadHeader.auxiliaryLength > 0) {
      const auxBuffer = packetData.subarray(offset, offset + payloadHeader.auxiliaryLength);
      aux = this.parseAuxiliaryData(auxBuffer);
      offset += payloadHeader.auxiliaryLength;
    }

    const objSize = Number(payloadHeader.totalLength) - payloadHeader.auxiliaryLength;
    const data = objSize > 0 ? packetData.subarray(offset, offset + objSize) : null;

    return [data, aux];
  }

  /**
   * Close the testmanagerd service connection.
   * Destroys the socket, so receives still waiting on it fail now instead of whenever
   * the device closes its side, and resets the read state so a later connect() starts clean.
   */
  async close(): Promise<void> {
    if (!this.connection) {
      return;
    }

    const activeCodes = Array.from(this.channelMessages.keys()).filter((code) => code > 0);

    if (activeCodes.length > 0) {
      const args = new MessageAux();
      for (const code of activeCodes) {
        args.appendInt(code);
      }

      if (this.socket?.destroyed || !this.socket?.writable) {
        log.debug('Skipping _channelCanceled_ message because socket is already closed');
      } else {
        try {
          await this.sendMessage(DvtTestmanagedProxyService.BROADCAST_CHANNEL, '_channelCanceled:', {
            args,
            expectsReply: false,
          });
        } catch (error) {
          if (this.isExpectedCloseError(error)) {
            log.debug('Ignoring expected socket-close error while sending _channelCanceled_');
          } else {
            log.debug('Error sending channel canceled message:', error);
          }
        }
      }
    }

    const socketToDestroy = this.socket;
    this.connection.close();
    this.connection = null;
    this.socket = null;
    this._socketError = null;
    this.readBuffer = Buffer.alloc(0);
    this.isHandshakeComplete = false;
    this.channelCache.clear();
    this.channelMessages.clear();
    this.lastReceivedMessageIdByChannel.clear();
    this.lastReceivedExpectsReplyByChannel.clear();
    this.pendingReceivers.clear();
    this.channelMessages.set(DvtTestmanagedProxyService.BROADCAST_CHANNEL, new ChannelFragmenter());
    socketToDestroy?.destroy();
  }

  private async performHandshake(): Promise<void> {
    const args = new MessageAux();
    args.appendObj({
      'com.apple.private.DTXBlockCompression': 0,
      'com.apple.private.DTXConnection': 1,
    });
    await this.sendMessage(0, '_notifyOfPublishedCapabilities:', {
      args,
      expectsReply: false,
    });

    const [retData, aux] = await this.recvMessage();
    const ret = retData ? parseBinaryPlist(retData) : null;

    const selectorName = this.extractSelectorFromResponse(ret);
    if (selectorName !== '_notifyOfPublishedCapabilities:') {
      throw new Error(`Invalid handshake response selector: ${selectorName}`);
    }

    if (!aux || aux.length === 0) {
      throw new Error('Invalid handshake response: missing capabilities');
    }

    this.supportedIdentifiers = this.extractCapabilitiesFromAuxData(aux[0]);
    this.isHandshakeComplete = true;

    log.debug(
      `Testmanagerd handshake complete. Found ${Object.keys(this.supportedIdentifiers).length} supported identifiers`,
    );
  }

  private extractSelectorFromResponse(ret: PlistValue): string {
    if (typeof ret === 'string') {
      return ret;
    }
    const objects = extractNSKeyedArchiverObjects(ret);
    if (objects) {
      // performHandshake rejects a selector that is not the expected string
      return objects[1] as string;
    }

    throw new Error('Invalid handshake response');
  }

  private extractCapabilitiesFromAuxData(capabilitiesData: PlistValue): PlistDictionary {
    const objects = extractNSKeyedArchiverObjects(capabilitiesData);
    if (!objects) {
      return (capabilitiesData || {}) as PlistDictionary;
    }

    const dictObj = objects[1];

    if (isNSDictionaryFormat(dictObj)) {
      return extractNSDictionary(dictObj, objects);
    }

    return extractCapabilityStrings(objects);
  }

  /**
   * Receive the next complete message for `channel`, reading frames off the socket as needed.
   * One receiver reads at a time, a whole frame per turn, so concurrent receivers never split
   * a frame or read the same bytes; the others check their queue again each time a frame read ends.
   * An unfiltered receiver skips messages that a filtered receiver on the same channel waits for.
   * A receive belongs to the connection it started on and fails once close() ends that connection.
   */
  private async recvPacketFragments(channel: number, signal?: AbortSignal, filter?: MessageFilter): Promise<Buffer> {
    const socket = this.socket;
    const receiver = {filter};
    const receivers = this.pendingReceivers.get(channel) ?? [];
    this.pendingReceivers.set(channel, receivers);
    receivers.push(receiver);
    try {
      while (true) {
        this.assertSameConnection(socket);

        const fragmenter = this.channelMessages.get(channel);
        if (!fragmenter) {
          throw new Error(`No fragmenter for channel ${channel}`);
        }

        const message = fragmenter.get(filter ?? ((header) => !this.isClaimed(channel, header)));
        if (message) {
          return message;
        }

        if (this.isReadingFrame) {
          await this.waitForFrameRead(signal);
          continue;
        }
        this.isReadingFrame = true;
        try {
          await this.readFrame(socket, channel, signal);
        } finally {
          this.endFrameRead();
        }
      }
    } finally {
      const index = receivers.indexOf(receiver);
      if (index >= 0) {
        receivers.splice(index, 1);
      }
    }
  }

  /**
   * Read one frame off `socket` and queue it for its channel, on behalf of a receiver on `channel`.
   * A message on another channel that expects a reply is auto-replied only when no receiver
   * waiting on that channel will take it, and then no longer reports that it expects a reply.
   * Fails if close() ends the connection while the frame is being read.
   */
  private async readFrame(socket: net.Socket | null, channel: number, signal?: AbortSignal): Promise<void> {
    const headerData = await this.readExact(socket, DTX_CONSTANTS.MESSAGE_HEADER_SIZE, signal);
    this.assertSameConnection(socket);
    const header = DTXMessage.parseMessageHeader(headerData);

    const receivedChannel = Math.abs(header.channelCode);

    if (!this.channelMessages.has(receivedChannel)) {
      this.channelMessages.set(receivedChannel, new ChannelFragmenter());
    }

    if (!header.conversationIndex && header.identifier > this.curMessageId) {
      this.curMessageId = header.identifier;
    }
    this.lastReceivedMessageId = header.identifier;
    this.lastReceivedMessageIdByChannel.set(receivedChannel, header.identifier);

    // Only fragmentId 0 carries the expectsReply flag reliably.
    if (header.fragmentId === 0) {
      this.lastReceivedExpectsReplyByChannel.set(receivedChannel, header.expectsReply !== 0);
    }

    if (header.fragmentCount > 1 && header.fragmentId === 0) {
      return;
    }

    // No abort signal — payload must be read atomically to keep DTX framing aligned.
    const messageData = await this.readExact(socket, header.length);
    this.assertSameConnection(socket);

    const targetFragmenter = this.channelMessages.get(receivedChannel);
    if (!targetFragmenter) {
      return;
    }
    targetFragmenter.addFragment(header, messageData);

    // Auto-reply to non-target channel messages to prevent testmanagerd timeouts.
    if (
      receivedChannel !== channel &&
      !header.conversationIndex &&
      this.lastReceivedExpectsReplyByChannel.get(receivedChannel) &&
      !this.hasReceiverFor(receivedChannel, header)
    ) {
      try {
        await this.sendReply(receivedChannel);
        this.lastReceivedExpectsReplyByChannel.set(receivedChannel, false);
      } catch (err) {
        log.debug(`Auto-reply failed on channel ${receivedChannel}: ${(err as Error).message}`);
      }
    }
  }

  /** Throws once close() has ended the connection that `socket` belongs to. */
  private assertSameConnection(socket: net.Socket | null): void {
    if (this.socket !== socket) {
      throw new Error('Service closed');
    }
  }

  /** Whether a receiver waiting with a filter on `channel` is waiting for the message with `header`. */
  private isClaimed(channel: number, header: DTXMessageHeader): boolean {
    return this.pendingReceivers.get(channel)?.some((receiver) => receiver.filter?.(header) === true) ?? false;
  }

  /** Whether a receiver waiting on `channel` will take the message with `header`, so its caller can reply. */
  private hasReceiverFor(channel: number, header: DTXMessageHeader): boolean {
    return this.pendingReceivers.get(channel)?.some((receiver) => !receiver.filter || receiver.filter(header)) ?? false;
  }

  /** Resolves when the frame read in progress ends, or rejects if `signal` aborts first. */
  private async waitForFrameRead(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const index = this.frameReadWaiters.indexOf(wake);
        if (index >= 0) {
          this.frameReadWaiters.splice(index, 1);
        }
        reject(signal?.reason ?? new DOMException('Read aborted', 'AbortError'));
      };
      const wake = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      this.frameReadWaiters.push(wake);
      signal?.addEventListener('abort', onAbort, {once: true});
    });
  }

  /**
   * Ends the frame read and wakes every waiting receiver to check its queue again.
   * Whichever receiver next finds nothing queued reads the next frame, often the one that just read.
   */
  private endFrameRead(): void {
    this.isReadingFrame = false;
    for (const wake of this.frameReadWaiters.splice(0)) {
      wake();
    }
  }

  /**
   * Read exact number of bytes from the socket.
   * The socket flows only while a read waits for data and is paused otherwise,
   * so data arriving between reads stays buffered instead of being dropped.
   * Fails once close() has let `socket` go, so a stale read cannot touch a later connection.
   */
  private async readExact(socket: net.Socket | null, length: number, signal?: AbortSignal): Promise<Buffer> {
    if (!socket) {
      throw new Error(`${this.constructor.name} is not initialized. Call connect() before sending messages.`);
    }

    while (this.readBuffer.length < length) {
      if (this._socketError) {
        throw this._socketError;
      }
      if (this.socket !== socket || socket.destroyed) {
        throw new Error('Socket is destroyed');
      }

      signal?.throwIfAborted();

      const chunk = await new Promise<Buffer>((resolve, reject) => {
        const cleanup = () => {
          socket.off('data', onData);
          socket.off('error', onError);
          socket.off('close', onClose);
          signal?.removeEventListener('abort', onAbort);
          socket.pause();
        };

        const onData = (data: Buffer) => {
          cleanup();
          resolve(data);
        };

        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };

        const onClose = () => {
          cleanup();
          reject(new Error('Socket closed during read'));
        };

        const onAbort = () => {
          cleanup();
          reject(signal?.reason ?? new DOMException('Read aborted', 'AbortError'));
        };

        // Register all listeners before any async gap to prevent data race
        socket.once('data', onData);
        socket.once('error', onError);
        socket.once('close', onClose);
        signal?.addEventListener('abort', onAbort, {once: true});
        socket.resume();
      });

      if (this.socket !== socket) {
        throw new Error('Socket is destroyed');
      }
      this.readBuffer = Buffer.concat([this.readBuffer, chunk]);
    }

    const result = this.readBuffer.subarray(0, length);
    this.readBuffer = this.readBuffer.subarray(length);

    return result;
  }

  private checkForNSError(response: unknown, context: string): void {
    if (!response || typeof response !== 'object') {
      return;
    }

    const objects = extractNSKeyedArchiverObjects(response);
    if (objects) {
      const hasNSError = objects.some((o) => hasNSErrorIndicators(o));

      if (hasNSError) {
        const errorMsg =
          objects.find((o): o is string => typeof o === 'string' && o.length > MIN_ERROR_DESCRIPTION_LENGTH) ||
          'Unknown error';
        throw new Error(`${context}: ${errorMsg}`);
      }
    }

    if (hasNSErrorIndicators(response)) {
      throw new Error(`${context}: ${JSON.stringify(response)}`);
    }
  }

  private isExpectedCloseError(error: unknown): boolean {
    return isExpectedCloseError(error);
  }

  private archiveValue(value: unknown): Buffer {
    const encoder = new TestmanagerdEncoder();
    const archived = encoder.encode(value);
    return createBinaryPlist(archived);
  }

  private archiveSelector(selector: string): Buffer {
    return this.archiveValue(selector);
  }

  private buildAuxiliaryData(args: MessageAux): Buffer {
    const values = args.getValues();

    if (values.length === 0) {
      return Buffer.alloc(0);
    }

    const itemBuffers: Buffer[] = [];

    for (const auxValue of values) {
      const dictMarker = Buffer.alloc(4);
      dictMarker.writeUInt32LE(DTX_CONSTANTS.EMPTY_DICTIONARY, 0);
      itemBuffers.push(dictMarker);

      const typeBuffer = Buffer.alloc(4);
      typeBuffer.writeUInt32LE(auxValue.type, 0);
      itemBuffers.push(typeBuffer);

      switch (auxValue.type) {
        case DTX_CONSTANTS.AUX_TYPE_INT32: {
          const valueBuffer = Buffer.alloc(4);
          valueBuffer.writeUInt32LE(auxValue.value, 0);
          itemBuffers.push(valueBuffer);
          break;
        }

        case DTX_CONSTANTS.AUX_TYPE_INT64: {
          const valueBuffer = Buffer.alloc(8);
          valueBuffer.writeBigUInt64LE(BigInt(auxValue.value), 0);
          itemBuffers.push(valueBuffer);
          break;
        }

        case DTX_CONSTANTS.AUX_TYPE_OBJECT: {
          const encodedPlist = this.archiveValue(auxValue.value);
          const lengthBuffer = Buffer.alloc(4);
          lengthBuffer.writeUInt32LE(encodedPlist.length, 0);
          itemBuffers.push(lengthBuffer);
          itemBuffers.push(encodedPlist);
          break;
        }

        default: {
          const unsupported: never = auxValue;
          throw new Error(`Unsupported auxiliary type: ${(unsupported as {type: number}).type}`);
        }
      }
    }

    const itemsData = Buffer.concat(itemBuffers);

    const header = Buffer.alloc(16);
    header.writeBigUInt64LE(BigInt(DTX_CONSTANTS.MESSAGE_AUX_MAGIC), 0);
    header.writeBigUInt64LE(BigInt(itemsData.length), 8);

    return Buffer.concat([header, itemsData]);
  }

  private parseAuxiliaryData(buffer: Buffer): PlistValue[] {
    if (buffer.length < 16) {
      return [];
    }

    const magic = buffer.readBigUInt64LE(0);

    if (magic === BigInt(DTX_CONSTANTS.MESSAGE_AUX_MAGIC)) {
      return this.parseAuxiliaryStandard(buffer);
    }

    // Alternate format used by iOS 17+ testmanagerd callbacks:
    // The first 16 bytes are an AuxiliaryHeader (magic + length) that does
    // not match the standard MESSAGE_AUX_MAGIC. The remaining bytes are
    // DTX PrimitiveDictionary key-value pairs.
    const result = this.parseAuxiliaryPrimitiveDictionary(buffer.subarray(16));
    if (result.length === 0) {
      log.debug(`Unknown auxiliary format (magic=0x${magic.toString(16)}, size=${buffer.length}), returning empty`);
    }
    return result;
  }

  /**
   * Parse DTX PrimitiveDictionary key-value pairs.
   * Each entry is: [type:4][value...] where type determines the value format.
   * Keys are always null (type 0x0A), values follow immediately after.
   */
  private parseAuxiliaryPrimitiveDictionary(buffer: Buffer): PlistValue[] {
    const values: PlistValue[] = [];
    let offset = 0;

    while (offset + 4 <= buffer.length) {
      // Read key (always t_null = 0x0A in practice)
      const keyType = buffer.readUInt32LE(offset);
      offset += 4;

      if (keyType !== DTX_CONSTANTS.EMPTY_DICTIONARY) {
        // Not a null key — unexpected, try to skip
        log.debug(`Unexpected key type 0x${keyType.toString(16)} at offset ${offset - 4}`);
        break;
      }

      if (offset + 4 > buffer.length) {
        break;
      }

      // Read value
      try {
        const result = this.readPrimitiveDictEntry(buffer, offset);
        values.push(result.data);
        offset = result.newOffset;
      } catch (error) {
        log.debug(`Failed to parse PrimitiveDict entry at offset ${offset}:`, error);
        break;
      }
    }

    return values;
  }

  private readPrimitiveDictEntry(buffer: Buffer, offset: number): {data: PlistValue; newOffset: number} {
    return readPrimitiveDictEntry(buffer, offset);
  }

  private parseAuxiliaryStandard(buffer: Buffer): PlistValue[] {
    const values: PlistValue[] = [];
    let offset = 16;

    const totalSize = buffer.readBigUInt64LE(8);
    const endOffset = offset + Number(totalSize);

    while (offset < endOffset && offset < buffer.length) {
      const marker = buffer.readUInt32LE(offset);
      offset += 4;

      if (marker !== DTX_CONSTANTS.EMPTY_DICTIONARY) {
        offset -= 4;
      }

      const type = buffer.readUInt32LE(offset);
      offset += 4;

      try {
        const value = this.parseAuxiliaryValue(buffer, type, offset);
        values.push(value.data);
        offset = value.newOffset;
      } catch (error) {
        log.debug(`Failed to parse auxiliary value at offset ${offset}:`, error);
        break;
      }
    }

    return values;
  }

  private parseAuxiliaryValue(buffer: Buffer, type: number, offset: number): {data: PlistValue; newOffset: number} {
    switch (type) {
      case DTX_CONSTANTS.AUX_TYPE_INT32:
        return {
          data: buffer.readUInt32LE(offset),
          newOffset: offset + 4,
        };

      case DTX_CONSTANTS.AUX_TYPE_INT64:
        return {
          data: buffer.readBigUInt64LE(offset),
          newOffset: offset + 8,
        };

      case DTX_CONSTANTS.AUX_TYPE_OBJECT: {
        const length = buffer.readUInt32LE(offset);
        const plistData = buffer.subarray(offset + 4, offset + 4 + length);

        let parsed: PlistValue;
        try {
          parsed = parseBinaryPlist(plistData);
        } catch (error) {
          log.debug('Failed to parse auxiliary object plist:', error);
          parsed = plistData;
        }

        return {
          data: parsed,
          newOffset: offset + 4 + length,
        };
      }

      default:
        throw new Error(`Unknown auxiliary type: ${type}`);
    }
  }
}

/**
 * Determine whether an error is an expected socket-close error
 * that can be safely ignored during teardown.
 */
export function isExpectedCloseError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as Partial<Error> & {code?: string};
  if (err.code && EXPECTED_CLOSE_CODES.includes(err.code)) {
    return true;
  }
  const message = (err.message ?? '').toLowerCase();
  return EXPECTED_CLOSE_MESSAGES.some((msg) => message.includes(msg));
}

/**
 * Read a single PrimitiveDictionary entry from a buffer.
 */
export function readPrimitiveDictEntry(buffer: Buffer, offset: number): {data: PlistValue; newOffset: number} {
  const type = buffer.readUInt32LE(offset);
  offset += 4;

  switch (type) {
    case DTX_CONSTANTS.PRIMITIVE_TYPE_NULL:
      return {data: null, newOffset: offset};

    case DTX_CONSTANTS.PRIMITIVE_TYPE_UINT32:
      return {
        data: buffer.readUInt32LE(offset),
        newOffset: offset + 4,
      };

    case DTX_CONSTANTS.PRIMITIVE_TYPE_INT64:
      return {
        data: Number(buffer.readBigUInt64LE(offset)),
        newOffset: offset + 8,
      };

    case DTX_CONSTANTS.PRIMITIVE_TYPE_STRING:
    case DTX_CONSTANTS.PRIMITIVE_TYPE_BYTEARRAY: {
      const length = buffer.readUInt32LE(offset);
      offset += 4;
      const data = buffer.subarray(offset, offset + length);

      if (type === DTX_CONSTANTS.PRIMITIVE_TYPE_STRING) {
        return {data: data.toString('utf8'), newOffset: offset + length};
      }

      // For bytearrays, try to decode as NSKeyedArchiver plist
      let parsed: PlistValue = data;
      try {
        const plistData = parseBinaryPlist(data);
        parsed = decodeNSKeyedArchiver(plistData);
      } catch {
        // Not a plist, return raw buffer
      }
      return {data: parsed, newOffset: offset + length};
    }

    default:
      throw new Error(`Unknown PrimitiveDict type: 0x${type.toString(16)}`);
  }
}

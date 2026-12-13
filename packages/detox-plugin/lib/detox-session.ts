import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';

import {util} from 'appium/support.js';
import {WebSocket, WebSocketServer, type RawData} from 'ws';

import {
  DetoxAppDisconnectedError,
  DetoxConnectTimeoutError,
  DetoxRequestTimeoutError,
  DetoxTestFailedError,
} from './errors.js';
import {APP_ROLE, READY_MESSAGE_ID, type DetoxMessage} from './protocol.js';

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** Options for {@link DetoxSession.start}. */
export interface DetoxSessionOptions {
  /** `0` picks a free port. */
  port?: number;
  /** Interface to listen on (`127.0.0.1` by default). */
  host?: string;
  /** Id the app must log in with (random by default). */
  sessionId?: string;
  /** Called with server errors that happen after startup (ignored by default). */
  onError?: (err: Error) => void;
}

/** Options for a single request to the app. */
export interface SendOptions {
  /** How long to wait for the answer (60 s by default). */
  timeoutMs?: number;
  /** Fixed message id, for Detox's well-known ids such as `isReady`. */
  messageId?: number;
}

/** ws server the Detox in-app client dials; also the "tester" side of the protocol. */
export class DetoxSession {
  /** Id the app logs in with. */
  readonly sessionId: string;
  /** Port the server listens on. */
  readonly port: number;
  /** Interface the server listens on. */
  readonly host: string;

  private appSocket?: WebSocket;
  private logins = 0;
  private counter = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly waiters = new Set<() => void>();

  private constructor(
    private readonly server: WebSocketServer,
    host: string,
    sessionId: string,
  ) {
    this.host = host;
    this.sessionId = sessionId;
    this.port = (server.address() as AddressInfo).port;
    server.on('connection', (socket) => this.onConnection(socket));
  }

  /** Starts the ws server on `host`:`port` (a free local port by default). */
  static async start(opts: DetoxSessionOptions = {}): Promise<DetoxSession> {
    const host = opts.host ?? '127.0.0.1';
    const server = new WebSocketServer({host, port: opts.port ?? 0});
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.once('listening', () => {
        server.off('error', reject);
        resolve();
      });
    });
    // An unhandled 'error' event would crash the Appium server
    server.on('error', (err) => opts.onError?.(err));
    return new DetoxSession(server, host, opts.sessionId ?? randomUUID());
  }

  /** Number of accepted app logins; grows when a relaunched app logs in again. */
  get loginCount(): number {
    return this.logins;
  }

  /** Whether an app is logged in over an open socket. */
  get isAppConnected(): boolean {
    return this.appSocket?.readyState === WebSocket.OPEN;
  }

  /** Launch arguments that make the app dial this server. */
  get launchArguments(): string[] {
    return ['-detoxServer', `ws://${this.host}:${this.port}`, '-detoxSessionId', this.sessionId];
  }

  /** Resolves once the app has logged in and answered `isReady`. */
  async waitForApp(timeoutMs: number): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    const timeLeft = () => Math.max(deadline - performance.now(), 1);
    try {
      await this.waitForLogin(timeLeft());
      await this.send('isReady', {}, {messageId: READY_MESSAGE_ID, timeoutMs: timeLeft()});
    } catch (err) {
      if (err instanceof DetoxRequestTimeoutError) {
        throw new DetoxConnectTimeoutError(timeoutMs);
      }
      throw err;
    }
  }

  /** Sends a message to the app and resolves with its answer (matched by `messageId`). */
  async send(type: string, params: Record<string, any> = {}, opts: SendOptions = {}): Promise<DetoxMessage> {
    const socket = this.appSocket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new DetoxAppDisconnectedError('The app is not connected to Detox');
    }
    const messageId = opts.messageId ?? this.counter++;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (this.pending.has(messageId)) {
      throw new Error(`A '${type}' request with message id ${messageId} is already in flight`);
    }
    return await new Promise<DetoxMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(messageId);
        reject(new DetoxRequestTimeoutError(type, timeoutMs));
      }, timeoutMs);
      this.pending.set(messageId, {resolve, reject, timer});
      socket.send(JSON.stringify({type, params, messageId}), (err) => {
        if (err) {
          this.settle(messageId)?.reject(err);
        }
      });
    });
  }

  /** `invoke` that maps `testFailed` / `error` answers to {@link DetoxTestFailedError}. */
  async invoke(params: Record<string, any>, opts?: SendOptions): Promise<Record<string, any>> {
    const res = await this.send('invoke', params, opts);
    switch (res.type) {
      case 'invokeResult':
        return res.params ?? {};
      case 'testFailed':
        throw new DetoxTestFailedError(String(res.params?.details ?? 'unknown'), res.params?.viewHierarchy);
      case 'error':
        throw new DetoxTestFailedError(String(res.params?.error ?? 'unknown'));
      default:
        throw new Error(`Unexpected response to invoke: ${JSON.stringify(res).slice(0, 300)}`);
    }
  }

  /** Asks the app to clean up (best effort), then closes the server. */
  async stop(): Promise<void> {
    if (this.isAppConnected) {
      await this.send('cleanup', {stopRunner: true}, {timeoutMs: 1000}).catch(() => {});
    }
    this.rejectAllPending(new DetoxAppDisconnectedError('The Detox session was stopped'));
    for (const client of this.server.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async waitForLogin(timeoutMs: number): Promise<void> {
    if (this.isAppConnected) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(onLogin);
        reject(new DetoxConnectTimeoutError(timeoutMs));
      }, timeoutMs);
      const onLogin = () => {
        clearTimeout(timer);
        this.waiters.delete(onLogin);
        resolve();
      };
      this.waiters.add(onLogin);
    });
  }

  private onConnection(socket: WebSocket): void {
    socket.on('message', (raw) => this.onMessage(socket, rawToString(raw)));
    socket.on('close', () => {
      if (this.appSocket === socket) {
        this.appSocket = undefined;
        this.rejectAllPending(new DetoxAppDisconnectedError());
      }
    });
    socket.on('error', () => {});
  }

  private onMessage(socket: WebSocket, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    // Valid JSON need not be an object (`null`, `1`, ...); this runs before login, so ignore it
    if (!util.isPlainObject(parsed)) {
      return;
    }
    const msg = parsed as unknown as DetoxMessage;
    if (msg.type === 'login') {
      this.onLogin(socket, msg);
      return;
    }
    if (socket !== this.appSocket || msg.messageId === undefined) {
      return;
    }
    this.settle(msg.messageId)?.resolve(msg);
  }

  private onLogin(socket: WebSocket, msg: DetoxMessage): void {
    if (msg.params?.role !== APP_ROLE || msg.params?.sessionId !== this.sessionId) {
      socket.close();
      return;
    }
    // A relaunched app logs in again; the old socket is stale
    const previous = this.appSocket;
    this.appSocket = socket;
    this.logins++;
    if (previous && previous !== socket) {
      this.rejectAllPending(new DetoxAppDisconnectedError());
      previous.terminate();
    }
    socket.send(JSON.stringify({...msg, type: 'loginSuccess', params: {testerConnected: true, appConnected: true}}));
    for (const notify of this.waiters) {
      notify();
    }
  }

  private settle(messageId: number): PendingRequest | undefined {
    const req = this.pending.get(messageId);
    if (req) {
      clearTimeout(req.timer);
      this.pending.delete(messageId);
    }
    return req;
  }

  private rejectAllPending(err: Error): void {
    for (const id of this.pending.keys()) {
      this.settle(id)?.reject(err);
    }
  }
}

interface PendingRequest {
  resolve: (msg: DetoxMessage) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

function rawToString(raw: RawData): string {
  return (Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer)).toString('utf8');
}

import {EventEmitter} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

import {util, timing} from '@appium/support';
import type {StringRecord} from '@appium/types';
import {AsyncLock, sleep, withTimeout, TimeoutError} from 'asyncbox';

import {log} from '../logger.js';
import {toPageOverrides, type PageOverride} from '../page-overrides.js';
import type {
  AppIdKey,
  PageIdKey,
  PageSelectionFallback,
  TargetId,
  TargetInfo,
  ProvisionalTargetInfo,
  RemoteCommandOpts,
  RemoteCommand,
  RawRemoteCommand,
  RpcClientOptions,
  RemoteCommandId,
  WebInspectorPageSettings,
} from '../types.js';
import {convertJavascriptEvaluationResult, defaults} from '../utils/index.js';
import {RemoteMessages} from './remote-messages.js';
import RpcMessageHandler from './rpc-message-handler.js';
import {getMaxFrameLength} from './web-inspector-framing.js';

// Limits replies sent in chunks, which would otherwise be only bounded by the memory.
const MAX_MESSAGE_LENGTH = 200 * 1024 * 1024;

// Commands shared by simple and full page initialization.
const PAGE_INITIALIZATION_COMMANDS = {
  inspectorEnable: 'Inspector.enable',
  pageEnable: 'Page.enable',
  runtimeEnable: 'Runtime.enable',
  networkEnable: 'Network.enable',
  heapEnable: 'Heap.enable',
  debuggerEnable: 'Debugger.enable',
  consoleEnable: 'Console.enable',
  inspectorInitialized: 'Inspector.initialized',
} as const;

const DATA_LOG_LENGTH = 200;
const MIN_WAIT_FOR_TARGET_TIMEOUT_MS = 30000;
const DEFAULT_TARGET_CREATION_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes
const WAIT_FOR_TARGET_INTERVAL_MS = 100;
const PAGE_OVERRIDE_TIMEOUT_MS = 10000;
const PAGE_OVERRIDE_TARGET_CONCURRENCY = 4;
const SELECT_APP_TIMEOUT_MS = 10000;
const NO_TARGET_SUPPORTED_ERROR = `'target' domain was not found`;
const MISSING_TARGET_ERROR_PATTERN = /Missing target/i;
const NO_TARGET_PRESENT_YET_ERRORS = [`domain was not found`, `some arguments of method`, `missing target`];
export const NEW_APP_CONNECTED_ERROR = 'New application has connected';
export const EMPTY_PAGE_DICTIONARY_ERROR = 'Empty page dictionary received';
const ON_PAGE_INITIALIZED_EVENT = 'onPageInitialized';

/** Target lifetime, including the period before settings registration. */
interface PageTarget {
  appIdKey: AppIdKey;
  pageIdKey: PageIdKey;
  targetId: TargetId;
  pendingRestores: Map<string, PageOverride>;
  removed: AbortController;
}

interface PageInitialization {
  target: PageTarget;
  isPaused?: boolean;
  signal: AbortSignal;
  connectionSignal: AbortSignal;
}

/** Details about a pending page target notification. */
interface PendingPageTargetDetails {
  onBound?: (target: PageTarget) => void;
  appIdKey: AppIdKey;
  pageIdKey: PageIdKey;
  pageReadinessDetector?: PageReadinessDetector;
}

/**
 * Pages to targets mapping with optional provisional target info and lock.
 */
interface PagesToTargets {
  [key: string]: TargetId | ProvisionalTargetInfo | AsyncLock | undefined;
  provisional?: ProvisionalTargetInfo;
  lock: AsyncLock;
}

/**
 * Mapping of application IDs to their pages and targets.
 */
type AppToTargetsMap = Record<AppIdKey, PagesToTargets>;

/**
 * Detector for determining when a page is ready.
 */
interface PageReadinessDetector {
  timeoutMs: number;
  readinessDetector: (readyState: string) => boolean;
}

/**
 * Base class for RPC clients that communicate with the Web Inspector.
 * Provides functionality for managing targets, sending commands, and handling
 * page initialization. Subclasses must implement device-specific connection logic.
 */
export class RpcClient {
  protected readonly messageHandler: RpcMessageHandler;
  protected readonly remoteMessages: RemoteMessages;
  protected connected: boolean;
  protected readonly isSafari: boolean;
  protected readonly connId: string;
  protected readonly senderId: string;
  protected msgId: number;
  protected readonly udid!: string;
  protected readonly logAllCommunication?: boolean;
  protected readonly logAllCommunicationHexDump?: boolean;
  protected readonly webInspectorMaxFrameLength?: number;
  protected readonly fullPageInitialization?: boolean;
  private pageOverrides: Map<string, PageOverride>;
  private readonly pageSettingsLock = new AsyncLock();
  private connectionController = new AbortController();
  // Track lifetime before any initialization RPC or lock wait begins.
  private readonly pageTargets = new Map<string, PageTarget>();
  private readonly initializedPageTargets = new Map<string, PageTarget>();
  protected readonly bundleId?: string;
  protected readonly pageLoadTimeoutMs?: number;
  protected readonly platformVersion: string;
  protected readonly _contexts: number[];
  protected readonly _targets: AppToTargetsMap;
  protected readonly _targetSubscriptions: EventEmitter;
  protected _pendingTargetNotification?: PendingPageTargetDetails;
  protected readonly _targetCreationTimeoutMs: number;
  protected readonly _provisionedPages: Set<string>;
  protected readonly _pageSelectionLock: AsyncLock;
  protected readonly _pageSelectionMonitor: EventEmitter;

  /**
   * @param opts - Options for configuring the RPC client.
   */
  constructor(opts: RpcClientOptions = {}) {
    const {
      bundleId,
      platformVersion = '',
      isSafari = true,
      logAllCommunication = false,
      logAllCommunicationHexDump = false,
      webInspectorMaxFrameLength,
      fullPageInitialization = false,
      udid,
      pageLoadTimeoutMs,
      targetCreationTimeoutMs = DEFAULT_TARGET_CREATION_TIMEOUT_MS,
    } = opts;

    this.isSafari = isSafari;

    this.connected = false;
    this.connId = util.uuidV4();
    this.senderId = util.uuidV4();
    this.msgId = 0;

    this.udid = udid as string;

    this.logAllCommunication = logAllCommunication;
    this.logAllCommunicationHexDump = logAllCommunicationHexDump;
    this.webInspectorMaxFrameLength = webInspectorMaxFrameLength;
    this.pageLoadTimeoutMs = pageLoadTimeoutMs;

    this.fullPageInitialization = fullPageInitialization;
    this.pageOverrides = toPageOverrides(opts.webInspectorSettings === undefined ? {} : opts.webInspectorSettings);

    this.bundleId = bundleId;
    this.platformVersion = platformVersion;

    this._contexts = [];
    this._targets = {};
    this._targetSubscriptions = new EventEmitter();
    this._provisionedPages = new Set();
    this._pageSelectionLock = new AsyncLock();
    this._pageSelectionMonitor = new EventEmitter();
    this._targetCreationTimeoutMs = targetCreationTimeoutMs;

    this.remoteMessages = new RemoteMessages();

    this.messageHandler = new RpcMessageHandler(
      Math.max(MAX_MESSAGE_LENGTH, getMaxFrameLength(webInspectorMaxFrameLength)),
      (err) => {
        log.error(`${err.message}. Dropping the connection`);
        this.abortConnection(err);
      },
    );
    // add handlers for internal events
    this.messageHandler.on('Target.targetCreated', this.addTarget.bind(this));
    this.messageHandler.on('Target.didCommitProvisionalTarget', this.updateTarget.bind(this));
    this.messageHandler.on('Target.targetDestroyed', this.removeTarget.bind(this));
    this.messageHandler.on('_rpc_applicationDisconnected:', (_error, app) => {
      if (app?.WIRApplicationIdentifierKey != null) {
        this.removePageTargetsForApp(app.WIRApplicationIdentifierKey);
      }
    });
    this.messageHandler.on('Runtime.executionContextCreated', this.onExecutionContextCreated.bind(this));
    this.messageHandler.on('Heap.garbageCollected', this.onGarbageCollected.bind(this));
  }

  /**
   * Gets the list of execution context IDs.
   *
   * @returns Array of execution context IDs.
   */
  get contexts(): number[] {
    return this._contexts;
  }

  /**
   * Gets the mapping of applications to their pages and targets.
   *
   * @returns The targets mapping structure.
   */
  get targets(): AppToTargetsMap {
    return this._targets;
  }

  /**
   * Gets whether the client is currently connected.
   *
   * @returns True if connected, false otherwise.
   */
  get isConnected(): boolean {
    return this.connected;
  }

  /** Aborts when the current connection closes. Reconnecting creates a new signal. */
  get connectionSignal(): AbortSignal {
    return this.connectionController.signal;
  }

  /**
   * Gets the event emitter for target subscriptions.
   *
   * @returns The target subscriptions event emitter.
   */
  get targetSubscriptions(): EventEmitter {
    return this._targetSubscriptions;
  }

  /**
   * Sets the connection status.
   *
   * @param connected - The connection status to set.
   */
  set isConnected(connected: boolean) {
    this.connected = !!connected;
    if (!this.connected) {
      if (!this.connectionController.signal.aborted) {
        this.connectionController.abort(new Error('Web Inspector disconnected'));
      }
      this.initializedPageTargets.clear();
      this.pageTargets.clear();
      this._provisionedPages.clear();
      for (const app of Object.keys(this.targets)) {
        delete this.targets[app];
      }
    } else if (this.connectionController.signal.aborted) {
      // In-flight work retains the old signal and cannot register on this connection.
      this.connectionController = new AbortController();
    }
  }

  /** Drops a connection which cannot be used anymore. */
  protected abortConnection(err: Error): void {
    this.failConnection(err);
  }

  /**
   * Aborts in-flight commands with the underlying cause (if any) and marks
   * the client as disconnected.
   */
  protected failConnection(err?: Error): void {
    if (err && !this.connectionController.signal.aborted) {
      this.connectionController.abort(err);
    }
    this.isConnected = false;
    this.messageHandler.discardChunks();
  }

  /**
   * Registers an event listener on the message handler.
   *
   * Supported events include:
   *
   * **RPC-level events:**
   * - `_rpc_reportSetup:` - Emitted when the debugger setup is reported
   * - `_rpc_reportConnectedApplicationList:` - Emitted when the list of connected applications is reported
   * - `_rpc_forwardGetListing:` - Emitted when an application sends a page listing
   * - `_rpc_applicationConnected:` - Emitted when a new application connects
   * - `_rpc_applicationDisconnected:` - Emitted when an application disconnects
   * - `_rpc_applicationUpdated:` - Emitted when an application is updated
   * - `_rpc_reportConnectedDriverList:` - Emitted when the list of connected drivers is reported
   * - `_rpc_reportCurrentState:` - Emitted when the current state is reported
   *
   * **Target events:**
   * - `Target.targetCreated` - Emitted when a new target is created (args: error, appIdKey, targetInfo)
   * - `Target.targetDestroyed` - Emitted when a target is destroyed (args: error, appIdKey, targetInfo)
   * - `Target.didCommitProvisionalTarget` - Emitted when a provisional target commits (args: error, appIdKey, provisionalTargetInfo)
   *
   * **Page events:**
   * - `Page.frameStoppedLoading` - Emitted when a frame stops loading
   * - `Page.frameNavigated` - Emitted when a frame navigates
   * - `Page.frameDetached` - Emitted when a frame is detached
   * - `Page.loadEventFired` - Emitted when the page load event fires
   *
   * **Runtime events:**
   * - `Runtime.executionContextCreated` - Emitted when an execution context is created (args: error, context)
   *
   * **Console events:**
   * - `Console.messageAdded` - Emitted when a console message is added (args: error, message)
   * - `Console.messageRepeatCountUpdated` - Emitted when a console message repeat count is updated
   * - `ConsoleEvent` - Aggregate event for all Console.* events (args: error, params, methodName)
   *
   * **Network events:**
   * - `NetworkEvent` - Aggregate event for all Network.* events (args: error, params, methodName)
   *
   * **Timeline events:**
   * - `Timeline.eventRecorded` - Emitted when a timeline event is recorded (args: error, record)
   *
   * **Heap events:**
   * - `Heap.garbageCollected` - Emitted when garbage collection occurs
   *
   * **Message ID events:**
   * - Any numeric string (message ID) - Emitted for command responses (args: error, result)
   *
   * @param event - The event name to listen for.
   * @param listener - The listener function to call when the event is emitted.
   *                  The listener receives (error, ...args) where error may be null/undefined.
   * @returns This instance for method chaining.
   */
  on(event: string, listener: (...args: any[]) => void): this {
    this.messageHandler.on(event, listener);
    return this;
  }

  /**
   * Registers a one-time event listener on the message handler.
   * The listener will be automatically removed after being called once.
   *
   * See {@link RpcClient.on} for a list of supported events.
   *
   * @param event - The event name to listen for.
   * @param listener - The listener function to call when the event is emitted.
   *                  The listener receives (error, ...args) where error may be null/undefined.
   * @returns This instance for method chaining.
   */
  once(event: string, listener: (...args: any[]) => void): this {
    this.messageHandler.once(event, listener);
    return this;
  }

  /**
   * Removes an event listener from the message handler.
   *
   * See {@link RpcClient.on} for a list of supported events.
   *
   * @param event - The event name to stop listening for.
   * @param listener - The listener function to remove.
   * @returns This instance for method chaining.
   */
  off(event: string, listener: (...args: any[]) => void): this {
    this.messageHandler.off(event, listener);
    return this;
  }

  /**
   * Waits for a target to be created for the specified app and page.
   * If the target already exists, returns it immediately. Otherwise,
   * waits up to the configured timeout for the target to be created.
   *
   * @param appIdKey - The application identifier key.
   * @param pageIdKey - The page identifier key.
   * @returns A promise that resolves to the target ID if found, undefined otherwise.
   * @throws Error if no target is found after the timeout.
   */
  async waitForTarget(appIdKey: AppIdKey, pageIdKey: PageIdKey, signal?: AbortSignal): Promise<TargetId | undefined> {
    signal?.throwIfAborted();
    let target = this.getTarget(appIdKey, pageIdKey);
    if (target) {
      log.debug(`The target '${target}' for app '${appIdKey}' and page '${pageIdKey}' already exists, no need to wait`);
      return target;
    }

    // otherwise waiting is necessary to see what the target is
    const waitMs = Math.max(MIN_WAIT_FOR_TARGET_TIMEOUT_MS, this.pageLoadTimeoutMs || 0);
    log.debug(`Waiting up to ${waitMs}ms for a target to be created for app '${appIdKey}' and page '${pageIdKey}'`);
    const deadline = Date.now() + waitMs;
    const combineWithCaller = (connectionSignal: AbortSignal): AbortSignal =>
      signal ? AbortSignal.any([signal, connectionSignal]) : connectionSignal;
    // Only bind to an active connection; if already disconnected, keep waiting for reconnect.
    const initialConnectionSignal = this.connectionController.signal;
    let boundConnectionSignal: AbortSignal | undefined = initialConnectionSignal.aborted
      ? undefined
      : initialConnectionSignal;
    let effectiveSignal: AbortSignal | undefined = boundConnectionSignal
      ? combineWithCaller(boundConnectionSignal)
      : signal;
    while (true) {
      if (!boundConnectionSignal) {
        const currentSignal = this.connectionController.signal;
        // Re-bind once a new connection starts (including if it already dropped within the tick).
        if (!currentSignal.aborted || currentSignal !== initialConnectionSignal) {
          boundConnectionSignal = currentSignal;
          effectiveSignal = combineWithCaller(boundConnectionSignal);
        }
      }
      effectiveSignal?.throwIfAborted();
      target = this.getTarget(appIdKey, pageIdKey);
      if (!util.isEmpty(target)) {
        return target;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        const message = `No targets could be matched for the app '${appIdKey}' and page '${pageIdKey}' after ${waitMs}ms`;
        if (this.connectionController.signal.aborted) {
          const disconnectReason = this.connectionController.signal.reason;
          const reasonMessage = disconnectReason instanceof Error ? disconnectReason.message : String(disconnectReason);
          throw new Error(`${message} (last disconnect: ${reasonMessage})`, {cause: disconnectReason});
        }
        throw new Error(message);
      }
      try {
        await delay(Math.min(WAIT_FOR_TARGET_INTERVAL_MS, remainingMs), undefined, {signal: effectiveSignal});
      } catch (err) {
        effectiveSignal?.throwIfAborted();
        throw err;
      }
    }
  }

  /**
   * Sends a command to the remote debugger with automatic retry logic
   * for target-related errors. Handles cases where targets are not yet
   * available or not supported.
   *
   * @param command - The command name to send.
   * @param opts - Options for the command.
   * @param waitForResponse - Whether to wait for a response. Defaults to true.
   * @returns A promise that resolves to the command result or options.
   */
  async send(
    command: string,
    opts: RemoteCommandOpts,
    waitForResponse: boolean = true,
    signal?: AbortSignal,
  ): Promise<any> {
    const timer = new timing.Timer().start();
    try {
      return await this.sendToDevice(command, opts, waitForResponse, signal);
    } catch (err: any) {
      signal?.throwIfAborted();
      const {appIdKey, pageIdKey} = opts;
      const messageLc = (err.message || '').toLowerCase();
      if (messageLc.includes(NO_TARGET_SUPPORTED_ERROR)) {
        return await this.sendToDevice(command, opts, waitForResponse, signal);
      } else if (appIdKey && NO_TARGET_PRESENT_YET_ERRORS.some((error) => messageLc.includes(error))) {
        this.connectionController.signal.throwIfAborted();
        await this.waitForTarget(appIdKey, pageIdKey as PageIdKey, signal);
        signal?.throwIfAborted();
        return await this.sendToDevice(command, opts, waitForResponse, signal);
      }
      throw err;
    } finally {
      log.debug(`Sending to Web Inspector took ${timer.getDuration().asMilliSeconds.toFixed(0)}ms`);
    }
  }

  /**
   * Sends a command directly to the device, handling message routing,
   * response waiting, and error handling.
   *
   * @template TWaitForResponse - Whether to wait for a response.
   * @param command - The command name to send.
   * @param opts - Options for the command.
   * @param waitForResponse - Whether to wait for a response. Defaults to true.
   * @param signal - Optional cancellation signal for the response wait.
   * @returns A promise that resolves based on waitForResponse:
   *          - If true: resolves to the response value
   *          - If false: resolves to the full options object
   */
  async sendToDevice<TWaitForResponse extends boolean = true>(
    command: string,
    opts: RemoteCommandOpts,
    waitForResponse: TWaitForResponse = true as TWaitForResponse,
    signal?: AbortSignal,
  ): Promise<TWaitForResponse extends true ? any : RemoteCommandOpts> {
    signal?.throwIfAborted();
    const connectionSignal = this.connectionController.signal;
    connectionSignal.throwIfAborted();
    const msgId = this.msgId++;
    const wrapperMsgId = this.msgId++;
    const {appIdKey, pageIdKey} = opts;
    const targetId = opts.targetId ?? this.getTarget(appIdKey, pageIdKey);
    // connId is always pinned to the current connection, but senderId may be
    // overridden by the caller (e.g. an Automation session uses its own sender id)
    const fullOpts: RemoteCommandOpts & RemoteCommandId = defaults(
      {connId: this.connId, targetId, id: msgId.toString()},
      {senderId: this.senderId, ...opts},
    );
    let cmd: RawRemoteCommand;
    try {
      cmd = this.remoteMessages.getRemoteCommand(command, fullOpts);
    } catch (err) {
      log.error(err);
      throw err;
    }
    const {finalCommand, hasSocketData, wrapped} = toFinalCommand(cmd, wrapperMsgId);

    const listeners: [string, (...args: any[]) => void][] = [];
    const stopListening = () => {
      for (const [event, listener] of listeners) {
        this.messageHandler.removeListener(event, listener);
      }
    };
    let onAbort: (() => void) | undefined;
    let onDisconnect: (() => void) | undefined;
    try {
      const result = await new Promise<any>((resolve, reject) => {
        const listen = (
          event: string,
          listener: (...args: any[]) => void,
          method: 'on' | 'once' | 'prependOnceListener' = 'once',
        ) => {
          this.messageHandler[method](event, listener);
          listeners.push([event, listener]);
        };
        if (signal) {
          onAbort = () => reject(signal.reason);
          signal.addEventListener('abort', onAbort, {once: true});
        }
        onDisconnect = () => reject(connectionSignal.reason);
        connectionSignal.addEventListener('abort', onDisconnect, {once: true});
        if (wrapped) {
          // an error can follow the ack: awaited commands listen until they settle, no-wait ones stop at the ack
          listen(String(wrapperMsgId), (err: Error | null) => err && reject(err), waitForResponse ? 'on' : 'once');
        }

        let awaitsReply = false;
        if (!waitForResponse) {
          if (hasSocketData) {
            listen(String(msgId), createLateErrorListener(msgId, reject));
          }
        } else if (this.messageHandler.listenerCount(cmd.__selector)) {
          awaitsReply = true;
          listen(cmd.__selector, createSelectorReplyListener(msgId, resolve, reject), 'prependOnceListener');
        } else if (hasSocketData) {
          awaitsReply = true;
          listen(String(msgId), createDataReplyListener(msgId, resolve, reject));
        }

        log.debug(
          `Sending '${cmd.__selector}' message` +
            (appIdKey ? ` to app '${appIdKey}'` : '') +
            (pageIdKey ? `, page '${pageIdKey}'` : '') +
            (targetId ? `, target '${targetId}'` : '') +
            ` (id: ${msgId}): '${command}'`,
        );
        this.sendMessage(finalCommand)
          .then(() => awaitsReply || resolve(fullOpts))
          .catch(reject);
      });
      if (waitForResponse) {
        stopListening();
      }
      return result;
    } catch (err) {
      stopListening();
      throw err;
    } finally {
      if (onAbort) {
        signal?.removeEventListener('abort', onAbort);
      }
      if (onDisconnect) {
        connectionSignal.removeEventListener('abort', onDisconnect);
      }
    }
  }

  /**
   * Connects to the remote debugger. Must be implemented by subclasses.
   *
   * @throws Error indicating that subclasses must implement this method.
   */
  async connect(): Promise<void> {
    throw new Error(`Sub-classes need to implement a 'connect' function`);
  }

  /**
   * Disconnects from the remote debugger and cleans up event listeners.
   */
  async disconnect(): Promise<void> {
    this.isConnected = false;
    this.messageHandler.removeAllListeners();
    this.messageHandler.discardChunks();
  }

  /**
   * Sends a message to the device. Must be implemented by subclasses.
   *
   * @param _command - The command to send.
   * @throws Error indicating that subclasses must implement this method.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async sendMessage(_command: RemoteCommand): Promise<void> {
    throw new Error(`Sub-classes need to implement a 'sendMessage' function`);
  }

  /**
   * Receives data from the device. Must be implemented by subclasses.
   *
   * @param _data - The data received from the device.
   * @throws Error indicating that subclasses must implement this method.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async receive(_data: any): Promise<void> {
    throw new Error(`Sub-classes need to implement a 'receive' function`);
  }

  /**
   * Handles the creation of a new target for an application and page.
   * Initializes the page and waits for readiness if configured.
   *
   * @param err - Error if one occurred, undefined otherwise.
   * @param app - The application identifier key.
   * @param targetInfo - Information about the created target.
   */
  async addTarget(err: Error | undefined, app: AppIdKey, targetInfo: TargetInfo): Promise<void> {
    if (targetInfo?.targetId == null) {
      log.info(`Received 'Target.targetCreated' event for app '${app}' with no target. Skipping`);
      return;
    }

    const pendingPageTargetDetails = this._getPendingPageTargetDetails(app, targetInfo);
    if (!pendingPageTargetDetails) {
      return;
    }
    const {appIdKey, pageIdKey, pageReadinessDetector} = pendingPageTargetDetails;
    if (!this.isConnected) {
      return;
    }
    const connectionSignal = this.connectionController.signal;
    const key = toPageTargetKey(appIdKey, targetInfo.targetId);
    const target = this.pageTargets.get(key) ?? {
      appIdKey,
      pageIdKey,
      targetId: targetInfo.targetId,
      pendingRestores: new Map<string, PageOverride>(),
      removed: new AbortController(),
    };
    this.pageTargets.set(key, target);
    const signal = AbortSignal.any([connectionSignal, target.removed.signal]);

    if (!util.isPlainObject(this.targets[appIdKey])) {
      this.targets[appIdKey] = {
        lock: new AsyncLock({maxOccupationTime: this._targetCreationTimeoutMs}),
      } as PagesToTargets;
    }
    const targetLock = this.targets[appIdKey].lock;
    const timer = new timing.Timer().start();

    const adjustPageReadinessDetector = (): PageReadinessDetector | undefined => {
      if (!pageReadinessDetector) {
        return;
      }

      const elapsedMs = timer.getDuration().asMilliSeconds;
      if (elapsedMs >= pageReadinessDetector.timeoutMs) {
        log.warn(`Page '${pageIdKey}' took too long to initialize, skipping readiness check`);
        return;
      }
      return {
        timeoutMs: pageReadinessDetector.timeoutMs - elapsedMs,
        readinessDetector: pageReadinessDetector.readinessDetector,
      };
    };

    const {isProvisional, isPaused} = targetInfo;
    const initialization = {target, isPaused, signal, connectionSignal};
    log.debug(`Target created for app '${appIdKey}' and page '${pageIdKey}': ${JSON.stringify(targetInfo)}`);
    if (!isProvisional) {
      if (Object.hasOwn(this.targets[appIdKey], pageIdKey)) {
        log.debug(`There is already a target for app '${appIdKey}' and page '${pageIdKey}'`);
      }
      this.targets[appIdKey][pageIdKey] = target.targetId;
      if (!isPaused && !err) {
        pendingPageTargetDetails.onBound?.(target);
      }
      try {
        await this.send('Target.setPauseOnStart', {pauseOnStart: true, appIdKey, pageIdKey}, false, signal);
      } catch (e: any) {
        log.debug(`Cannot setup pause on start for app '${appIdKey}' and page '${pageIdKey}': ${e.message}`);
      }
    }

    try {
      await targetLock.acquire(String(pageIdKey), async () => {
        let initialized = false;
        let alreadyProvisioned = false;
        try {
          signal.throwIfAborted();
          alreadyProvisioned = !isProvisional && this._provisionedPages.delete(key);
          initialized = alreadyProvisioned || (await this._initializePage(target, signal));
        } finally {
          await this.resumeInitializedTarget(initialization);
        }
        if (initialized && !signal.aborted) {
          if (isProvisional) {
            this._provisionedPages.add(key);
          }
          if (!alreadyProvisioned) {
            await this._waitForPageReadiness(target, signal, adjustPageReadinessDetector());
          }
        }
      });
    } catch (e: any) {
      log.warn(
        `Cannot complete initialization of target '${target.targetId}' ` +
          `after ${timer.getDuration().asMilliSeconds}ms: ${e.message}`,
      );
    } finally {
      // Release selection waiters even when initialization was cancelled.
      // A provisional target is reported ready when its regular creation event arrives.
      if (!isProvisional) {
        this._pageSelectionMonitor.emit(ON_PAGE_INITIALIZED_EVENT, appIdKey, pageIdKey);
      }
    }
  }

  /**
   * Handles updates to provisional targets when they commit.
   *
   * @param err - Error if one occurred, undefined otherwise.
   * @param app - The application identifier key.
   * @param targetInfo - Information about the provisional target update.
   */
  async updateTarget(err: Error | undefined, app: AppIdKey, targetInfo: ProvisionalTargetInfo): Promise<void> {
    const {oldTargetId, newTargetId} = targetInfo;
    log.debug(`Target updated for app '${app}'. Old target: '${oldTargetId}', new target: '${newTargetId}'`);

    const appTargetsMap = this.targets[app];
    if (!appTargetsMap) {
      log.warn(`No existing target for app '${app}'. Not sure what to do`);
      return;
    }

    // save this, to be used if/when the existing target is destroyed
    appTargetsMap.provisional = {
      oldTargetId,
      newTargetId,
    };
  }

  /**
   * Handles the destruction of a target, including cleanup of provisional targets.
   *
   * @param err - Error if one occurred, undefined otherwise.
   * @param app - The application identifier key.
   * @param targetInfo - Information about the destroyed target.
   */
  async removeTarget(err: Error | undefined, app: AppIdKey, targetInfo: TargetInfo): Promise<void> {
    if (targetInfo?.targetId == null) {
      log.debug(`Received 'Target.targetDestroyed' event with no target. Skipping`);
      return;
    }

    log.debug(`Target destroyed for app '${app}': ${targetInfo.targetId}`);
    this.removePageTarget(app, targetInfo.targetId);
  }

  /**
   * Gets the target ID for a specific app and page combination.
   *
   * @param appIdKey - The application identifier key.
   * @param pageIdKey - The page identifier key.
   * @returns The target ID if found, undefined otherwise.
   */
  getTarget(appIdKey?: AppIdKey, pageIdKey?: PageIdKey): TargetId | undefined {
    if (!appIdKey || !pageIdKey) {
      return;
    }
    const target = this.targets[appIdKey]?.[pageIdKey];
    return target && typeof target === 'string' ? target : undefined;
  }

  private currentPageTarget(app: AppIdKey, page: PageIdKey): PageTarget | undefined {
    const id = this.getTarget(app, page);
    const target = id && this.pageTargets.get(toPageTargetKey(app, id));
    return target && String(target.pageIdKey) === String(page) ? target : undefined;
  }

  // Selecting even an attached page replaces the pending target notification.
  // Only allow it after targetCreated has bound this request to its own target.
  private watchPageBinding(pending: PendingPageTargetDetails, fallback: PageSelectionFallback): void {
    const {appIdKey, pageIdKey} = pending;
    const previous = this.currentPageTarget(appIdKey, fallback.pageIdKey);
    if (!previous) {
      return;
    }
    pending.onBound = (target) => {
      try {
        fallback.onTargetBound(
          () =>
            this.isConnected &&
            this._pendingTargetNotification === pending &&
            !!pending.onBound &&
            !this.targets[appIdKey]?.provisional &&
            target !== previous &&
            this.currentPageTarget(appIdKey, pageIdKey) === target &&
            this.currentPageTarget(appIdKey, fallback.pageIdKey) === previous,
        );
      } catch (e: any) {
        log.warn(`Page binding callback failed: ${e.message}`);
      }
    };
  }

  /**
   * Selects a page within an application, setting up the Web Inspector session
   * and waiting for the page to be initialized. Mimics the steps that Desktop
   * Safari uses to initialize a Web Inspector session.
   *
   * @param appIdKey - The application identifier key.
   * @param pageIdKey - The page identifier key.
   * @param pageReadinessDetector - Optional detector for determining when the page is ready.
   * @param fallback - Optional observer for returning to an attached page during initialization.
   */
  async selectPage(
    appIdKey: AppIdKey,
    pageIdKey: PageIdKey,
    pageReadinessDetector?: PageReadinessDetector,
    fallback?: PageSelectionFallback,
  ): Promise<void> {
    await this._pageSelectionLock.acquire(toPageSelectionKey(appIdKey, pageIdKey), async () => {
      const pending: PendingPageTargetDetails = {appIdKey, pageIdKey, pageReadinessDetector};
      this._pendingTargetNotification = pending;
      this._provisionedPages.clear();

      if (this.getTarget(appIdKey, pageIdKey)) {
        log.debug(`Page '${pageIdKey}' is already selected for app '${appIdKey}'`);
        return;
      }

      if (fallback) {
        this.watchPageBinding(pending, fallback);
      }
      try {
        await this.attachPage(appIdKey, pageIdKey);
      } finally {
        delete pending.onBound;
      }
    });
  }

  private async attachPage(appIdKey: AppIdKey, pageIdKey: PageIdKey): Promise<void> {
    // go through the steps that the Desktop Safari system
    // goes through to initialize the Web Inspector session

    const sendOpts = {
      appIdKey,
      pageIdKey,
    };

    const timeoutMs = Math.trunc(this._targetCreationTimeoutMs * 1.2);
    const timer = new timing.Timer().start();

    const setupWebview = async () => {
      // highlight and then un-highlight the webview
      for (const enabled of [true, false]) {
        await this.send(
          'indicateWebView',
          Object.assign(
            {
              enabled,
            },
            sendOpts,
          ),
          false,
        );
      }
      await this.send('setSenderKey', sendOpts);
    };
    await withTimeout(
      setupWebview(),
      timeoutMs,
      `Cannot set up page '${pageIdKey}' for app '${appIdKey}' within ${timeoutMs}ms`,
    );

    const msLeft = Math.max(timeoutMs - Math.trunc(timer.getDuration().asMilliSeconds), 1000);
    log.debug(`Waiting up to ${msLeft}ms for page '${pageIdKey}' of app '${appIdKey}' to be selected`);
    await new Promise<void>((resolve) => {
      const onPageInitialized = (notifiedAppIdKey: AppIdKey, notifiedPageIdKey: PageIdKey) => {
        if (notifiedAppIdKey === appIdKey && notifiedPageIdKey === pageIdKey) {
          clearTimeout(timeoutHandler);
          this._pageSelectionMonitor.off(ON_PAGE_INITIALIZED_EVENT, onPageInitialized);
          log.debug(`Selected the page ${pageIdKey}@${appIdKey} after ${timer.getDuration().asMilliSeconds}ms`);
          resolve();
        } else {
          log.debug(
            `Got notified that page ${notifiedPageIdKey}@${notifiedAppIdKey} is initialized, ` +
              `but we are waiting for ${pageIdKey}@${appIdKey}. Continuing to wait`,
          );
        }
      };

      // Armed unconditionally, not from inside onPageInitialized: if this page's target was
      // already created earlier (e.g. a Safari process/page reused across test runs), no
      // page-initialized event ever fires for it at all, and a timeout that only gets
      // scheduled once some (any) page-initialized event arrives would never get scheduled -
      // hanging this wait forever instead of just continuing on.
      const timeoutHandler = setTimeout(() => {
        this._pageSelectionMonitor.off(ON_PAGE_INITIALIZED_EVENT, onPageInitialized);
        log.warn(
          `Page '${pageIdKey}' for app '${appIdKey}' has not been selected ` +
            `within ${timer.getDuration().asMilliSeconds}ms. Continuing anyway`,
        );
        resolve();
      }, msLeft);

      this._pageSelectionMonitor.on(ON_PAGE_INITIALIZED_EVENT, onPageInitialized);
    });
  }

  /**
   * Connects to a specific application and returns its page dictionary.
   *
   * @param appIdKey - The application identifier key to connect to.
   * @param bundleId - The bundle id of that application. A connect with the same bundle id
   *                   counts as the application relaunching under a new identifier key.
   * @returns A promise that resolves to a tuple containing the connected app ID key
   *          and the page dictionary.
   * @throws Error if the application, a proxy for it or a relaunch of it connects during the
   *               process, if `connectToApp` gets no reply within 10 seconds, or if the page
   *               dictionary is empty.
   */
  async selectApp(appIdKey: AppIdKey, bundleId?: string): Promise<[string, StringRecord]> {
    return await new Promise<[string, StringRecord]>((resolve, reject) => {
      // local callback, temporarily added as callback to
      // `_rpc_applicationConnected:` remote debugger response
      // to handle the initial connection
      const onAppChange = (err: Error | null, dict: StringRecord) => {
        if (err) {
          return fail(err);
        }
        // from the dictionary returned, get the ids
        const oldAppIdKey = dict.WIRHostApplicationIdentifierKey;
        const correctAppIdKey = dict.WIRApplicationIdentifierKey;
        // other apps keep connecting right after the debugger connects and do not affect this one
        const relaunched = !!bundleId && dict.WIRApplicationBundleIdentifierKey === bundleId;
        if (!relaunched && ![oldAppIdKey, correctAppIdKey].includes(String(appIdKey))) {
          return;
        }

        // if this is a report of a proxy redirect from the remote debugger
        // we want to update our dictionary and get a new app id
        if (oldAppIdKey && correctAppIdKey !== oldAppIdKey) {
          log.debug(
            `We were notified we might have connected to the wrong app. ` +
              `Using id ${correctAppIdKey} instead of ${oldAppIdKey}`,
          );
        }

        fail(new Error(NEW_APP_CONNECTED_ERROR));
      };
      const connectRequest = new AbortController();
      const stopListening = () => {
        clearTimeout(timeoutHandler);
        this.messageHandler.off('_rpc_applicationConnected:', onAppChange);
      };
      // also stops waiting for the outstanding connectToApp reply
      const fail = (err: Error) => {
        stopListening();
        connectRequest.abort(err);
        reject(err);
      };
      this.messageHandler.prependListener('_rpc_applicationConnected:', onAppChange);
      // a lost connectToApp reply would otherwise leave this pending
      const timeoutHandler = setTimeout(() => {
        fail(new Error(`Application '${appIdKey}' did not reply to connectToApp within ${SELECT_APP_TIMEOUT_MS}ms`));
      }, SELECT_APP_TIMEOUT_MS);

      // do the actual connecting to the app
      void (async () => {
        try {
          const [connectedAppIdKey, pageDict] = await this.send(
            'connectToApp',
            {appIdKey},
            true,
            connectRequest.signal,
          );
          // sometimes the connect logic happens, but with an empty dictionary
          // which leads to the remote debugger getting disconnected, and into a loop
          if (util.isEmpty(pageDict)) {
            reject(new Error(EMPTY_PAGE_DICTIONARY_ERROR));
          } else {
            resolve([connectedAppIdKey, pageDict]);
          }
        } catch (err: any) {
          if (err !== connectRequest.signal.reason) {
            log.warn(`Unable to connect to the app: ${err.message}`);
          }
          reject(err);
        } finally {
          stopListening();
        }
      })();
    });
  }

  /**
   * Handles execution context creation events by storing the context ID.
   *
   * @param err - Error if one occurred, undefined otherwise.
   * @param context - The execution context information.
   */
  onExecutionContextCreated(err: Error | undefined, context: {id: number}): void {
    // { id: 2, isPageContext: true, name: '', frameId: '0.1' }
    // right now we have no way to map contexts to apps/pages
    // so just store
    this.contexts.push(context.id);
  }

  /**
   * Handles garbage collection events by logging them.
   * Garbage collection can affect operation timing.
   */
  onGarbageCollected(): void {
    // just want to log that this is happening, as it can affect operation
    log.debug(`Web Inspector garbage collected`);
  }

  /**
   * Handles script parsing events by logging script information.
   *
   * @param err - Error if one occurred, undefined otherwise.
   * @param scriptInfo - Information about the parsed script.
   */
  onScriptParsed(err: Error | undefined, scriptInfo: StringRecord): void {
    // { scriptId: '13', url: '', startLine: 0, startColumn: 0, endLine: 82, endColumn: 3 }
    log.debug(`Script parsed: ${JSON.stringify(scriptInfo)}`);
  }

  /**
   * Waits for a page to be initialized by acquiring locks on both the page
   * target lock and the page selection lock.
   *
   * @param appIdKey - The application identifier key.
   * @param pageIdKey - The page identifier key.
   * @throws Error if no targets are found for the application.
   */
  async waitForPage(appIdKey: AppIdKey, pageIdKey: PageIdKey): Promise<void> {
    const appTargetsMap = this.targets[appIdKey];
    if (!appTargetsMap) {
      throw new Error(`No targets found for app '${appIdKey}'`);
    }
    const lock = appTargetsMap.lock;
    const timer = new timing.Timer().start();
    await Promise.all([
      lock.acquire(String(pageIdKey), async () => await sleep(0)),
      this._pageSelectionLock.acquire(toPageSelectionKey(appIdKey, pageIdKey), async () => await sleep(0)),
    ]);
    const durationMs = timer.getDuration().asMilliSeconds;
    if (durationMs > 10) {
      log.debug(`Waited ${durationMs}ms until the page ${pageIdKey}@${appIdKey} is initialized`);
    }
  }

  /** Replaces overrides on current targets and retains the complete policy for future targets. */
  async setWebInspectorPageSettings(settings: WebInspectorPageSettings): Promise<void> {
    const next = toPageOverrides(settings);
    const {signal} = this.connectionController;
    await this.pageSettingsLock.acquire('settings', async () => {
      signal.throwIfAborted();
      await this.replacePageOverrides(next, signal);
    });
  }

  /** Called under the settings lock; publish the new policy only after every update succeeds. */
  private async replacePageOverrides(next: Map<string, PageOverride>, signal: AbortSignal): Promise<void> {
    const changes = new Map<string, PageOverride>();
    for (const key of new Set([...next.keys(), ...this.pageOverrides.keys()])) {
      const previous = this.pageOverrides.get(key);
      const override = next.get(key);
      if (previous?.value === override?.value) {
        continue;
      }
      if (override) {
        changes.set(key, override);
      } else if (previous) {
        changes.set(key, {...previous, value: undefined});
      }
    }
    const updated = new Map<string, {key: string; previous: PageOverride}[]>();
    try {
      await forEachPageTarget([...this.initializedPageTargets], async ([target, details]) => {
        const targetUpdates: {key: string; previous: PageOverride}[] = [];
        updated.set(target, targetUpdates);
        const targetChanges = new Map(changes);
        // Reconcile unresolved keys directly to the requested policy. Reapplying
        // a rejected old value first would prevent callers from clearing it.
        for (const [key, restore] of details.pendingRestores) {
          targetChanges.set(key, next.get(key) ?? {...restore, value: undefined});
        }
        for (const [key, override] of targetChanges) {
          const previous = details.pendingRestores.get(key) ??
            this.pageOverrides.get(key) ?? {...override, value: undefined};
          await this.applyPageOverride(target, override, signal);
          targetUpdates.push({key, previous});
          details.pendingRestores.delete(key);
        }
      });
      signal.throwIfAborted();
      this.pageOverrides = next;
    } catch (error) {
      // All in-flight target updates have settled before any rollback starts.
      await forEachPageTarget([...updated], async ([target, targetUpdates]) => {
        for (const {key, previous} of targetUpdates.reverse()) {
          try {
            await this.applyPageOverride(target, previous, signal);
          } catch (rollbackError) {
            if (!signal.aborted) {
              this.initializedPageTargets.get(target)?.pendingRestores.set(key, previous);
            }
            log.warn(`Cannot restore the previous page override: ${(rollbackError as Error).message}`);
          }
        }
      });
      throw error;
    }
  }

  private async applyPageOverride(key: string, override: PageOverride, signal: AbortSignal): Promise<void> {
    const target = this.initializedPageTargets.get(key);
    if (!target) {
      return;
    }
    try {
      // A replacement target initializes with the current policy itself. Do not
      // wait for its initialization while holding the settings lock.
      await this.sendPageOverride(target, override, signal);
    } catch (error: any) {
      signal.throwIfAborted();
      if (target.removed.signal.aborted && error === target.removed.signal.reason) {
        return;
      }
      if (isMissingAppError(error, target.appIdKey)) {
        this.removePageTargetsForApp(target.appIdKey);
      } else if (MISSING_TARGET_ERROR_PATTERN.test(error.message)) {
        this.removePageTarget(target.appIdKey, target.targetId);
      } else {
        if (error instanceof TimeoutError) {
          // Its final state is unknown; do not let this target block every later update.
          this.initializedPageTargets.delete(key);
        }
        throw error;
      }
    }
  }

  /** Cancel initialization/overrides and invalidate routing, preserving a committed replacement. */
  private removePageTarget(appIdKey: AppIdKey, targetId: TargetId): void {
    const key = toPageTargetKey(appIdKey, targetId);
    const target = this.pageTargets.get(key);
    this.pageTargets.delete(key);
    this.initializedPageTargets.delete(key);
    this._provisionedPages.delete(key);
    target?.removed.abort(new Error('Page settings target disappeared'));
    const mappings = this.targets[appIdKey];
    if (!mappings) {
      return;
    }
    const provisional = mappings.provisional;
    const replacement = provisional?.oldTargetId === targetId ? provisional.newTargetId : undefined;
    if (provisional?.oldTargetId === targetId || provisional?.newTargetId === targetId) {
      delete mappings.provisional;
    }
    for (const [page, mappedTarget] of Object.entries(mappings)) {
      if (mappedTarget === targetId) {
        if (replacement) {
          mappings[page] = replacement;
        } else {
          delete mappings[page];
        }
      }
    }
  }

  private removePageTargetsForApp(appIdKey: AppIdKey): void {
    for (const target of this.pageTargets.values()) {
      if (String(target.appIdKey) === String(appIdKey)) {
        this.removePageTarget(target.appIdKey, target.targetId);
      }
    }
    delete this.targets[appIdKey];
  }

  private assertPageSettingsConnection(signal: AbortSignal): void {
    signal.throwIfAborted();
    if (!this.isConnected) {
      throw new Error('Cannot apply page settings: Web Inspector is not connected');
    }
  }

  private async sendPageOverride(
    target: PageTarget,
    override: PageOverride,
    connectionSignal: AbortSignal,
  ): Promise<void> {
    this.assertPageSettingsConnection(connectionSignal);
    const response = await withRpcTimeout(
      (signal) =>
        this.sendToDevice(
          override.method,
          {
            appIdKey: target.appIdKey,
            pageIdKey: target.pageIdKey,
            targetId: target.targetId,
            ...override.params,
            ...(override.value === undefined ? {} : {value: override.value}),
          },
          true,
          signal,
        ),
      PAGE_OVERRIDE_TIMEOUT_MS,
      AbortSignal.any([connectionSignal, target.removed.signal]),
      override.method,
    );
    // Wrapped protocol errors remain normal results for existing RPC callers.
    // Only overrides require them to reject so unsupported settings and rollback work.
    if (response?.error) {
      const error = response.error;
      throw Object.assign(
        new Error(typeof error === 'string' ? error : error.message),
        typeof error === 'object' ? error : {},
      );
    }
    this.assertPageSettingsConnection(connectionSignal);
    target.removed.signal.throwIfAborted();
  }

  /**
   * Initializes a page by enabling various Web Inspector domains.
   * Can perform either simple or full initialization based on configuration.
   * Mimics the steps that Desktop Safari Develop tools uses to initialize
   * a Web Inspector session.
   *
   * @param target - Target lifetime captured before initialization starts.
   * @param signal - Combined connection and target cancellation signal.
   * @returns A promise that resolves to true if initialization succeeded, false otherwise.
   */
  private async _initializePage(target: PageTarget, signal: AbortSignal): Promise<boolean> {
    const {appIdKey, targetId} = target;
    if (!this.isConnected || signal.aborted) {
      return false;
    }
    const key = toPageTargetKey(appIdKey, targetId);
    let initialized = false;
    try {
      initialized = await this.initializePageWithSettings(target, signal);
      return initialized;
    } finally {
      if (!initialized && this.initializedPageTargets.get(key) === target) {
        this.initializedPageTargets.delete(key);
      }
    }
  }

  private async initializePageOverrides(target: PageTarget, signal: AbortSignal): Promise<void> {
    const {appIdKey, targetId} = target;
    // Registration and overrides share the update lock; lifetime is tracked before it.
    await this.pageSettingsLock.acquire('settings', async () => {
      this.assertPageSettingsConnection(signal);
      this.initializedPageTargets.set(toPageTargetKey(appIdKey, targetId), target);
      for (const [overrideKey, override] of this.pageOverrides) {
        try {
          await this.sendPageOverride(target, override, signal);
        } catch (error: any) {
          if (this.stopInitializingTarget(target, error, signal)) {
            throw error;
          }
          if (error instanceof TimeoutError) {
            // Its override state is unknown. Stop sending overrides to this target,
            // but still enable the core domains and finish the inspector handshake.
            this.initializedPageTargets.delete(toPageTargetKey(appIdKey, targetId));
            log.warn(`Cannot initialize page overrides: ${error.message}`);
            return;
          }
          // MethodNotFound and InvalidParams indicate an unavailable method or
          // unsupported setting/preference. Other failures must be repaired before
          // a later update can report success, even if the policy is unchanged.
          if (error.code !== -32601 && error.code !== -32602) {
            target.pendingRestores.set(overrideKey, override);
          }
          // An unavailable override must not prevent other overrides or target resume.
          log.warn(
            `Cannot apply ${override.method} ${JSON.stringify(override.params)} during initialization: ${error.message}`,
          );
        }
      }
    });
  }

  private async initializePageWithSettings(target: PageTarget, signal: AbortSignal): Promise<boolean> {
    const {appIdKey, pageIdKey, targetId} = target;
    const sendOpts: RemoteCommandOpts = {
      appIdKey,
      pageIdKey,
      targetId,
    };

    log.debug(`Initializing page '${pageIdKey}' for app '${appIdKey}'`);
    const timer = new timing.Timer().start();
    // Apply page overrides before Inspector.initialized and Target.resume, including
    // when navigation creates a provisional target.
    for (const command of [PAGE_INITIALIZATION_COMMANDS.inspectorEnable, PAGE_INITIALIZATION_COMMANDS.pageEnable]) {
      try {
        this.assertPageSettingsConnection(signal);
        await this.send(command, sendOpts, true, signal);
      } catch (error: any) {
        log.info(`Cannot enable domain '${command}' during initialization: ${error.message}`);
        if (this.stopInitializingTarget(target, error, signal)) {
          return false;
        }
      }
    }
    // This is an explicit initialization step, not a synthetic domain command.
    // Always register the target, including when the current policy is empty.
    try {
      await this.initializePageOverrides(target, signal);
    } catch (error: any) {
      log.warn(`Cannot initialize page overrides: ${error.message}`);
      return false;
    }
    // Keep both command sequences explicit; share execution and error handling.
    const domainsToOptsMap: Record<string, RemoteCommandOpts> = !this.fullPageInitialization
      ? {
          [PAGE_INITIALIZATION_COMMANDS.runtimeEnable]: sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.networkEnable]: sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.heapEnable]: sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.debuggerEnable]: sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.consoleEnable]: sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.inspectorInitialized]: sendOpts,
        }
      : {
          [PAGE_INITIALIZATION_COMMANDS.runtimeEnable]: sendOpts,

          'Page.getResourceTree': sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.networkEnable]: sendOpts,
          'Network.setResourceCachingDisabled': {
            disabled: false,
            ...sendOpts,
          },
          'DOMStorage.enable': sendOpts,
          'Database.enable': sendOpts,
          'IndexedDB.enable': sendOpts,
          'CSS.enable': sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.heapEnable]: sendOpts,
          'Memory.enable': sendOpts,
          'ApplicationCache.enable': sendOpts,
          'ApplicationCache.getFramesWithManifests': sendOpts,
          'Timeline.setInstruments': {
            instruments: ['Timeline', 'ScriptProfiler', 'CPU'],
            ...sendOpts,
          },
          'Timeline.setAutoCaptureEnabled': {
            enabled: false,
            ...sendOpts,
          },
          [PAGE_INITIALIZATION_COMMANDS.debuggerEnable]: sendOpts,
          'Debugger.setBreakpointsActive': {
            active: true,
            ...sendOpts,
          },
          'Debugger.setPauseOnExceptions': {
            state: 'none',
            ...sendOpts,
          },
          'Debugger.setPauseOnAssertions': {
            enabled: false,
            ...sendOpts,
          },
          'Debugger.setAsyncStackTraceDepth': {
            depth: 200,
            ...sendOpts,
          },
          'Debugger.setPauseForInternalScripts': {
            shouldPause: false,
            ...sendOpts,
          },
          'LayerTree.enable': sendOpts,
          'Worker.enable': sendOpts,
          'Canvas.enable': sendOpts,
          [PAGE_INITIALIZATION_COMMANDS.consoleEnable]: sendOpts,
          'DOM.getDocument': sendOpts,
          'Console.getLoggingChannels': sendOpts,

          [PAGE_INITIALIZATION_COMMANDS.inspectorInitialized]: sendOpts,
        };

    for (const [domain, opts] of Object.entries(domainsToOptsMap)) {
      try {
        this.assertPageSettingsConnection(signal);
        const res = await this.send(domain, opts, true, signal);
        if (domain === 'Console.getLoggingChannels') {
          for (const source of (res?.channels || []).map((entry: {source: any}) => entry.source)) {
            try {
              await this.send(
                'Console.setLoggingChannelLevel',
                Object.assign(
                  {
                    source,
                    level: 'verbose',
                  },
                  sendOpts,
                ),
                true,
                signal,
              );
            } catch (err: any) {
              log.info(`Cannot set logging channel level for '${source}': ${err.message}`);
              if (this.stopInitializingTarget(target, err, signal)) {
                return false;
              }
            }
          }
        }
      } catch (err: any) {
        log.info(`Cannot enable domain '${domain}' during initialization: ${err.message}`);
        if (this.stopInitializingTarget(target, err, signal)) {
          return false;
        }
      }
    }
    log.debug(
      `${this.fullPageInitialization ? 'Full' : 'Simple'} initialization of page '${pageIdKey}' for app '${appIdKey}' completed ` +
        `in ${timer.getDuration().asMilliSeconds}ms`,
    );
    return !signal.aborted;
  }

  private stopInitializingTarget(target: PageTarget, error: Error, signal: AbortSignal): boolean {
    if (signal.aborted) {
      return true;
    }
    if (isMissingAppError(error, target.appIdKey)) {
      this.removePageTargetsForApp(target.appIdKey);
      return true;
    }
    if (MISSING_TARGET_ERROR_PATTERN.test(error.message)) {
      this.removePageTarget(target.appIdKey, target.targetId);
      return true;
    }
    return false;
  }

  private async resumeInitializedTarget({
    target,
    isPaused,
    signal,
    connectionSignal,
  }: PageInitialization): Promise<void> {
    let reason: string | undefined;
    if (connectionSignal.aborted) {
      reason = 'connection disconnected';
    } else if (signal.aborted) {
      reason = 'target disappeared';
    } else if (!isPaused) {
      reason = 'target is not paused';
    }
    if (reason) {
      log.debug(`Not resuming target ${target.targetId}@${target.appIdKey}: ${reason}`);
      return;
    }
    const {appIdKey, pageIdKey, targetId} = target;
    try {
      await this.send(
        'Target.resume',
        {
          appIdKey,
          pageIdKey,
          targetId,
        },
        true,
        signal,
      );
      log.debug(`Successfully resumed the target ${targetId}@${appIdKey}`);
    } catch (e: any) {
      log.warn(`Could not resume the target ${targetId}@${appIdKey}: ${e.message}`);
    }
  }

  /**
   * Waits for a page to be ready by periodically checking the document readyState.
   * Uses the provided readiness detector to determine when the page is ready.
   *
   * @param target - The target being initialized.
   * @param signal - Combined connection and target cancellation signal.
   * @param pageReadinessDetector - The detector for determining page readiness.
   */
  private async _waitForPageReadiness(
    {appIdKey, pageIdKey, targetId}: PageTarget,
    signal: AbortSignal,
    pageReadinessDetector?: PageReadinessDetector,
  ): Promise<void> {
    signal.throwIfAborted();
    if (!pageReadinessDetector) {
      return;
    }

    log.debug(`Waiting up to ${pageReadinessDetector.timeoutMs}ms for page readiness`);
    const timer = new timing.Timer().start();
    while (pageReadinessDetector.timeoutMs - timer.getDuration().asMilliSeconds > 0) {
      signal.throwIfAborted();
      let readyState: string;
      try {
        const commandTimeoutMs = Math.max(
          100,
          Math.trunc((pageReadinessDetector.timeoutMs - timer.getDuration().asMilliSeconds) * 0.8),
        );
        const rawResult = await withRpcTimeout(
          (requestSignal) =>
            this.send(
              'Runtime.evaluate',
              {
                expression: 'document.readyState;',
                returnByValue: true,
                appIdKey,
                pageIdKey,
                targetId,
              },
              true,
              requestSignal,
            ),
          commandTimeoutMs,
          signal,
          'Runtime.evaluate',
        );
        readyState = convertJavascriptEvaluationResult(rawResult);
      } catch (e: any) {
        signal.throwIfAborted();
        log.debug(`Cannot determine page readiness: ${e.message}`);
        continue;
      }
      signal.throwIfAborted();
      if (pageReadinessDetector.readinessDetector(readyState)) {
        log.info(`Page '${pageIdKey}' for app '${appIdKey}' is ready after ${timer.getDuration().asMilliSeconds}ms`);
        return;
      }
      await delay(100, undefined, {signal});
    }
    log.warn(
      `Page '${pageIdKey}' for app '${appIdKey}' is not ready after ` +
        `${timer.getDuration().asMilliSeconds}ms. Continuing anyway`,
    );
  }

  /**
   * Gets the pending target details if there is a pending request for the given app.
   * Filters out non-page target types (e.g., 'frame').
   *
   * @param appId - The application identifier key.
   * @param targetInfo - Information about the target.
   * @returns The pending page target details if there's a match, undefined otherwise.
   */
  private _getPendingPageTargetDetails(appId: AppIdKey, targetInfo: TargetInfo): PendingPageTargetDetails | undefined {
    const logInfo = (message: string): undefined => {
      log.info(`Skipping 'Target.targetCreated' event ${message} for app '${appId}': ${JSON.stringify(targetInfo)}`);
      return undefined;
    };
    if (!this._pendingTargetNotification) {
      return logInfo('with no pending request');
    }
    if (targetInfo.type !== 'page') {
      // TODO: We'll need to handle 'frame' type for several domains.
      // Target, Runtime, Debugger and Console should ignore this target for now.
      // https://github.com/WebKit/WebKit/commit/06f8ad1a5a66f9ffaa33696a5b9fba4f4c65070b#diff-42db8526b5e72dc714b9561e283ef57fbbc3000576a36839ad03df52b5e54667
      // https://github.com/appium/appium/issues/21705
      return logInfo(`with type '${targetInfo.type}'`);
    }

    return this._pendingTargetNotification.appIdKey === appId
      ? {...this._pendingTargetNotification}
      : logInfo('with different app id');
  }
}

/**
 * Converts a raw remote command into the form sent over the wire. Socket data is serialized, and
 * gets the wrapper message id when it has no id of its own.
 */
function toFinalCommand(
  cmd: RawRemoteCommand,
  wrapperMsgId: number,
): {finalCommand: RemoteCommand; hasSocketData: boolean; wrapped: boolean} {
  const finalCommandArgs = {...cmd.__argument};
  delete finalCommandArgs.WIRSocketDataKey;
  const finalCommand: RemoteCommand = {
    __argument: finalCommandArgs as any,
    __selector: cmd.__selector,
  };
  const socketData = cmd.__argument?.WIRSocketDataKey;
  if (!util.isPlainObject(socketData)) {
    return {finalCommand, hasSocketData: false, wrapped: false};
  }
  const wrapped = !Number.isInteger((socketData as StringRecord).id);
  if (wrapped) {
    // ! This must be a number
    (socketData as StringRecord).id = wrapperMsgId;
  }
  finalCommand.__argument.WIRSocketDataKey = Buffer.from(JSON.stringify(socketData));
  return {finalCommand, hasSocketData: true, wrapped};
}

type Settle = (value: any) => void;
type ErrorListener = (err: Error | null) => void;
type SelectorReplyListener = (err: Error | null, ...args: any[]) => void;
type DataReplyListener = (err: Error | null, value: any) => void;

/** Logs an error for a command that is not waited for, most likely a protocol change. */
function createLateErrorListener(msgId: number, reject: Settle): ErrorListener {
  return (err) => {
    if (err) {
      log.error(
        `Received error from send that is not being waited for (id: ${msgId}): ` +
          util.truncateString(JSON.stringify(err), DATA_LOG_LENGTH),
      );
      reject(err);
    }
  };
}

function createSelectorReplyListener(msgId: number, resolve: Settle, reject: Settle): SelectorReplyListener {
  return (err, ...args) => {
    if (err) {
      return reject(err);
    }
    log.debug(
      `Received response from send (id: ${msgId}): '${util.truncateString(JSON.stringify(args), DATA_LOG_LENGTH)}'`,
    );
    resolve(args);
  };
}

function createDataReplyListener(msgId: number, resolve: Settle, reject: Settle): DataReplyListener {
  return (err, value) => {
    if (err) {
      return reject(
        Object.assign(new Error(`Remote debugger error with code '${(err as any).code}': ${err.message}`), {
          code: (err as any).code,
        }),
      );
    }
    log.debug(
      `Received data response from send (id: ${msgId}): '${util.truncateString(JSON.stringify(value), DATA_LOG_LENGTH)}'`,
    );
    resolve(value);
  };
}

/**
 * Creates a unique key for page selection based on app and page IDs.
 *
 * @param appIdKey - The application identifier key.
 * @param pageIdKey - The page identifier key.
 * @returns A string key combining both identifiers.
 */
function toPageSelectionKey(appIdKey: AppIdKey, pageIdKey: PageIdKey): string {
  return `${appIdKey}:${pageIdKey}`;
}

/** Use the same normalized key for registration, destruction and failed initialization. */
function toPageTargetKey(appIdKey: AppIdKey, targetId: TargetId): string {
  return JSON.stringify([String(appIdKey), targetId]);
}

/** Recognize only complete missing-app responses, not unrelated application errors. */
function isMissingAppError(error: unknown, appIdKey: AppIdKey): boolean {
  const errorMessage = (error as {message?: unknown} | null)?.message;
  if (typeof errorMessage !== 'string') {
    return false;
  }
  const message = errorMessage.replace(/^Remote debugger error with code '-?\d+': /, '');
  if (/^app not found\.?$/i.test(message)) {
    return true;
  }
  const match = /^Application PID:(\d+) does not exist\.?$/i.exec(message);
  return !!match && match[1] === String(appIdKey).replace(/^PID:/i, '');
}

/** Stop scheduling on failure, but drain every started task before rejecting. */
async function forEachPageTarget<T>(targets: T[], action: (target: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: {error: unknown} | undefined;
  const worker = async () => {
    while (!failure && next < targets.length) {
      const target = targets[next++];
      try {
        await action(target);
      } catch (error) {
        failure ??= {error};
      }
    }
  };
  await Promise.all(Array.from({length: Math.min(PAGE_OVERRIDE_TARGET_CONCURRENCY, targets.length)}, worker));
  if (failure) {
    throw failure.error;
  }
}

/** Bound the RPC itself so a deadline also removes its pending response listeners. */
async function withRpcTimeout<T>(
  action: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
  command: string,
): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new TimeoutError(`${command} timed out after ${timeoutMs}ms`)),
    timeoutMs,
  );
  try {
    return await action(AbortSignal.any([signal, deadline.signal]));
  } finally {
    clearTimeout(timer);
  }
}

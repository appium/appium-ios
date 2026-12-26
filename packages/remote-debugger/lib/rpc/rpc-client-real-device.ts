import {util} from '@appium/support';
import type {StringRecord} from '@appium/types';
import type {WebInspectorService} from 'appium-ios-remotexpc';

import {log} from '../logger.js';
import type {RemoteCommand, RemoteDebuggerTransport, RpcClientOptions} from '../types.js';
import {runInBackground} from '../utils/index.js';
import {RpcClient} from './rpc-client.js';

const LISTENER_STOP_TIMEOUT_MS = 5000;

/**
 * Options specific to RpcClientRealDevice.
 */
export interface RpcClientRealDeviceOptions extends RpcClientOptions {
  /** The device UDID (required for the RemoteXPC connection) */
  udid: string;
  /** Tunnel (default) or lockdown over usbmux; chosen by the caller */
  transport?: RemoteDebuggerTransport;
}

/**
 * Interface for WebInspector message structure from the service.
 */
interface WebInspectorMessage {
  __selector: string;
  __argument: StringRecord;
}

/**
 * RPC client implementation for real devices, built on appium-ios-remotexpc.
 * By default it uses the `com.apple.webinspector.shim.remote` service through the
 * RemoteXPC tunnel; the caller may choose the `usbmux` transport instead (classic
 * lockdown Web Inspector, a temporary fallback when no tunnel is running).
 * No platform version is enforced here: remotexpc reports what the device cannot serve.
 */
export class RpcClientRealDevice extends RpcClient {
  protected webInspectorService?: WebInspectorService;
  protected messageListenerTask?: Promise<void>;
  protected isListening: boolean = false;
  protected readonly transport?: RemoteDebuggerTransport;

  /** Narrows the options type so that `udid` is required. */
  constructor(opts: RpcClientRealDeviceOptions) {
    super(opts);
    this.transport = opts.transport;
  }

  /**
   * Connects to the WebInspector service on a real device.
   * Uses the RemoteXPC tunnel (`com.apple.webinspector.shim.remote`) unless the caller asked
   * for the temporary usbmux fallback (classic lockdown `com.apple.webinspector`).
   */
  override async connect(): Promise<void> {
    if (this.isConnected) {
      return;
    }
    if (this.webInspectorService) {
      // left over from a connection that was lost
      await this.releaseService();
    }
    log.debug(`Connecting to WebInspector service for device ${this.udid} via ${this.transport ?? 'tunnel'}`);

    let service: WebInspectorService | undefined;
    try {
      service = await this.startService();
      // the service connects lazily: do it now so that failures are reported by connect()
      await service.connect();
    } catch (err: unknown) {
      await service?.close().catch(() => {});
      // keep the original error (e.g. `code === 'ERR_TUNNEL_AVAILABILITY'`) intact for callers
      if (err instanceof Error) {
        err.message = `Failed to start the WebInspector service for device ${this.udid}: ${err.message}`;
      }
      throw err;
    }
    this.webInspectorService = service;

    this.startMessageListener();
    this.isConnected = true;
    log.debug('Successfully connected to WebInspector service');
  }

  /**
   * Starts the service through remotexpc. Loaded lazily so that simulator-only
   * sessions never load it.
   */
  protected async startService(): Promise<WebInspectorService> {
    const {Services} = await import('appium-ios-remotexpc');
    return await Services.startWebInspectorService(this.udid, {transport: this.transport});
  }

  /**
   * Disconnects from the WebInspector service.
   * Closes the service connection and cleans up resources.
   */
  override async disconnect(): Promise<void> {
    const service = this.webInspectorService;
    if (!this.isConnected && !service) {
      return;
    }

    log.debug('Disconnecting from WebInspector service');
    await super.disconnect();
    await this.releaseService();
    log.debug('Disconnected from WebInspector service');
  }

  /**
   * Stops listening and closes the current service, if any, and waits for the listener to finish.
   */
  private async releaseService(): Promise<void> {
    const service = this.webInspectorService;
    // Detach first so a stale listener cannot affect a later reconnect
    const listenerTask = this.messageListenerTask;
    this.webInspectorService = undefined;
    this.messageListenerTask = undefined;
    this.isListening = false;
    this.isConnected = false;

    if (service) {
      try {
        await service.stopListeningAsync();
      } catch (err: any) {
        log.warn('Error while stopping message listener', err);
      }
      try {
        await service.close();
      } catch (err: any) {
        log.warn('Error while closing the WebInspector service', err);
      }
    }

    if (listenerTask) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, LISTENER_STOP_TIMEOUT_MS);
      });
      try {
        await Promise.race([listenerTask, timeout]);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Sends a command message to the WebInspector service.
   * Translates the RemoteCommand format to the service format.
   *
   * @param cmd - The command to send to the device.
   */
  override async sendMessage(cmd: RemoteCommand): Promise<void> {
    if (!this.webInspectorService || !this.isConnected) {
      throw new Error('WebInspector service is not connected. Was the connection lost?');
    }

    const selector = cmd.__selector;
    const args = this.translateArguments(cmd.__argument);

    log.debug(`Sending message: ${selector}`);
    if (this.logAllCommunication) {
      log.debug(
        `Sent message to Web Inspector:\n${util.jsonStringify({__selector: selector, __argument: args}, null)}`,
      );
    }
    await this.webInspectorService.sendMessage(selector, args);
  }

  /**
   * Receives data from the WebInspector service and handles it.
   * This method is called by the message listener when a message is received.
   *
   * @param data - The data received from the service.
   */
  override async receive(data: any): Promise<void> {
    if (this.isConnected && data) {
      if (this.logAllCommunication) {
        log.debug(`Received message from Web Inspector:\n${util.jsonStringify(data, null)}`);
      }
      await this.messageHandler.handleMessage(data);
    }
  }

  protected override abortConnection(err: Error): void {
    super.abortConnection(err);
    // detaches the inspector; disconnect() or connect() release the service through the regular path
    const service = this.webInspectorService;
    if (service) {
      runInBackground(service.close(), (e: Error) => log.warn(`Cannot close the WebInspector service: ${e.message}`));
    }
  }

  /**
   * Starts the background message listener that receives messages from
   * the WebInspector service and forwards them to the message handler.
   */
  private startMessageListener(): void {
    if (this.isListening || !this.webInspectorService) {
      return;
    }

    this.isListening = true;
    const service = this.webInspectorService;

    this.messageListenerTask = (async () => {
      let streamError: Error | undefined;
      try {
        for await (const message of service.listenMessage()) {
          if (this.webInspectorService !== service) {
            break;
          }
          try {
            await this.receive(this.convertMessage(message as unknown as WebInspectorMessage));
          } catch (err: any) {
            // a single bad message must not stop the listener
            log.error(`Cannot handle Web Inspector message: ${err.message}`);
          }
        }
      } catch (err: any) {
        if (this.webInspectorService === service) {
          log.error('Error in message listener', err);
          streamError = err instanceof Error ? err : new Error(String(err));
        }
      } finally {
        // the stream ended on its own: flag the client as disconnected instead of letting commands time out.
        // The service is kept so that disconnect()/connect() release it through the regular path.
        if (this.webInspectorService === service) {
          log.warn('The WebInspector message stream has ended');
          this.isListening = false;
          this.failConnection(streamError);
        }
      }
    })();
  }

  /**
   * Converts a message from the WebInspector service format to the format
   * expected by the message handler.
   *
   * @param message - The message from the service.
   * @returns The converted message in the expected format.
   */
  private convertMessage(message: WebInspectorMessage): StringRecord {
    const converted: StringRecord = {
      __selector: message.__selector,
    };

    // Convert buffer data to strings where necessary
    if (util.isPlainObject(message.__argument)) {
      const args = {...message.__argument};

      // WIRMessageDataKey stays binary, since it may hold a chunk
      for (const key of ['WIRSocketDataKey', 'WIRDestinationKey']) {
        if (args[key] !== undefined && Buffer.isBuffer(args[key])) {
          args[key] = (args[key] as Buffer).toString('utf8');
        }
      }
      converted.__argument = args;
    }

    return converted;
  }

  /**
   * Translates command arguments from the RemoteCommand format to the
   * format expected by the WebInspector service.
   *
   * @param args - The arguments from the RemoteCommand.
   * @returns The translated arguments for the service.
   */
  private translateArguments(args: any): StringRecord {
    if (!util.isPlainObject(args)) {
      return {};
    }

    const translated: StringRecord = {...args};

    // Remove the connection identifier key as it will be added by the service
    delete translated.WIRConnectionIdentifierKey;

    return translated;
  }
}

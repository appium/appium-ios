import net from 'node:net';

import {util} from '@appium/support';

import {log} from '../logger.js';
import type {RpcClientOptions, RpcClientSimulatorOptions, RemoteCommand} from '../types.js';
import {runInBackground} from '../utils/index.js';
import {RpcClient} from './rpc-client.js';
import {
  WebInspectorFrameDecoder,
  WebInspectorFrameError,
  encodeWebInspectorFrame,
  logHexDump,
} from './web-inspector-framing.js';

/**
 * RPC client implementation for iOS simulators.
 * Extends RpcClient to provide simulator-specific connection handling
 * via TCP sockets or Unix domain sockets.
 */
export class RpcClientSimulator extends RpcClient {
  protected readonly host?: string;
  protected port?: number;
  protected readonly messageProxy?: any;
  protected socket: net.Socket | null;
  protected readonly socketPath?: string;
  protected decoder?: WebInspectorFrameDecoder;

  /**
   * @param opts - Options for configuring the RPC client, including
   *                simulator-specific options like socketPath, host, and port.
   */
  constructor(opts: RpcClientOptions & RpcClientSimulatorOptions = {}) {
    super(opts);

    const {socketPath, host = '::1', port, messageProxy} = opts;

    // host/port config for TCP communication, socketPath for unix domain sockets
    this.host = host;
    this.port = port;
    this.messageProxy = messageProxy;

    this.socket = null;
    this.socketPath = socketPath;
  }

  /**
   * Connects to the Web Inspector service on an iOS simulator.
   * Supports both Unix domain sockets and TCP connections, with optional proxy support.
   */
  override async connect(): Promise<void> {
    // create socket and handle its messages
    if (this.socketPath) {
      if (this.messageProxy) {
        // unix domain socket via proxy
        log.debug(`Connecting to remote debugger via proxy through unix domain socket: '${this.messageProxy}'`);
        this.socket = net.connect(this.messageProxy);
        const proxySocket = this.socket;

        // Forward the actual socketPath to the proxy
        proxySocket.once('connect', () => {
          log.debug(`Forwarding the actual web inspector socket to the proxy: '${this.socketPath}'`);
          if (this.socket === proxySocket) {
            proxySocket.write(
              JSON.stringify({
                socketPath: this.socketPath,
              }),
            );
          }
        });
      } else {
        // unix domain socket
        log.debug(`Connecting to remote debugger through unix domain socket: '${this.socketPath}'`);
        this.socket = net.connect(this.socketPath);
      }
    } else {
      if (this.messageProxy) {
        // connect to the proxy instead of the remote debugger directly
        this.port = this.messageProxy;
      }

      // tcp socket
      log.debug(
        `Connecting to remote debugger ${this.messageProxy ? 'via proxy ' : ''}through TCP: ${this.host}:${this.port}`,
      );
      this.socket = new net.Socket();
      if (this.port && this.host) {
        this.socket.connect(this.port, this.host);
      } else {
        throw new Error('Both port and host must be defined for TCP connection');
      }
    }

    const socket = this.socket;
    socket.setNoDelay(true);
    socket.setKeepAlive(true);
    let socketError: Error | undefined;
    socket.on('close', () => {
      if (this.socket !== socket) {
        return;
      }
      if (this.isConnected) {
        log.debug('Debugger socket disconnected');
      }
      this.socket = null;
      this.failConnection(socketError);
    });
    socket.on('end', () => {
      if (this.socket === socket) {
        log.debug('Debugger socket ended');
        // Peer cannot send replies after EOF; destroy immediately so buffered writes cannot delay 'close'.
        socket.destroy();
      }
    });
    const decoder = (this.decoder = new WebInspectorFrameDecoder(this.webInspectorMaxFrameLength));
    socket.on('data', (chunk: Buffer) => {
      if (this.socket !== socket) {
        return;
      }
      if (this.logAllCommunicationHexDump) {
        logHexDump('received', chunk);
      }
      let messages: any[];
      let decodeError: Error | undefined;
      try {
        messages = decoder.push(chunk);
      } catch (err: any) {
        // still deliver whatever was decoded before the failure
        decodeError = err;
        messages = err instanceof WebInspectorFrameError ? err.decoded : [];
      }
      for (const message of messages) {
        if (this.logAllCommunication) {
          log.debug(`Received message from Web Inspector:\n${util.jsonStringify(message, null)}`);
        }
        runInBackground(this.receive(message), (e: Error) =>
          log.error(`Cannot handle Web Inspector message: ${e.message}`),
        );
      }
      if (decodeError) {
        log.error(`Cannot decode Web Inspector data: ${decodeError.message}`);
        // 'close' fires on a later tick; mark the client as disconnected right away
        this.failConnection(decodeError);
        socket.destroy();
      }
    });

    // connect the socket
    return await new Promise<void>((resolve, reject) => {
      // only resolve this function when we are actually connected
      if (!this.socket) {
        return reject(new Error('RPC socket is not connected. Please contact developers'));
      }
      socket.on('connect', () => {
        if (this.socket !== socket) {
          reject(new Error('Web Inspector connection was superseded'));
          return;
        }
        log.debug(`Debugger socket connected`);
        this.isConnected = true;

        resolve();
      });
      socket.on('error', (err) => {
        if (this.socket === socket) {
          socketError ??= err;
          if (this.isConnected) {
            log.error(`Socket error: ${err.message}`);
            this.failConnection(err);
          }
        }

        // the connection was refused, so reject the connect promise
        reject(err);
      });
    });
  }

  /**
   * Disconnects from the Web Inspector service on the simulator.
   * Closes the socket, and cleans up resources.
   */
  override async disconnect(): Promise<void> {
    const socket = this.socket;
    if (!this.isConnected && !socket) {
      return;
    }

    log.debug('Disconnecting from remote debugger');
    // Detach before awaiting so delayed callbacks cannot touch a replacement socket.
    this.socket = null;
    this.decoder = undefined;
    await super.disconnect();
    socket?.destroy();
  }

  /**
   * Sends a command message to the Web Inspector service via the socket.
   * Handles socket errors and ensures the socket is available before sending.
   *
   * @param cmd - The command to send to the simulator.
   */
  override async sendMessage(cmd: RemoteCommand): Promise<void> {
    let onSocketError: ((err: Error) => void) | undefined;

    return await new Promise<void>((resolve, reject) => {
      // handle socket problems
      onSocketError = (err: Error) => {
        log.error(`Socket error: ${err.message}`);

        // the connection was refused, so reject the connect promise
        reject(err);
      };

      if (!this.socket || this.socket.destroyed) {
        return reject(
          new Error('The RPC client is not connected. Have you called `connect()` before sending a message?'),
        );
      }
      this.socket.on('error', onSocketError);
      try {
        const frame = encodeWebInspectorFrame(cmd);
        if (this.logAllCommunication) {
          log.debug(`Sent message to Web Inspector:\n${util.jsonStringify(cmd, null)}`);
        }
        if (this.logAllCommunicationHexDump) {
          logHexDump('sent', frame);
        }
        this.socket.write(frame);
        resolve();
      } catch (err) {
        reject(err);
      }
    }).finally(() => {
      // remove this listener, so we don't exhaust the system
      if (this.socket && onSocketError) {
        this.socket.removeListener('error', onSocketError);
      }
    });
  }

  protected override abortConnection(err: Error): void {
    super.abortConnection(err);
    this.socket?.destroy();
  }

  /**
   * Receives data from the Web Inspector service and handles it.
   * Converts Buffer data to strings for certain message keys. `WIRMessageDataKey` stays
   * binary, since it may hold a chunk.
   *
   * @param data - The data received from the service.
   */
  override async receive(data: any): Promise<void> {
    if (!this.isConnected || !data) {
      return;
    }

    for (const key of ['WIRDestinationKey', 'WIRSocketDataKey']) {
      if (data[key] !== undefined) {
        data[key] = data[key].toString('utf8');
      }
    }
    await this.messageHandler.handleMessage(data);
  }
}

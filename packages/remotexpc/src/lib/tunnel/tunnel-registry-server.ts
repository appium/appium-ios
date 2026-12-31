import * as http from 'node:http';

import {BaseItem, strongbox} from '@appium/strongbox';

import {TUNNEL_CONTAINER_NAME} from '../../constants.js';
import {formatError} from '../format-error.js';
import {getLogger} from '../logger.js';
import type {TunnelRegistry, TunnelRegistryEntry} from '../types.js';
import {MAX_TUNNEL_REGISTRY_WAIT_MS, TUNNEL_REGISTRY_API_BASE_PATH, TUNNEL_REGISTRY_HOST} from './constants.js';
import {isTunnelEntryReady} from './tunnel-availability.js';
import {TunnelReadinessCoordinator, TunnelReadinessTimeoutError} from './tunnel-readiness.js';
import {type RouteRecord, createRouteDispatcher, getRequestPathname} from './tunnel-registry-routes.js';

// Constants
export const DEFAULT_TUNNEL_REGISTRY_PORT = 42314;

/** Path segments that must not bind to `:udid` (reserved static routes). */
const RESERVED_TUNNEL_UDID_SEGMENTS = new Set(['metadata']);

export interface TunnelRegistryServerOptions {
  readiness?: TunnelReadinessCoordinator;
  /**
   * Discover the RSD catalog and return an updated entry. Required for POST refresh-services.
   * The server publishes the result only if the original entry and endpoint are still
   * current. When refreshes overlap, the first successful write wins. If the entry
   * changed during discovery, the server returns the current ready entry or 404, even
   * if discovery failed. A failure for a tunnel that is still current returns 500.
   */
  refreshServices?: (udid: string, entry: TunnelRegistryEntry) => Promise<TunnelRegistryEntry>;
}

// Logger instance
const log = getLogger('TunnelRegistryServer');

/**
 * Tunnel Registry Server - provides API endpoints for tunnel registry operations
 */
export class TunnelRegistryServer {
  private server?: http.Server;
  public port: number;
  public tunnelsInfo?: TunnelRegistry;
  private registry: TunnelRegistry = {
    tunnels: {},
    metadata: {
      lastUpdated: new Date().toISOString(),
      totalTunnels: 0,
      activeTunnels: 0,
    },
  };

  /**
   * Create a new TunnelRegistryServer
   * @param tunnelsInfo - Registry data object
   * @param port - Port to listen on
   */
  private readonly dispatchRoute = createRouteDispatcher(this.tunnelRegistryRouteTable());

  private readonly readiness: TunnelReadinessCoordinator;
  private readonly refreshServices?: TunnelRegistryServerOptions['refreshServices'];

  constructor(tunnelsInfo: TunnelRegistry | undefined, port: number, options: TunnelRegistryServerOptions = {}) {
    this.port = port;
    this.tunnelsInfo = tunnelsInfo;
    this.readiness = options.readiness ?? new TunnelReadinessCoordinator();
    this.refreshServices = options.refreshServices;
  }

  /** Live registry object (mutated in place by tunnel-creation). */
  getRegistry(): TunnelRegistry {
    return this.registry;
  }

  /** Store a tunnel entry and unblock long polls only if its service catalog is ready. */
  upsertReadyEntry(udid: string, entry: TunnelRegistryEntry): void {
    const stored = {...entry, lastUpdated: Date.now()};
    this.registry.tunnels[udid] = stored;
    if (isTunnelEntryReady(stored)) {
      this.readiness.resolveReady(udid, stored);
    }
  }

  /** Drop the old endpoint while allowing long polls to wait for a replacement. */
  removeTunnelEntry(udid: string): void {
    delete this.registry.tunnels[udid];
  }

  /**
   * @deprecated This method used to end active long polls early. It now has no effect,
   * so each request keeps its original deadline.
   * Publish the discovered catalog with {@link upsertReadyEntry}.
   */
  markTunnelPending(_udid: string): void {}

  /**
   * Get tunnels from registry
   */
  private get tunnels(): Record<string, TunnelRegistryEntry> {
    return this.registry.tunnels;
  }

  /**
   * Get auto-calculated metadata
   */
  private get metadata(): TunnelRegistry['metadata'] {
    const tunnelCount = Object.keys(this.tunnels).length;
    return {
      lastUpdated: new Date().toISOString(),
      totalTunnels: tunnelCount,
      activeTunnels: tunnelCount, // Assuming all tunnels are active
    };
  }

  /**
   * Get a complete registry with tunnels and metadata
   */
  private get fullRegistry(): TunnelRegistry {
    return {
      tunnels: this.tunnels,
      metadata: this.metadata,
    };
  }

  /**
   * Start the server
   */
  async start(): Promise<void> {
    try {
      // Load the registry first
      await this.loadRegistry();

      // Create HTTP server with request handler
      this.server = http.createServer(async (req, res) => {
        await this.handleRequest(req, res);
      });

      // Start listening on localhost only: the API exposes unauthenticated
      // writes (PUT /:udid), so binding all interfaces would let any LAN host
      // overwrite tunnel address/port entries.
      await new Promise<void>((resolve, reject) => {
        this.server?.listen(this.port, TUNNEL_REGISTRY_HOST, () => {
          log.info(`Tunnel Registry Server started on ${TUNNEL_REGISTRY_HOST}:${this.port}`);
          log.info(`API available at http://localhost:${this.port}${TUNNEL_REGISTRY_API_BASE_PATH}`);
          resolve();
        });

        // Handle server errors
        this.server?.on('error', (error) => {
          log.error(`Server error: ${error}`);
          reject(error);
        });
      });
    } catch (error) {
      log.error(`Failed to start server: ${formatError(error)}`);
      throw error;
    }
  }

  /**
   * Stop the server. Active long polls get 408 right away, so they do not delay the shutdown.
   */
  async stop(): Promise<void> {
    if (!this.server) {
      log.warn('Server not running');
      return;
    }

    try {
      await new Promise<void>((resolve, reject) => {
        this.server?.close((error?: Error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
        this.readiness.cancelAll();
      });
      log.info('Tunnel Registry Server stopped');
    } catch (error) {
      log.error(`Error stopping server: ${formatError(error)}`);
      throw error;
    }
  }

  /**
   * Main request handler
   */
  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method || 'GET';
    const pathname = getRequestPathname(req);

    log.debug(`${method} ${pathname}`);

    try {
      const handled = await this.dispatchRoute(req, res);
      if (!handled) {
        sendJSON(res, 404, {error: 'Not found'});
      }
    } catch (error) {
      log.error(`Request handling error: ${formatError(error)}`);
      sendJSON(res, 500, {
        error: 'Internal server error',
      });
    }
  }

  /**
   * Handler for getting all tunnels
   */
  private async getAllTunnels(res: http.ServerResponse): Promise<void> {
    try {
      await this.loadRegistry();
      sendJSON(res, 200, this.fullRegistry);
    } catch (error) {
      log.error(`Error getting all tunnels: ${formatError(error)}`);
      sendJSON(res, 500, {
        error: 'Failed to get tunnels',
      });
    }
  }

  /**
   * Handler for GET /remotexpc/tunnels/metadata
   */
  private async getRegistryMetadata(res: http.ServerResponse): Promise<void> {
    try {
      await this.loadRegistry();
      sendJSON(res, 200, this.metadata);
    } catch (error) {
      log.error(`Error getting registry metadata: ${formatError(error)}`);
      sendJSON(res, 500, {
        error: 'Failed to get registry metadata',
      });
    }
  }

  /**
   * Handler for getting a tunnel by UDID (optional ?waitMs= long-poll). A long poll that arrives
   * while the server is stopping gets 408 right away. A 408 also closes the connection, because an
   * idle one would keep {@link stop} waiting.
   */
  private async getTunnelByUdid(req: http.IncomingMessage, res: http.ServerResponse, udid: string): Promise<void> {
    try {
      await this.loadRegistry();
      const waitMs = parseWaitMsQuery(req);
      if (waitMs === null) {
        sendJSON(res, 400, {error: 'Invalid waitMs query parameter'});
        return;
      }

      const tunnel = this.tunnels[udid];
      if (tunnel && isTunnelEntryReady(tunnel)) {
        sendJSON(res, 200, tunnel);
        return;
      }

      if (waitMs <= 0) {
        sendJSON(res, 404, {
          error: `Tunnel not found for UDID: ${udid}`,
        });
        return;
      }

      if (!this.server?.listening) {
        throw new TunnelReadinessTimeoutError();
      }

      const ready = await this.readiness.waitForReady(udid, waitMs);
      sendJSON(res, 200, ready);
    } catch (error) {
      if (error instanceof TunnelReadinessTimeoutError) {
        res.setHeader('Connection', 'close');
        sendJSON(res, 408, {status: 'NOT_READY'});
        return;
      }
      log.error(`Error getting tunnel by UDID: ${formatError(error)}`);
      sendJSON(res, 500, {
        error: 'Failed to get tunnel',
      });
    }
  }

  /**
   * Handler for refreshing the service catalog of a tunnel. The outcome of a lookup, success
   * or failure, only counts while the tunnel it was started for is still current.
   */
  private async refreshTunnelServices(res: http.ServerResponse, udid: string): Promise<void> {
    try {
      await this.loadRegistry();
      const entry = this.tunnels[udid];
      if (!entry) {
        sendJSON(res, 404, {
          error: `Tunnel not found for UDID: ${udid}`,
        });
        return;
      }

      if (!this.refreshServices) {
        sendJSON(res, 503, {
          error: 'Service catalog refresh is not configured',
        });
        return;
      }

      const {address, rsdPort} = entry;
      const isStillCurrent = () =>
        this.tunnels[udid] === entry && entry.address === address && entry.rsdPort === rsdPort;

      let updated: TunnelRegistryEntry | undefined;
      try {
        updated = await this.refreshServices(udid, entry);
      } catch (error) {
        if (isStillCurrent()) {
          throw error;
        }
        log.warn(`Ignoring a failed service refresh of a replaced or removed tunnel ${udid}: ${formatError(error)}`);
      }

      const current = this.tunnels[udid];
      if (updated && isStillCurrent()) {
        this.upsertReadyEntry(udid, updated);
      } else if (!current || !isTunnelEntryReady(current)) {
        sendJSON(res, 404, {error: `Tunnel not found for UDID: ${udid}`});
        return;
      }

      sendJSON(res, 200, this.tunnels[udid]);
    } catch (error) {
      log.error(`Error refreshing services for ${udid}: ${formatError(error)}`);
      sendJSON(res, 500, {
        error: 'Failed to refresh service catalog',
      });
    }
  }

  /**
   * Handler for getting a tunnel by device ID
   */
  private async getTunnelByDeviceId(res: http.ServerResponse, deviceId: number): Promise<void> {
    try {
      await this.loadRegistry();

      if (isNaN(deviceId)) {
        sendJSON(res, 400, {error: 'Invalid device ID'});
        return;
      }

      const tunnel = Object.values(this.tunnels).find((t) => t.deviceId === deviceId);

      if (!tunnel) {
        sendJSON(res, 404, {
          error: `Tunnel not found for device ID: ${deviceId}`,
        });
        return;
      }

      sendJSON(res, 200, tunnel);
    } catch (error) {
      log.error(`Error getting tunnel by device ID: ${formatError(error)}`);
      sendJSON(res, 500, {
        error: 'Failed to get tunnel',
      });
    }
  }

  /**
   * Handler for updating a tunnel
   */
  private async updateTunnel(req: http.IncomingMessage, res: http.ServerResponse, udid: string): Promise<void> {
    try {
      await this.loadRegistry();
      let tunnelData: TunnelRegistryEntry | null = null;
      try {
        tunnelData = await parseJSONBody<TunnelRegistryEntry>(req);
      } catch (parseError: unknown) {
        const errorMessage = parseError instanceof Error ? parseError.message : String(parseError);
        log.error(`Failed to parse JSON body: ${errorMessage}`);
        sendJSON(res, 400, {
          error: 'Malformed JSON in request body',
        });
        return;
      }

      if (!tunnelData || typeof tunnelData !== 'object') {
        sendJSON(res, 400, {
          error: 'Invalid tunnel data',
        });
        return;
      }

      // Ensure the UDID in the path matches the one in the body
      if (tunnelData.udid !== udid) {
        sendJSON(res, 400, {
          error: 'UDID mismatch between path and body',
        });
        return;
      }

      this.upsertReadyEntry(udid, tunnelData);

      sendJSON(res, 200, {
        success: true,
        tunnel: this.registry.tunnels[udid],
      });
    } catch (error) {
      log.error(`Error updating tunnel: ${formatError(error)}`);
      sendJSON(res, 500, {
        error: 'Failed to update tunnel',
      });
    }
  }

  /**
   * Load the registry from provided data
   */
  private async loadRegistry(): Promise<void> {
    try {
      if (this.tunnelsInfo) {
        this.registry = this.tunnelsInfo;
      }
      // Use the provided registry object or default empty registry
    } catch (error) {
      log.warn(`Failed to load registry: ${formatError(error)}`);
      // If there's an error, use the default empty registry
      this.registry = {
        tunnels: {},
        metadata: {
          lastUpdated: new Date().toISOString(),
          totalTunnels: 0,
          activeTunnels: 0,
        },
      };
    }
  }

  /**
   * HTTP route table for the tunnel registry API (path-to-regexp patterns).
   */
  private tunnelRegistryRouteTable(): RouteRecord[] {
    const base = TUNNEL_REGISTRY_API_BASE_PATH;
    return [
      {
        method: 'GET',
        path: base,
        name: 'list',
        handler: async (_req, res) => this.getAllTunnels(res),
      },
      {
        method: 'GET',
        path: `${base}/metadata`,
        name: 'metadata',
        handler: async (_req, res) => this.getRegistryMetadata(res),
      },
      {
        method: 'GET',
        path: `${base}/device/:deviceId`,
        name: 'get-by-device',
        handler: async (_req, res, params) => this.getTunnelByDeviceId(res, parseInt(params.deviceId, 10)),
      },
      {
        method: 'POST',
        path: `${base}/:udid/refresh-services`,
        name: 'refresh-services',
        guard: (params) => !RESERVED_TUNNEL_UDID_SEGMENTS.has(params.udid),
        handler: async (_req, res, params) => this.refreshTunnelServices(res, params.udid),
      },
      {
        method: 'GET',
        path: `${base}/:udid`,
        name: 'get-by-udid',
        guard: (params) => !RESERVED_TUNNEL_UDID_SEGMENTS.has(params.udid),
        handler: async (req, res, params) => this.getTunnelByUdid(req, res, params.udid),
      },
      {
        method: 'PUT',
        path: `${base}/:udid`,
        name: 'put-by-udid',
        guard: (params) => !RESERVED_TUNNEL_UDID_SEGMENTS.has(params.udid),
        handler: async (req, res, params) => this.updateTunnel(req, res, params.udid),
      },
    ];
  }
}

/**
 * Create and start a TunnelRegistryServer instance
 * @param tunnelInfos - Registry data object
 * @param port - Port to listen on
 * @returns The started TunnelRegistryServer instance
 */
export async function startTunnelRegistryServer(
  tunnelInfos: TunnelRegistry | undefined,
  port: number = DEFAULT_TUNNEL_REGISTRY_PORT,
  options: TunnelRegistryServerOptions = {},
): Promise<TunnelRegistryServer> {
  const server = new TunnelRegistryServer(tunnelInfos, port, options);
  await server.start();
  try {
    const box = strongbox(TUNNEL_CONTAINER_NAME);
    const item = new BaseItem('tunnelRegistryPort', box);
    await item.write(String(port));
  } catch (err) {
    await server.stop();
    throw err;
  }
  return server;
}

/**
 * Parse JSON body from HTTP request
 */
async function parseJSONBody<T = unknown>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      try {
        const body = chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks);
        const text = body.length > 0 ? body.toString('utf8') : '';
        resolve(text ? (JSON.parse(text) as T) : ({} as T));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

/**
 * Send JSON response
 */
function parseWaitMsQuery(req: http.IncomingMessage): number | null {
  const url = new URL(req.url || '/', 'http://localhost');
  const raw = url.searchParams.get('waitMs');
  if (raw === null || raw === '') {
    return 0;
  }
  const waitMs = Number.parseInt(raw, 10);
  if (!Number.isInteger(waitMs) || waitMs < 0) {
    return null;
  }
  if (waitMs > MAX_TUNNEL_REGISTRY_WAIT_MS) {
    return null;
  }
  return waitMs;
}

function sendJSON(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const statusText = http.STATUS_CODES[statusCode] || '';
  const responseBody =
    data && typeof data === 'object' && data !== null ? {status: statusText, ...data} : {status: statusText, data};
  res.writeHead(statusCode, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(responseBody));
}

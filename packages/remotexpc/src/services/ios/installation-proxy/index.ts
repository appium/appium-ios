import {AsyncLocalStorage} from 'node:async_hooks';

import {formatError} from '../../../lib/format-error.js';
import {getLogger} from '../../../lib/logger.js';
import type {PlistDictionary} from '../../../lib/types.js';
import {type ServiceConnection} from '../../../service-connection.js';
import {BaseService, type BaseServiceOptions} from '../base-service.js';
import type {
  AppInfo,
  ApplicationType,
  BrowseOptions,
  BrowseResponse,
  InstallOptions,
  LookupOptions,
  LookupResponse,
  ProgressCallback,
  ProgressResponse,
  UninstallOptions,
} from './types.js';

const log = getLogger('InstallationProxyService');

const DEFAULT_TIMEOUT_MS = 30000;

const CLOSED_BEFORE_SENDING = 'The installation proxy service was closed before the request was sent';

const CALLED_FROM_PROGRESS_CALLBACK =
  'A progress callback cannot make another call on the same installation proxy service. ' +
  'Make the call after the current operation is over, or use another service instance';

/** A progress callback that an instance waits for */
interface ProgressScope {
  /** The instance that waits for the callback. Cleared when the callback is over. */
  service: InstallationProxyService | null;
  /** Value of `closeCount` of that instance when the callback started */
  closeCount: number;
}

/**
 * The progress callbacks that the current code runs in, of all instances. One storage per instance
 * would stay registered in Node 22 after the instance is gone, and each one slows down every async
 * operation of the process.
 */
const progressScopes = new AsyncLocalStorage<readonly ProgressScope[]>();

export interface InstallationProxyServiceOptions extends BaseServiceOptions {
  /**
   * Request timeout in milliseconds. Defaults to 30 seconds, or to {@link MAX_BROWSE_DURATION_MS}
   * for a lookup that asks for the disk usage.
   */
  timeout?: number;
}

export const DEFAULT_APPLICATION_TYPE = 'Any';

export const DEFAULT_RETURN_ATTRIBUTES = [
  'CFBundleIdentifier',
  'CFBundleName',
  'CFBundleDisplayName',
  'CFBundleVersion',
  'CFBundleShortVersionString',
  'ApplicationType',
];

const DISK_USAGE_ATTRIBUTES = ['StaticDiskUsage', 'DynamicDiskUsage'];

export const SIZE_ATTRIBUTES = ['CFBundleIdentifier', ...DISK_USAGE_ATTRIBUTES];

/**
 * Maximum duration for browse/lookup operations in milliseconds
 * Browse operations are lightweight and should complete quickly
 */
export const MAX_BROWSE_DURATION_MS = 2 * 60 * 1000; // 2 minutes

/**
 * Maximum duration for install/uninstall/upgrade operations in milliseconds
 * Safety limit to prevent endless loops while allowing time for large apps
 */
export const MAX_INSTALL_DURATION_MS = 10 * 60 * 1000; // 10 minutes

/**
 * InstallationProxyService provides an API to manage app installation and queries.
 *
 * All calls share one connection and run one at a time, in the order they were made. The timeout of
 * a call starts when its request is sent. A call made from a progress callback of the same instance is
 * rejected, as it could only start after the operation that waits for the callback.
 */
export class InstallationProxyService extends BaseService {
  static readonly RSD_SERVICE_NAME = 'com.apple.mobile.installation_proxy.shim.remote';
  private readonly timeout: number;
  private readonly sizedLookupTimeout: number;
  private connection: ServiceConnection | null = null;
  /** Set while a call has its turn on the connection */
  private busy = false;
  /** The calls that wait for their turn, oldest first */
  private readonly waiting: PromiseWithResolvers<void>[] = [];
  /** Number of close() calls. A call compares it to tell that close() came after it was made. */
  private closeCount = 0;

  /**
   * @param udid Device UDID
   * @param timeoutOrOptions Request timeout in milliseconds (legacy form), or an options object
   */
  constructor(udid: string, timeoutOrOptions?: number | InstallationProxyServiceOptions) {
    const options = typeof timeoutOrOptions === 'number' ? {timeout: timeoutOrOptions} : (timeoutOrOptions ?? {});
    super(udid, options);
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
    this.sizedLookupTimeout = options.timeout ?? MAX_BROWSE_DURATION_MS;
  }

  /**
   * Browse installed applications
   */
  async browse(options: BrowseOptions = {}): Promise<AppInfo[]> {
    const {applicationType = DEFAULT_APPLICATION_TYPE, returnAttributes = DEFAULT_RETURN_ATTRIBUTES} = options;

    const clientOptions: Record<string, string | string[]> = {
      ApplicationType: applicationType,
    };

    // Only set ReturnAttributes when it's an array.
    if (Array.isArray(returnAttributes)) {
      clientOptions.ReturnAttributes = returnAttributes;
    }

    const request: PlistDictionary = {
      Command: 'Browse',
      ClientOptions: clientOptions,
    };

    return await this.withConnection(async (conn) => {
      conn.sendPlist(request);

      const result: AppInfo[] = [];
      const startTime = performance.now();

      while (true) {
        if (performance.now() - startTime > MAX_BROWSE_DURATION_MS) {
          throw new Error(
            `Browse operation exceeded maximum duration (${MAX_BROWSE_DURATION_MS / 1000}s). ` +
              'This likely indicates a stalled operation or API issue.',
          );
        }

        const response = (await conn.receive(this.timeout)) as BrowseResponse;

        this.checkForError(response);

        if (response.CurrentList && response.CurrentList.length > 0) {
          result.push(...response.CurrentList);
        }

        if (response.Status === 'Complete') {
          break;
        }
      }

      return result;
    });
  }

  /**
   * Lookup application information by bundle IDs. The reply is a single message, so a lookup that
   * asks for the disk usage gets a longer default timeout.
   */
  async lookup(bundleIds?: string[], options: Partial<LookupOptions> = {}): Promise<Record<string, AppInfo>> {
    const {bundleIDs, returnAttributes, applicationType} = options;
    // The device only knows these names and ignores any other key. An option that is not set
    // must be left out, as it would be sent as an empty string.
    const clientOptions: Record<string, string | string[]> = {};

    const requestedBundleIds = bundleIds && bundleIds.length > 0 ? bundleIds : bundleIDs;
    if (requestedBundleIds && requestedBundleIds.length > 0) {
      clientOptions.BundleIDs = requestedBundleIds;
    }
    if (Array.isArray(returnAttributes)) {
      clientOptions.ReturnAttributes = returnAttributes;
    }
    if (applicationType) {
      clientOptions.ApplicationType = applicationType;
    }

    const request: PlistDictionary = {
      Command: 'Lookup',
      ClientOptions: clientOptions,
    };

    const asksForSizes = DISK_USAGE_ATTRIBUTES.some((name) => clientOptions.ReturnAttributes?.includes(name));
    const timeout = asksForSizes ? this.sizedLookupTimeout : this.timeout;
    const response = (await this.withConnection((conn) => conn.sendPlistRequest(request, timeout))) as LookupResponse;

    this.checkForError(response);

    if (!response.LookupResult) {
      log.warn('Lookup returned no results');
      return {};
    }

    return response.LookupResult;
  }

  /**
   * Get all installed applications with optional size calculation
   * @param applicationType Type of the applications to return. Leave it out to get every app. The device
   * leaves hidden apps out when a type is given, also for `Any`.
   * @param calculateSizes Whether to return the disk usage. If `true`, each app only has
   * {@link DEFAULT_RETURN_ATTRIBUTES}, `StaticDiskUsage` and `DynamicDiskUsage`. Other attributes, such
   * as `Path` or `Container`, are left out. The device does not report the disk usage of every app, so both
   * sizes can be missing. If `false`, each app has all its attributes but no disk usage.
   * @param bundleIds Bundle IDs to limit the result to
   */
  async getApps(
    applicationType?: ApplicationType,
    calculateSizes: boolean = false,
    bundleIds?: string[],
  ): Promise<Record<string, AppInfo>> {
    const options: LookupOptions = {
      applicationType,
    };

    if (calculateSizes) {
      // Combine default attributes with size attributes in a single call
      options.returnAttributes = [...DEFAULT_RETURN_ATTRIBUTES, ...DISK_USAGE_ATTRIBUTES];
    }

    if (bundleIds && bundleIds.length > 0) {
      options.bundleIDs = bundleIds;
    }

    return await this.lookup(bundleIds, options);
  }

  /**
   * Install an application from a path on the device
   * @param packagePath Path to the IPA file on the device (e.g., '/PublicStaging/app.ipa')
   * @param options Installation options
   * @param progressCallback Optional callback for progress updates
   */
  async install(packagePath: string, options: InstallOptions = {}, progressCallback?: ProgressCallback): Promise<void> {
    const {timeoutMs, ...clientOptions} = options;

    const request: PlistDictionary = {
      Command: 'Install',
      PackagePath: packagePath,
      ClientOptions: clientOptions as PlistDictionary,
    };

    await this.executeWithProgress(request, progressCallback, timeoutMs);
  }

  /**
   * Uninstall an application by bundle identifier
   * @param bundleIdentifier Bundle ID of the app to uninstall
   * @param options Uninstallation options (including optional timeoutMs)
   * @param progressCallback Optional callback for progress updates
   */
  async uninstall(
    bundleIdentifier: string,
    options: UninstallOptions = {},
    progressCallback?: ProgressCallback,
  ): Promise<void> {
    const {timeoutMs, ...clientOptions} = options;

    const request: PlistDictionary = {
      Command: 'Uninstall',
      ApplicationIdentifier: bundleIdentifier,
      ClientOptions: clientOptions as PlistDictionary,
    };

    await this.executeWithProgress(request, progressCallback, timeoutMs);
  }

  /**
   * Upgrade an existing application
   * @param packagePath Path to the IPA file on the device (e.g., '/PublicStaging/app.ipa')
   * @param options Installation options (including optional timeoutMs)
   * @param progressCallback Optional callback for progress updates
   */
  async upgrade(packagePath: string, options: InstallOptions = {}, progressCallback?: ProgressCallback): Promise<void> {
    const {timeoutMs, ...clientOptions} = options;

    const request: PlistDictionary = {
      Command: 'Upgrade',
      PackagePath: packagePath,
      ClientOptions: clientOptions as PlistDictionary,
    };

    await this.executeWithProgress(request, progressCallback, timeoutMs);
  }

  /**
   * Check if an app is installed on the device. A lookup that fails is reported as an app that is
   * not installed, unless close() came during the call. Then the call is rejected.
   * @param bundleIdentifier Bundle ID of the app to check
   * @returns Object with installation status and version info if installed
   */
  async isAppInstalled(bundleIdentifier: string): Promise<{
    isInstalled: boolean;
    version?: string;
    appInfo?: AppInfo;
  }> {
    // Must not be reported as an app that is not installed
    this.assertOutsideProgressCallback();
    const closeCount = this.closeCount;
    try {
      const installedApps = await this.lookup([bundleIdentifier]);
      const appInfo = installedApps[bundleIdentifier];

      if (!appInfo) {
        return {isInstalled: false};
      }

      const version = appInfo.CFBundleShortVersionString || appInfo.CFBundleVersion;

      return {
        isInstalled: true,
        version,
        appInfo,
      };
    } catch (error) {
      if (closeCount !== this.closeCount) {
        // close() came during this call, so the failure says nothing about the app
        throw error;
      }
      log.error(`Error checking if app is installed: ${formatError(error)}`);
      // If lookup fails, assume app is not installed
      return {isInstalled: false};
    }
  }

  /**
   * Close the connection. Calls that are running or waiting are rejected. A later call opens a
   * new connection.
   */
  close(): void {
    this.closeCount++;
    this.busy = false;
    for (const turn of this.waiting.splice(0)) {
      turn.reject(new Error(CLOSED_BEFORE_SENDING));
    }
    if (this.connection) {
      this.closeConnection(this.connection);
    }
  }

  /**
   * Returns the cached connection or opens one. Only the call that has its turn gets here, so two
   * connections are never opened at once.
   * @param closeCount Value of `closeCount` when the call was made
   */
  private async getConnection(closeCount: number): Promise<ServiceConnection> {
    if (this.connection) {
      return this.connection;
    }

    const conn = await this.startLockdownService(InstallationProxyService.RSD_SERVICE_NAME, {
      createConnectionTimeout: this.timeout,
      handshakeTimeout: this.timeout,
    });
    if (closeCount !== this.closeCount) {
      // close() ran while this connection was being opened, so it could not close it
      this.closeConnection(conn);
      throw new Error(CLOSED_BEFORE_SENDING);
    }

    this.connection = conn;
    return conn;
  }

  /**
   * Runs one exchange on the cached connection. Exchanges run one at a time, so each one starts on
   * an idle connection and its timeout only covers its own reply. If an exchange fails, the
   * connection is closed, so a late reply can never be read as the answer to the next request.
   * The next exchange opens a new one.
   */
  private async withConnection<T>(exchange: (conn: ServiceConnection) => Promise<T>): Promise<T> {
    this.assertOutsideProgressCallback();
    const closeCount = this.closeCount;
    if (this.busy) {
      const turn = Promise.withResolvers<void>();
      this.waiting.push(turn);
      await turn.promise;
      if (closeCount !== this.closeCount) {
        throw new Error(CLOSED_BEFORE_SENDING);
      }
    }
    this.busy = true;

    try {
      const conn = await this.getConnection(closeCount);
      try {
        return await exchange(conn);
      } catch (error) {
        this.closeConnection(conn);
        throw error;
      }
    } finally {
      // After close() the turn belongs to the calls made since then
      if (closeCount === this.closeCount) {
        const next = this.waiting.shift();
        if (next) {
          next.resolve();
        } else {
          this.busy = false;
        }
      }
    }
  }

  /**
   * Rejects a call that would wait for the operation that waits for it. Work that a callback leaves
   * running after it returned may queue, and so may calls made after close().
   */
  private assertOutsideProgressCallback(): void {
    const scopes = progressScopes.getStore() ?? [];
    if (scopes.some((scope) => scope.service === this && scope.closeCount === this.closeCount)) {
      throw new Error(CALLED_FROM_PROGRESS_CALLBACK);
    }
  }

  private async reportProgress(progressCallback: ProgressCallback, percent: number, status: string): Promise<void> {
    const scope: ProgressScope = {service: this, closeCount: this.closeCount};
    // The callback may itself run in a callback of another instance. Scopes that are over are left out.
    const outerScopes = (progressScopes.getStore() ?? []).filter(({service}) => service);
    try {
      await progressScopes.run([...outerScopes, scope], async () => await progressCallback(percent, status));
    } finally {
      // Marks the scope as over. Work that the callback left running still holds it, and that must
      // not keep the instance alive.
      scope.service = null;
    }
  }

  private closeConnection(conn: ServiceConnection): void {
    // A newer connection may already be cached by the time an old call fails
    if (this.connection === conn) {
      this.connection = null;
    }
    try {
      conn.close();
      // close() stops reading the socket and only ends it. A reply that arrives after that would
      // keep the socket open for good.
      conn.getSocket().destroy();
    } catch (error) {
      log.error('Error closing connection:', error);
    }
  }

  private async executeWithProgress(
    request: PlistDictionary,
    progressCallback?: ProgressCallback,
    timeoutMs: number = MAX_INSTALL_DURATION_MS,
  ): Promise<void> {
    await this.withConnection(async (conn) => {
      conn.sendPlist(request);

      const startTime = performance.now();

      while (true) {
        if (performance.now() - startTime > timeoutMs) {
          throw new Error(
            `Operation exceeded maximum duration (${timeoutMs / 1000}s). ` +
              'This likely indicates a stalled operation or API issue.',
          );
        }

        const response = (await conn.receive(this.timeout)) as ProgressResponse;

        if (!response) {
          throw new Error('No response received from service');
        }

        this.checkForError(response);

        // Report progress if available
        if (progressCallback && response.PercentComplete !== undefined && response.Status) {
          await this.reportProgress(progressCallback, response.PercentComplete, response.Status);
        }

        if (response.Status === 'Complete') {
          break;
        }
      }
    });
  }

  private checkForError(response: ProgressResponse | BrowseResponse | LookupResponse): void {
    if (!response.Error) {
      return;
    }

    const error = response.Error;
    const description = response.ErrorDescription ?? 'No description';
    log.error(`Installation proxy error: ${error} - ${description}`);
    throw new Error(`${error}: ${description}`);
  }
}

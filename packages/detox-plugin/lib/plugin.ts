import type {ExecuteMethodMap, ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {BasePlugin} from 'appium/plugin.js';

import {DETOX_CAP, extractDetoxCaps, mergeProcessArguments, type DetoxOptions, type W3CCaps} from './capabilities.js';
import {DetoxSession} from './detox-session.js';
import {DetoxConnectTimeoutError} from './errors.js';
import {resolveFramework} from './framework.js';
import {READY_MESSAGE_ID} from './protocol.js';
import {isSimulatorUdid} from './simulator.js';

/** Name of the context served by Detox. */
export const DETOX_CONTEXT = 'DETOX';

type Next = () => Promise<any>;
type CreateSessionDriver = ExternalDriver & {createSession: (caps: W3CCaps) => Promise<unknown>};

/** Adds a `DETOX` context to XCUITest simulator sessions; commands there go to Detox's in-app client. */
export class DetoxXcuitestPlugin extends BasePlugin {
  /** `mobile:` extension commands handled by the plugin. */
  static override executeMethodMap = {
    'mobile: detoxStatus': {command: 'detoxStatus'},
    'mobile: detoxReloadReactNative': {command: 'detoxReloadReactNative'},
  } as const satisfies ExecuteMethodMap<DetoxXcuitestPlugin>;

  private detox?: DetoxSession;
  private options?: DetoxOptions;
  private readyLogin?: number;
  private inDetoxContext = false;

  /** Injects Detox into the launched app when `appium:detox` is set; otherwise passes through. */
  async createSession(next: Next, driver: CreateSessionDriver, caps: W3CCaps): Promise<unknown> {
    const {options, udids, caps: strippedCaps, source} = extractDetoxCaps(caps);
    if (!options || source === undefined) {
      return await next();
    }
    for (const udid of udids) {
      if (!(await this.isSimulator(udid))) {
        throw new errors.SessionNotCreatedError(
          `'${DETOX_CAP}' is not supported on real devices: Detox has no iOS real-device support (udid '${udid}')`,
        );
      }
    }
    const framework = await this.resolveFrameworkBinary();
    const detox = await DetoxSession.start({
      port: options.port,
      onError: (err) => this.log.warn(`Detox server error: ${err.message}`),
    });
    try {
      const patched = mergeProcessArguments(strippedCaps, source, {
        args: detox.launchArguments,
        env: {DYLD_INSERT_LIBRARIES: framework, GULGeneratedClassDisposeDisabled: 'YES'},
      });
      // Not next(): it cannot take the patched caps (RelaxedCapsPlugin does the same). A failure comes back as {error}.
      const result = (await driver.createSession(patched)) as {value?: unknown; error?: Error};
      if (result.error || !Array.isArray(result.value)) {
        await detox.stop().catch(() => {});
        return result;
      }
      this.detox = detox;
      this.options = options;
      return result;
    } catch (err) {
      await detox.stop().catch(() => {});
      throw err;
    }
  }

  /** Appends `DETOX` to the driver's contexts when the session opted in. */
  async getContexts(next: Next): Promise<string[]> {
    const contexts = (await next()) as string[];
    return this.detox ? [...contexts, DETOX_CONTEXT] : contexts;
  }

  /** Reports `DETOX` while that context is active. */
  async getCurrentContext(next: Next): Promise<string> {
    return this.inDetoxContext ? DETOX_CONTEXT : await next();
  }

  /** Switches to or from `DETOX`; entering it waits for the app to connect. */
  async setContext(next: Next, _driver: ExternalDriver, name: string): Promise<unknown> {
    if (name !== DETOX_CONTEXT) {
      const res = await next();
      this.inDetoxContext = false;
      return res;
    }
    if (!this.detox) {
      throw new errors.UnsupportedOperationError(
        `The ${DETOX_CONTEXT} context is only available when the session was created with '${DETOX_CAP}'`,
      );
    }
    await this.ensureAppReady();
    this.inDetoxContext = true;
    return null;
  }

  /** In `DETOX`, returns Detox's view hierarchy XML. */
  async getPageSource(next: Next): Promise<string> {
    if (!this.inDetoxContext) {
      return await next();
    }
    const res = await (await this.activeDetox()).send('generateViewHierarchyXml', {shouldInjectTestIds: false});
    return String(res.params?.viewHierarchy ?? '');
  }

  /** `mobile: detoxStatus`: the app's Detox sync status (busy resources). */
  async detoxStatus(_next: Next, _driver: ExternalDriver): Promise<unknown> {
    const res = await (await this.activeDetox()).send('currentStatus', {});
    return res.params?.status ?? {};
  }

  /** `mobile: detoxReloadReactNative`: reloads the React Native bundle and waits until it is ready. */
  async detoxReloadReactNative(_next: Next, _driver: ExternalDriver): Promise<null> {
    await (await this.activeDetox()).send('reactNativeReload', {}, {messageId: READY_MESSAGE_ID});
    return null;
  }

  /** Routes `mobile:` extension commands through {@link DetoxXcuitestPlugin.executeMethodMap}. */
  async execute(next: Next, driver: ExternalDriver, script: string, args: unknown[]): Promise<unknown> {
    return await this.executeMethod(next, driver as any, script, args);
  }

  /** Stops the Detox session, then ends the driver session. */
  async deleteSession(next: Next): Promise<unknown> {
    await this.stopDetox();
    return await next();
  }

  /** Stops the Detox session when the driver session dies. */
  async onUnexpectedShutdown(): Promise<void> {
    await this.stopDetox();
  }

  /** Path of the Detox binary to inject; overridable in tests. */
  protected async resolveFrameworkBinary(): Promise<string> {
    return await resolveFramework();
  }

  /** Whether `udid` is a simulator; overridable in tests. */
  protected async isSimulator(udid: string): Promise<boolean> {
    return await isSimulatorUdid(udid);
  }

  /** The session, once the app (also a relaunched one) is ready; only valid in the `DETOX` context. */
  private async activeDetox(): Promise<DetoxSession> {
    if (!this.detox || !this.inDetoxContext) {
      throw new errors.InvalidContextError(`Switch to the ${DETOX_CONTEXT} context first`);
    }
    await this.ensureAppReady();
    return this.detox;
  }

  private async ensureAppReady(): Promise<void> {
    const {detox, options} = this;
    if (!detox || !options) {
      return;
    }
    // A relaunched app logs in again and starts with default sync settings
    if (detox.isAppConnected && this.readyLogin === detox.loginCount) {
      return;
    }
    try {
      await detox.waitForApp(options.connectTimeout);
    } catch (err) {
      if (err instanceof DetoxConnectTimeoutError) {
        throw new errors.TimeoutError(
          `${err.message}. Is the app a simulator build, and was Detox.framework injected? ` +
            `Check the launch arguments in 'appium:processArguments'`,
        );
      }
      throw err;
    }
    if (options.syncSettings) {
      await detox.send('setSyncSettings', options.syncSettings);
    }
    this.readyLogin = detox.loginCount;
  }

  private async stopDetox(): Promise<void> {
    const detox = this.detox;
    this.detox = undefined;
    this.inDetoxContext = false;
    this.readyLogin = undefined;
    await detox?.stop().catch((err) => this.log.warn(`Could not stop the Detox session cleanly: ${err}`));
  }
}

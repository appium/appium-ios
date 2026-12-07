import type {ExecuteMethodMap, ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {BasePlugin} from 'appium/plugin.js';

import {
  DETOX_CAP,
  extractDetoxCaps,
  mergeProcessArguments,
  type DetoxOptions,
  type W3CCapsLike,
} from './capabilities.js';
import {DetoxSession} from './detox-session.js';
import {DetoxConnectTimeoutError} from './errors.js';
import {resolveFramework} from './framework.js';
import {isSimulatorUdid} from './simulator.js';

export const DETOX_CONTEXT = 'DETOX';

type Next = () => Promise<any>;
type CreateSessionDriver = ExternalDriver & {createSession: (caps: W3CCapsLike) => Promise<unknown>};

export class DetoxIosPlugin extends BasePlugin {
  static override executeMethodMap = {
    'mobile: detoxStatus': {command: 'detoxStatus'},
    'mobile: detoxReloadReactNative': {command: 'detoxReloadReactNative'},
  } as const satisfies ExecuteMethodMap<DetoxIosPlugin>;

  private detox?: DetoxSession;
  private options?: DetoxOptions;
  private appReady = false;
  private inDetoxContext = false;

  async createSession(next: Next, driver: CreateSessionDriver, caps: W3CCapsLike): Promise<unknown> {
    const {options, udid, caps: strippedCaps, source} = extractDetoxCaps(caps);
    if (!options || source === undefined) {
      return await next();
    }
    if (udid !== undefined && !(await this.isSimulator(udid))) {
      throw new errors.SessionNotCreatedError(
        `'${DETOX_CAP}' is not supported on real devices: Detox has no iOS real-device support (udid '${udid}')`,
      );
    }
    const framework = await resolveFramework(options.frameworkPath);
    const detox = await DetoxSession.start({port: options.port});
    try {
      const patched = mergeProcessArguments(strippedCaps, source, {
        args: detox.launchArguments,
        env: {DYLD_INSERT_LIBRARIES: framework, GULGeneratedClassDisposeDisabled: 'YES'},
      });
      const result = await driver.createSession(patched);
      this.detox = detox;
      this.options = options;
      return result;
    } catch (err) {
      await detox.stop().catch(() => {});
      throw err;
    }
  }

  async getContexts(next: Next): Promise<string[]> {
    const contexts = (await next()) as string[];
    return this.detox ? [...contexts, DETOX_CONTEXT] : contexts;
  }

  async getCurrentContext(next: Next): Promise<string> {
    return this.inDetoxContext ? DETOX_CONTEXT : await next();
  }

  async setContext(next: Next, _driver: ExternalDriver, name: string): Promise<unknown> {
    if (name !== DETOX_CONTEXT) {
      this.inDetoxContext = false;
      return await next();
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

  async getPageSource(next: Next): Promise<string> {
    if (!this.inDetoxContext) {
      return await next();
    }
    const res = await this.requireDetox().send('generateViewHierarchyXml', {shouldInjectTestIds: false});
    return String(res.params?.viewHierarchy ?? '');
  }

  async detoxStatus(_next: Next, _driver: ExternalDriver): Promise<unknown> {
    const res = await this.requireDetox().send('currentStatus', {});
    return res.params?.status ?? {};
  }

  async detoxReloadReactNative(_next: Next, _driver: ExternalDriver): Promise<null> {
    await this.requireDetox().send('reactNativeReload', {}, {messageId: -1000});
    return null;
  }

  async execute(next: Next, driver: ExternalDriver, script: string, args: unknown[]): Promise<unknown> {
    return await this.executeMethod(next, driver as any, script, args);
  }

  async deleteSession(next: Next): Promise<unknown> {
    await this.stopDetox();
    return await next();
  }

  async onUnexpectedShutdown(): Promise<void> {
    await this.stopDetox();
  }

  protected async isSimulator(udid: string): Promise<boolean> {
    return await isSimulatorUdid(udid);
  }

  private requireDetox(): DetoxSession {
    if (!this.detox || !this.inDetoxContext) {
      throw new errors.InvalidContextError(`Switch to the ${DETOX_CONTEXT} context first`);
    }
    return this.detox;
  }

  private async ensureAppReady(): Promise<void> {
    if (this.appReady && this.detox?.isAppConnected) {
      return;
    }
    const {detox, options} = this;
    if (!detox || !options) {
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
    this.appReady = true;
  }

  private async stopDetox(): Promise<void> {
    const detox = this.detox;
    this.detox = undefined;
    this.inDetoxContext = false;
    this.appReady = false;
    await detox?.stop().catch((err) => this.log.warn(`Could not stop the Detox session cleanly: ${err}`));
  }
}

import type {ExecuteMethodMap, ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {BasePlugin} from 'appium/plugin.js';

import {DETOX_CAP, extractDetoxCaps, mergeProcessArguments, type DetoxOptions, type W3CCaps} from './capabilities.js';
import {commands} from './commands/index.js';
import {DETOX_CONTEXT} from './constants.js';
import {DetoxSession} from './detox-session.js';
import {ElementRegistry} from './elements.js';
import {toW3CError} from './error-mapping.js';
import {DetoxConnectTimeoutError} from './errors.js';
import {resolveFramework} from './framework.js';
import {XPathRunner} from './hierarchy/index.js';
import {appDataContainer, isSimulatorUdid} from './simulator.js';
import type {Next} from './types.js';

/** Adds a `DETOX` context to XCUITest simulator sessions; commands there go to Detox's in-app client. */
export class DetoxXcuitestPlugin extends BasePlugin {
  /** `mobile:` extension commands handled by the plugin. */
  static override executeMethodMap = {
    'mobile: detoxStatus': {command: 'detoxStatus'},
    'mobile: detoxReloadReactNative': {command: 'detoxReloadReactNative'},
    'mobile: detoxSwipe': {
      command: 'detoxSwipe',
      params: {required: ['elementId', 'direction'], optional: ['speed', 'offset', 'startX', 'startY']},
    },
    'mobile: detoxScroll': {
      command: 'detoxScroll',
      params: {required: ['elementId', 'pixels'], optional: ['direction', 'startX', 'startY']},
    },
    'mobile: detoxScrollTo': {
      command: 'detoxScrollTo',
      params: {required: ['elementId', 'edge'], optional: ['startX', 'startY']},
    },
    'mobile: detoxLongPress': {
      command: 'detoxLongPress',
      params: {required: ['elementId'], optional: ['duration', 'x', 'y']},
    },
    'mobile: detoxMultiTap': {command: 'detoxMultiTap', params: {required: ['elementId', 'times']}},
    'mobile: detoxPinch': {
      command: 'detoxPinch',
      params: {required: ['elementId', 'scale'], optional: ['speed', 'angle']},
    },
    'mobile: detoxPinchWithAngle': {
      command: 'detoxPinchWithAngle',
      params: {required: ['elementId', 'direction'], optional: ['speed', 'angle']},
    },
    'mobile: detoxTapKey': {command: 'detoxTapKey', params: {required: ['elementId', 'key']}},
    'mobile: detoxReplaceText': {command: 'detoxReplaceText', params: {required: ['elementId', 'text']}},
    'mobile: detoxTap': {command: 'detoxTap', params: {required: ['elementId', 'x', 'y']}},
    'mobile: detoxLongPressAndDrag': {
      command: 'detoxLongPressAndDrag',
      params: {
        required: ['elementId', 'targetElementId', 'duration'],
        optional: ['startX', 'startY', 'endX', 'endY', 'speed', 'holdDuration'],
      },
    },
    'mobile: detoxAdjustSlider': {command: 'detoxAdjustSlider', params: {required: ['elementId', 'position']}},
    'mobile: detoxSetPickerColumn': {
      command: 'detoxSetPickerColumn',
      params: {required: ['elementId', 'column', 'value']},
    },
    'mobile: detoxSetDatePicker': {command: 'detoxSetDatePicker', params: {required: ['elementId', 'date']}},
  } as const satisfies ExecuteMethodMap<DetoxXcuitestPlugin>;

  /** @internal Not public API; exposed (not `private`) only for the command mixins in `commands/`. */
  _detox?: DetoxSession;
  /** @internal See {@link DetoxXcuitestPlugin._detox}. */
  _inDetoxContext = false;
  /** @internal Ids of the elements found in the `DETOX` context. */
  readonly _elements = new ElementRegistry();
  private xpath?: XPathRunner;
  private options?: DetoxOptions;
  private readyLogin?: number;

  /** Injects Detox into the launched app when `appium:detox` is set; otherwise passes through. */
  async createSession(next: Next, _driver: ExternalDriver, caps: W3CCaps): Promise<unknown> {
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
        // Every failed poll of an implicit wait would otherwise dump the view hierarchy to the app's temp dir
        defaultArgs: {'-detoxDisableHierarchyDump': 'YES'},
        env: {DYLD_INSERT_LIBRARIES: framework, GULGeneratedClassDisposeDisabled: 'YES'},
      });
      // next() reuses this very caps object, so patch it in place to keep the rest of the plugin chain running.
      // A driver failure comes back as {error}.
      Object.assign(caps, patched);
      const result = (await next()) as {value?: unknown; error?: Error};
      if (result.error || !Array.isArray(result.value)) {
        await detox.stop().catch(() => {});
        return result;
      }
      this._detox = detox;
      this.options = options;
      return result;
    } catch (err) {
      await detox.stop().catch(() => {});
      throw err;
    }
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

  /**
   * The app's data container on the host, the only place a screenshot is read from; the app and udid come from the driver.
   * @internal For the command mixins; overridable in tests.
   */
  async _appDataDir(driver: ExternalDriver): Promise<string> {
    const {udid, bundleId} = (driver as {opts?: {udid?: string; bundleId?: string}}).opts ?? {};
    if (!udid || !bundleId) {
      throw new errors.UnknownError('The simulator or the app of the session is not known');
    }
    return await appDataContainer(udid, bundleId);
  }

  /** Runs XPath on Detox's view hierarchy, for the session that is running. @internal For the command mixins. */
  get _xpath(): XPathRunner {
    if (!this._detox) {
      throw new errors.InvalidContextError(`Switch to the ${DETOX_CONTEXT} context first`);
    }
    return (this.xpath ??= new XPathRunner());
  }

  /**
   * The session, once the app (also a relaunched one) is ready; only valid in the `DETOX` context.
   * @internal For the command mixins.
   */
  async _activeDetox(): Promise<DetoxSession> {
    if (!this._detox || !this._inDetoxContext) {
      throw new errors.InvalidContextError(`Switch to the ${DETOX_CONTEXT} context first`);
    }
    await this._ensureAppReady();
    return this._detox;
  }

  /**
   * Waits for the app to log in (again after a relaunch) and applies the initial sync settings.
   * @internal For the command mixins.
   */
  async _ensureAppReady(): Promise<void> {
    const {_detox: detox, options} = this;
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

  /**
   * Runs an `invoke` in the app, with Detox failures mapped to W3C errors.
   * @param opts.element The request targets an already returned element (a missing match means it is stale).
   * @internal For the command mixins.
   */
  async _invoke(params: Record<string, any>, opts: {element?: boolean} = {}): Promise<Record<string, any>> {
    const detox = await this._activeDetox();
    try {
      return await detox.invoke(params);
    } catch (err) {
      throw toW3CError(err, opts);
    }
  }

  /**
   * Detox's view hierarchy XML as the app wrote it.
   * @internal For the command mixins.
   */
  async _viewHierarchyXml(): Promise<string> {
    const res = await (await this._activeDetox()).send('generateViewHierarchyXml', {shouldInjectTestIds: false});
    return String(res.params?.viewHierarchy ?? '');
  }

  private async stopDetox(): Promise<void> {
    const detox = this._detox;
    this._detox = undefined;
    this._elements.clear();
    this._inDetoxContext = false;
    this.readyLogin = undefined;
    this.xpath?.close();
    this.xpath = undefined;
    await detox?.stop().catch((err) => this.log.warn(`Could not stop the Detox session cleanly: ${err}`));
  }
}

Object.assign(DetoxXcuitestPlugin.prototype, commands);

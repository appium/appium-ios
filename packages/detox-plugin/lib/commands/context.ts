import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';

import {DETOX_CONTEXT, NATIVE_CONTEXT} from '../constants.js';
import {DETOX_CAP} from '../launch/index.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    getContexts(next: Next): Promise<string[]>;
    getCurrentContext(next: Next): Promise<string>;
    setContext(next: Next, driver: ExternalDriver, name: string): Promise<unknown>;
  }
}

/** Appends `DETOX` to the driver's contexts when the session opted in. */
export async function getContexts(this: DetoxXcuitestPlugin, next: Next): Promise<string[]> {
  const contexts = (await next()) as string[];
  return this._detox ? [...contexts, DETOX_CONTEXT] : contexts;
}

/** Reports `DETOX` while that context is active. */
export async function getCurrentContext(this: DetoxXcuitestPlugin, next: Next): Promise<string> {
  return this._inDetoxContext ? DETOX_CONTEXT : await next();
}

/** Switches to or from `DETOX`; entering it waits for the app to connect. */
export async function setContext(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  name: string,
): Promise<unknown> {
  if (name !== DETOX_CONTEXT) {
    const res = await next();
    this._inDetoxContext = false;
    return res;
  }
  if (!this._detox) {
    throw new errors.UnsupportedOperationError(
      `The ${DETOX_CONTEXT} context is only available when the session was created with '${DETOX_CAP}'`,
    );
  }
  // From a web context XCUITest would measure and act in the browser, not on the screen Detox sees
  const current = await driver.getCurrentContext?.();
  if (current && current !== NATIVE_CONTEXT) {
    throw new errors.InvalidContextError(
      `Switch to ${NATIVE_CONTEXT} before ${DETOX_CONTEXT}; the current context is '${current}'`,
    );
  }
  await this._ensureAppReady();
  this._inDetoxContext = true;
  return null;
}

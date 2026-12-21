import type {ExternalDriver} from '@appium/types';

import type {DetoxXcuitestPlugin} from '../plugin.js';
import {READY_MESSAGE_ID} from '../session/index.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    detoxStatus(next: Next, driver: ExternalDriver): Promise<unknown>;
    detoxReloadReactNative(next: Next, driver: ExternalDriver): Promise<null>;
  }
}

/** `mobile: detoxStatus`: the app's Detox sync status (busy resources). */
export async function detoxStatus(this: DetoxXcuitestPlugin, _next: Next, _driver: ExternalDriver): Promise<unknown> {
  const res = await (await this._activeDetox()).send('currentStatus', {});
  return res.params?.status ?? {};
}

/** `mobile: detoxReloadReactNative`: reloads the React Native bundle and waits until it is ready. */
export async function detoxReloadReactNative(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
): Promise<null> {
  await (await this._activeDetox()).send('reactNativeReload', {}, {messageId: READY_MESSAGE_ID});
  return null;
}

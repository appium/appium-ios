import {getContexts, getCurrentContext, setContext} from './context.js';
import {detoxReloadReactNative, detoxStatus} from './mobile.js';
import {getPageSource} from './source.js';

/**
 * Command mixins, assigned to the plugin prototype in `plugin.ts`.
 * To add a command: write it in a file here (with a `declare module '../plugin.js'` entry) and list it below.
 */
export const commands = {
  // context
  getContexts,
  getCurrentContext,
  setContext,
  // source
  getPageSource,
  // mobile: extensions
  detoxStatus,
  detoxReloadReactNative,
};

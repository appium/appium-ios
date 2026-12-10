import {getContexts, getCurrentContext, setContext} from './context.js';
import {clear, click, elementDisplayed, elementEnabled, getAttribute, getText, setValue} from './element.js';
import {findElement, findElementFromElement, findElements, findElementsFromElement} from './find.js';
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
  // find
  findElement,
  findElements,
  findElementFromElement,
  findElementsFromElement,
  // element
  click,
  setValue,
  clear,
  getText,
  getAttribute,
  elementDisplayed,
  elementEnabled,
  // source
  getPageSource,
  // mobile: extensions
  detoxStatus,
  detoxReloadReactNative,
};

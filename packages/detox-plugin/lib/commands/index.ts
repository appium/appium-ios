import {performActions} from './actions.js';
import {getContexts, getCurrentContext, setContext} from './context.js';
import {
  clear,
  click,
  elementDisplayed,
  elementEnabled,
  elementSelected,
  getAttribute,
  getElementRect,
  getElementScreenshot,
  getName,
  getProperty,
  getText,
  setValue,
} from './element.js';
import {findElement, findElementFromElement, findElements, findElementsFromElement} from './find.js';
import {
  detoxAdjustSlider,
  detoxLongPress,
  detoxLongPressAndDrag,
  detoxMultiTap,
  detoxPinch,
  detoxPinchWithAngle,
  detoxReplaceText,
  detoxScroll,
  detoxScrollTo,
  detoxSetDatePicker,
  detoxSetPickerColumn,
  detoxSwipe,
  detoxTap,
  detoxTapKey,
} from './gestures.js';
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
  getElementRect,
  elementSelected,
  getName,
  getProperty,
  getElementScreenshot,
  // W3C Actions that start on an element
  performActions,
  // source
  getPageSource,
  // mobile: extensions
  detoxStatus,
  detoxReloadReactNative,
  // mobile: gestures on elements
  detoxSwipe,
  detoxScroll,
  detoxScrollTo,
  detoxLongPress,
  detoxMultiTap,
  detoxPinch,
  detoxTap,
  detoxTapKey,
  detoxPinchWithAngle,
  detoxReplaceText,
  detoxLongPressAndDrag,
  detoxAdjustSlider,
  detoxSetPickerColumn,
  detoxSetDatePicker,
};

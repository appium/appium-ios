import {util} from '@appium/support';
import type {StringRecord} from '@appium/types';

import type {AppInfo, AppDict, Page} from '../types.js';

export const WEB_CONTENT_BUNDLE_ID = 'com.apple.WebKit.WebContent';
export const SAFARI_BUNDLE_ID = 'com.apple.mobilesafari';

const INACTIVE_APP_CODE = 0;

// values for the page `WIRTypeKey` entry
const ACCEPTED_PAGE_TYPES = [
  'WIRTypeWeb', // up to iOS 11.3
  'WIRTypeWebPage', // iOS 11.4
  'WIRTypePage', // iOS 11.4 webview
];

/**
 * Takes a dictionary from the remote debugger and converts it into a more
 * manageable AppInfo object with understandable keys.
 *
 * @param dict - Dictionary from the remote debugger containing application information.
 * @returns A tuple containing the application ID and the AppInfo object.
 */
export function appInfoFromDict(dict: Record<string, any>): [string, AppInfo] {
  const id = dict.WIRApplicationIdentifierKey;
  const isProxy =
    typeof dict.WIRIsApplicationProxyKey === 'string'
      ? dict.WIRIsApplicationProxyKey.toLowerCase() === 'true'
      : dict.WIRIsApplicationProxyKey;
  // automation enabled can be either from the keys
  //   - WIRRemoteAutomationEnabledKey (boolean)
  //   - WIRAutomationAvailabilityKey (string or boolean)
  let isAutomationEnabled: boolean | string = !!dict.WIRRemoteAutomationEnabledKey;
  if (Object.hasOwn(dict, 'WIRAutomationAvailabilityKey')) {
    if (typeof dict.WIRAutomationAvailabilityKey === 'string') {
      isAutomationEnabled =
        dict.WIRAutomationAvailabilityKey === 'WIRAutomationAvailabilityUnknown'
          ? 'Unknown'
          : dict.WIRAutomationAvailabilityKey === 'WIRAutomationAvailabilityAvailable';
    } else {
      isAutomationEnabled = !!dict.WIRAutomationAvailabilityKey;
    }
  }
  const entry: AppInfo = {
    id,
    isProxy,
    name: dict.WIRApplicationNameKey,
    bundleId: dict.WIRApplicationBundleIdentifierKey,
    hostId: dict.WIRHostApplicationIdentifierKey,
    isActive: dict.WIRIsApplicationActiveKey !== INACTIVE_APP_CODE,
    isAutomationEnabled,
  };

  return [id, entry];
}

// App entries are replaced on reconnect and discarded on disconnect. Keep Inspector
// names outside the serializable app dictionary, including its debug logs.
const extensionNames = new WeakMap<AppInfo, Map<string, boolean>>();

/**
 * Convert a listing to pages, optionally matching Safari's blank pages against
 * Inspector names from earlier listings for this app.
 */
export function pageArrayFromDict(pageDict: StringRecord, app?: AppInfo): Page[] {
  const entries = Object.values(pageDict).filter(
    (dict) => dict.WIRTypeKey === undefined || ACCEPTED_PAGE_TYPES.includes(dict.WIRTypeKey),
  );
  const pages: Page[] = entries.map((dict) => ({
    id: dict.WIRPageIdentifierKey,
    title: dict.WIRTitleKey,
    url: dict.WIRURLKey,
    isKey: dict.WIRConnectionIdentifierKey !== undefined,
  }));
  if (app?.bundleId !== SAFARI_BUNDLE_ID) {
    return pages;
  }

  const names = extensionNames.get(app) ?? new Map<string, boolean>();
  extensionNames.set(app, names);
  const confirmed: string[] = [];
  const blanks = new Map<Page, string>();
  for (const [index, page] of pages.entries()) {
    const name = entries[index].WIROverrideNameKey;
    if (typeof name !== 'string' || !name.trim() || !page.url) {
      continue;
    }
    if (page.url === 'about:blank') {
      blanks.set(page, name);
    } else if (/^safari-web-extension:/i.test(page.url)) {
      confirmed.push(name);
    } else {
      // A name used by an ordinary page is ambiguous for the rest of this connection.
      names.set(name, false);
    }
  }
  // Apply conflicts first and learn new names last, regardless of listing order.
  for (const [page, name] of blanks) {
    const known = names.get(name);
    if (known === true) {
      page.matchesKnownExtensionName = true;
    } else if (known === undefined) {
      page.hasUnconfirmedInspectorName = true;
    }
  }
  for (const name of confirmed) {
    if (!names.has(name)) {
      names.set(name, true);
    }
  }
  return pages;
}

/**
 * Finds all application identifier keys that match the given bundle ID.
 * If no matches are found and the bundle ID is not WEB_CONTENT_BUNDLE_ID,
 * falls back to searching for WEB_CONTENT_BUNDLE_ID.
 *
 * @param bundleId - The bundle identifier to search for.
 * @param appDict - The application dictionary to search in.
 * @returns An array of unique application identifier keys matching the bundle ID.
 */
export function appIdsForBundle(bundleId: string, appDict: AppDict): string[] {
  const appIds: string[] = Object.entries(appDict)
    .filter(([, data]) => data.bundleId === bundleId)
    .map(([key]) => key);

  // if nothing is found, try to get the generic app
  if (appIds.length === 0 && bundleId !== WEB_CONTENT_BUNDLE_ID) {
    return appIdsForBundle(WEB_CONTENT_BUNDLE_ID, appDict);
  }

  return util.uniq(appIds);
}

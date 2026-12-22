import {ATOM_NAMES} from './atoms.js';
import type {AtomName} from './atoms.js';
import {RemoteDebuggerRealDevice} from './remote-debugger-real-device.js';
import {RemoteDebugger, REMOTE_DEBUGGER_PORT} from './remote-debugger.js';
import {AutomationSession} from './rpc/index.js';
import type {AutomationElement, AutomationRect, LocatorStrategy} from './rpc/index.js';
import type {
  RemoteDebuggerRealDeviceOptions,
  RemoteDebuggerTransport,
  RemoteDebuggerOptions,
  ScriptExecutionOptions,
  ExecuteAtomOptions,
} from './types.js';

export function createRemoteDebugger(opts: RemoteDebuggerRealDeviceOptions, realDevice: true): RemoteDebuggerRealDevice;
export function createRemoteDebugger(opts: RemoteDebuggerOptions, realDevice: false): RemoteDebugger;
/**
 * Creates a remote debugger instance for either simulator or real device flows.
 *
 * @param opts - Configuration options for the selected debugger type.
 * @param realDevice - Whether to create the real-device debugger implementation.
 * @returns The initialized debugger instance for the selected target type.
 */
export function createRemoteDebugger(
  opts: RemoteDebuggerRealDeviceOptions | RemoteDebuggerOptions,
  realDevice: boolean,
): RemoteDebuggerRealDevice | RemoteDebugger {
  return realDevice
    ? new RemoteDebuggerRealDevice(opts as RemoteDebuggerRealDeviceOptions)
    : new RemoteDebugger(opts as RemoteDebuggerOptions);
}

export {RemoteDebugger, RemoteDebuggerRealDevice, REMOTE_DEBUGGER_PORT, ATOM_NAMES, AutomationSession};
export type {
  RemoteDebuggerRealDeviceOptions,
  RemoteDebuggerTransport,
  RemoteDebuggerOptions,
  ScriptExecutionOptions,
  ExecuteAtomOptions,
  AtomName,
  AutomationElement,
  AutomationRect,
  LocatorStrategy,
};

export {WEB_ELEMENT_ID_PREFIX, isWebElementId} from './utils/element.js';

export {
  PAGE_SETTING_NAMES,
  USER_PREFERENCE_VALUES,
  WEB_INSPECTOR_SETTING_KEYS,
  validateWebInspectorPageSettings,
} from './page-overrides.js';
export type {
  PageSettingName,
  PageSettings,
  UserPreferenceName,
  PageUserPreferences,
  WebInspectorPageSettings,
} from './types.js';

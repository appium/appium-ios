import type {PlistDictionary} from '../../../lib/types.js';

export type CompanionDeviceEventCommand = 'GizmoPaired' | 'GizmoUnpaired' | 'GizmoAttach' | 'GizmoDetach';

/**
 * Event frame streamed by `StartListeningForDevices`.
 */
export type CompanionDeviceEvent = PlistDictionary & {
  Command: CompanionDeviceEventCommand;
  GizmoUDIDKey: string;
  /** Present on `GizmoAttach` for watchOS >= 2 */
  CompanionLockdownProxyPort?: number;
};

/**
 * Options for `StartForwardingServicePort`; any extra keys are merged verbatim into the request.
 */
export type StartForwardingOptions = PlistDictionary & {
  serviceName?: string;
  isServiceLowPriority?: boolean;
  preferWifi?: boolean;
};

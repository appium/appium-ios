/**
 * Power assertion types that can be used to prevent system sleep
 */
export enum PowerAssertionType {
  WIRELESS_SYNC = 'AMDPowerAssertionTypeWirelessSync',
  PREVENT_USER_IDLE_SYSTEM_SLEEP = 'PreventUserIdleSystemSleep',
  PREVENT_SYSTEM_SLEEP = 'PreventSystemSleep',
}

/**
 * Options for power assertion creation
 */
export interface PowerAssertionOptions {
  type: PowerAssertionType;
  name: string;
  timeout: number; // timeout in seconds
  details?: string;
}

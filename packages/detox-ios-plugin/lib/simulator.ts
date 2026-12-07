/** Whether `udid` belongs to a simulator known to CoreSimulator (`auto` and real-device UDIDs are not). */
export async function isSimulatorUdid(udid: string): Promise<boolean> {
  // Lazy: loads the native addon only when a udid has to be checked
  const {NativeSimctl} = await import('@appium/coresim');
  const devices = await new NativeSimctl().getDevices();
  return devices.some((d) => d.udid.toLowerCase() === udid.toLowerCase());
}

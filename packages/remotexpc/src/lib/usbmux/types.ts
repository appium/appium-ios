/**
 * Interface for device properties
 */
export interface DeviceProperties {
  ConnectionSpeed: number;
  ConnectionType: string;
  DeviceID: number;
  LocationID: number;
  ProductID: number;
  SerialNumber: string;
  USBSerialNumber: string;
}

/**
 * Interface for a device
 */
export interface Device {
  DeviceID: number;
  MessageType: string;
  Properties: DeviceProperties;
}

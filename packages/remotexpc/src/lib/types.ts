/**
 * Foundation type definitions (plist, XPC, tunnel, lockdown) of the appium-ios-remotexpc library.
 * Service-facing interfaces live in `services/types.ts`.
 */
/**
 * Options for launching a process
 */
export interface ProcessLaunchOptions {
  /** The bundle identifier of the app to launch */
  bundleId: string;
  /** Command line arguments to pass to the process */
  arguments?: string[];
  /** Environment variables to set for the process */
  environment?: Record<string, string>;
  /** Whether to kill an existing instance of the process */
  killExisting?: boolean;
  /** Whether to start the process in a suspended state */
  startSuspended?: boolean;
  /** Additional options to pass to the launch command */
  extraOptions?: Record<string, any>;
}

/**
 * Event received from a running process
 */
export interface OutputReceivedEvent {
  /** The process identifier */
  pid: number;
  /** The output message content */
  message: string;
  /** Timestamp of the event (Mach absolute time) */
  timestamp?: bigint;
  /** Parsed Date object if timestamp is available */
  date?: Date;
}

/**
 * UID (Unique Identifier) interface for plist references
 * Used in NSKeyedArchiver format
 */
export interface IPlistUID {
  value: number;
}

export type PlistValue =
  | string
  | number
  | bigint
  | boolean
  | Date
  | Buffer
  | IPlistUID
  | PlistArray
  | PlistDictionary
  | null;

/**
 * Represents an array in a plist
 */
export type PlistArray = Array<PlistValue>;

/**
 * Represents a dictionary in a plist
 */
export interface PlistDictionary {
  [key: string]: PlistValue;
}

/**
 * Device information payload returned by lockdownd `GetValue` without a key/domain.
 * Known fields are optional because availability differs across devices and iOS versions.
 */
export interface LockdownDeviceInfo {
  /** Activation status, for example `Activated`. */
  ActivationState?: string;
  /** Baseband status string, for example `NoTelephonyCapabilty`. */
  BasebandStatus?: string;
  /** Bluetooth MAC address, for example `20:1a:94:ca:c7:f7`. */
  BluetoothAddress?: string;
  /** Numeric board identifier, for example `24`. */
  BoardId?: number;
  /** Boot session UUID, for example `A60280C7-...`. */
  BootSessionID?: string;
  /** Whether the device is considered bricked. */
  BrickState?: boolean;
  /** iOS build version, for example `23D8133`. */
  BuildVersion?: string;
  /** CPU architecture, for example `arm64e`. */
  CPUArchitecture?: string;
  /** Numeric SoC/chip identifier. */
  ChipID?: number;
  /** Device class, for example `iPad` or `iPhone`. */
  DeviceClass?: string;
  /** Device color code/string. */
  DeviceColor?: string;
  /** User-visible device name, for example `iPad von Galyna`. */
  DeviceName?: string;
  /** Numeric die identifier. */
  DieID?: number;
  /** Ethernet MAC address when present. */
  EthernetAddress?: string;
  /** Bootloader/firmware version, for example `iBoot-...`. */
  FirmwareVersion?: string;
  /** Hardware model identifier, for example `J181AP`. */
  HardwareModel?: string;
  /** Hardware platform identifier, for example `t8030`. */
  HardwarePlatform?: string;
  /** Whether SiDP is present/enabled. */
  HasSiDP?: boolean;
  /** Whether a host is currently attached. */
  HostAttached?: boolean;
  /** Human-readable iOS version string, for example `26.3.1 (a)`. */
  HumanReadableProductVersionString?: string;
  /** Main logic board serial number. */
  MLBSerialNumber?: string;
  /** Marketing model number. */
  ModelNumber?: string;
  /** Non-volatile RAM dictionary; keys and value shapes may vary by device. */
  NonVolatileRAM?: PlistDictionary;
  /** Pair record protection class value. */
  PairRecordProtectionClass?: number;
  /** Partitioning type, for example `GUID_partition_scheme`. */
  PartitionType?: string;
  /** Whether device is passcode/password protected. */
  PasswordProtected?: boolean;
  /** Product family name, usually `iPhone OS`. */
  ProductName?: string;
  /** Product type identifier, for example `iPad12,1`. */
  ProductType?: string;
  /** Platform version string, for example `26.3.1`. */
  ProductVersion?: string;
  /** Whether this is a production SoC. */
  ProductionSOC?: boolean;
  /** Lockdown protocol version, usually `2`. */
  ProtocolVersion?: string;
  /** Region info code, for example `FD/A`. */
  RegionInfo?: string;
  /** Device serial number. */
  SerialNumber?: string;
  /** Opaque software behavior blob/dictionary. */
  SoftwareBehavior?: PlistValue;
  /** Software bundle version string. */
  SoftwareBundleVersion?: string;
  /** Supported family IDs, for example `[1, 2]`. */
  SupportedDeviceFamilies?: number[];
  /** Whether telephony is supported. */
  TelephonyCapability?: boolean;
  /** Unix timestamp in seconds (float), for example `1774293982.973307`. */
  TimeIntervalSince1970?: number;
  /** IANA timezone identifier, for example `Europe/Berlin`. */
  TimeZone?: string;
  /** Timezone offset from UTC in seconds, for example `3600`. */
  TimeZoneOffsetFromUTC?: number;
  /** Whether a trusted host is currently attached. */
  TrustedHostAttached?: boolean;
  /** Device unique chip identifier. */
  UniqueChipID?: number;
  /** Device UDID, for example `0000XXXX-...`. */
  UniqueDeviceID?: string;
  /** Whether Raptor cert chain is used. */
  UseRaptorCerts?: boolean;
  /** Whether 24-hour clock format is enabled. */
  Uses24HourClock?: boolean;
  /** Wi-Fi MAC address. */
  WiFiAddress?: string;
  /** Wireless board serial number. */
  WirelessBoardSerialNumber?: string;
  /** Additional lockdownd fields that vary by device/iOS version. */
  [key: string]: PlistValue | undefined;
}

/**
 * Represents a message that can be sent or received via plist
 */
export type PlistMessage = PlistDictionary;

/**
 * Represents an object with no own properties
 */
export type EmptyObject = Record<string, never>;

/**
 * A 16-byte UUID value in the XPC protocol (`XPC_TYPE_UUID`).
 *
 * XPC distinguishes a UUID from arbitrary `data`, and some services reject a
 * `data` value where a UUID is expected, so UUIDs must be marked explicitly on
 * encode. Implemented by {@link XPCUUID}.
 */
export interface IXPCUUID {
  /** The raw 16 bytes, in big-endian (RFC 4122 textual) order. */
  readonly uuidBytes: Buffer;
}

/**
 * Represents a value that can be encoded in XPC protocol
 */
export type XPCValue =
  | string
  | number
  | bigint
  | boolean
  | Date
  | Buffer
  | Uint8Array
  | IXPCUUID
  | XPCArray
  | XPCDictionary
  | null;

/**
 * Represents an array in XPC protocol
 */
export type XPCArray = Array<XPCValue>;

/**
 * Represents a dictionary in XPC protocol
 */
export interface XPCDictionary {
  [key: string]: XPCValue;
}

/**
 * Represents a callback function for handling responses
 */
export type ResponseCallback<T> = (data: T) => void;

/** RSD service catalog published by tunnel-creation after discover-and-close. */
export type TunnelServiceCatalog = Record<string, {port: string}>;

export interface TunnelRegistryEntry {
  /** Unique device identifier */
  udid: string;
  /** Numeric device ID */
  deviceId: number;
  /** IP address of the tunnel */
  address: string;
  /** Remote Service Discovery (RSD) port number */
  rsdPort: number;
  /** RSD service name → port map (required once tunnel is ready) */
  services: TunnelServiceCatalog;
  /** Epoch ms when the service catalog was last refreshed */
  catalogUpdatedAt?: number;
  /** Type of connection (e.g., 'USB', 'Network') */
  connectionType: string;
  /** Product identifier of the device */
  productId: number;
  /** Timestamp when the tunnel was created (milliseconds since epoch) */
  createdAt: number;
  /** Timestamp when the tunnel was last updated (milliseconds since epoch) */
  lastUpdated: number;
}

export interface TunnelRegistry {
  /** Map of UDID to tunnel registry entries */
  tunnels: Record<string, TunnelRegistryEntry>;
  /** Metadata about the registry */
  metadata: {
    /** ISO 8601 timestamp of last registry update */
    lastUpdated: string;
    /** Total number of tunnels in the registry */
    totalTunnels: number;
    /** Number of currently active tunnels */
    activeTunnels: number;
  };
}

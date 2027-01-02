import {
  type StartServiceOptions,
  resolveServiceTransport,
  resolveServiceTransportWithPort,
} from './lib/service-transport/index.js';
import {
  DEFAULT_TUNNEL_SERVICE_WAIT_MS,
  resolveTunnelService,
  resolveTunnelServicePorts,
} from './lib/tunnel/tunnel-service-resolver.js';
import {AccessibilityAuditService} from './services/ios/accessibility-audit/index.js';
import {AfcService} from './services/ios/afc/index.js';
import {AmfiService} from './services/ios/amfi/index.js';
import {AppService} from './services/ios/app-service/index.js';
import {type Service} from './services/ios/base-service.js';
import {CompanionProxyService} from './services/ios/companion-proxy/index.js';
import {ConfigurationService} from './services/ios/configuration/index.js';
import {CrashReportsService} from './services/ios/crash-reports/index.js';
import {DeviceControlService} from './services/ios/device-control/index.js';
import {CoreDeviceInfoService} from './services/ios/device-info/index.js';
import DiagnosticsService from './services/ios/diagnostic-service/index.js';
import {DisplayService} from './services/ios/display/index.js';
import {DVTSecureSocketProxyService} from './services/ios/dvt/index.js';
import {ActivityTraceTap} from './services/ios/dvt/instruments/activity-trace-tap.js';
import {ApplicationListing} from './services/ios/dvt/instruments/application-listing.js';
import {ConditionInducer} from './services/ios/dvt/instruments/condition-inducer.js';
import {DeviceInfo} from './services/ios/dvt/instruments/device-info.js';
import {EnergyMonitor} from './services/ios/dvt/instruments/energy-monitor.js';
import {Graphics} from './services/ios/dvt/instruments/graphics.js';
import {LocationSimulation} from './services/ios/dvt/instruments/location-simulation.js';
import {NetworkMonitor} from './services/ios/dvt/instruments/network-monitor.js';
import {Notifications} from './services/ios/dvt/instruments/notifications.js';
import {ProcessControl} from './services/ios/dvt/instruments/process-control.js';
import {Screenshot} from './services/ios/dvt/instruments/screenshot.js';
import {Sysmontap} from './services/ios/dvt/instruments/sysmontap.js';
import {CoreDeviceFileService, type FileServiceSessionOptions} from './services/ios/file-service/index.js';
import {HidIndigoService} from './services/ios/hid-indigo/index.js';
import {HouseArrestService} from './services/ios/house-arrest/index.js';
import {InstallationProxyService} from './services/ios/installation-proxy/index.js';
import {MisagentService} from './services/ios/misagent/index.js';
import {MobileConfigService} from './services/ios/mobile-config/index.js';
import {MobileImageMounterService} from './services/ios/mobile-image-mounter/index.js';
import {NotificationProxyService} from './services/ios/notification-proxy/index.js';
import {PasteboardService} from './services/ios/pasteboard/index.js';
import {PowerAssertionService} from './services/ios/power-assertion/index.js';
import {SpringBoardService} from './services/ios/springboard-service/index.js';
import SyslogService from './services/ios/syslog-service/index.js';
import {DvtTestmanagedProxyService} from './services/ios/testmanagerd/index.js';
import {WebInspectorService} from './services/ios/webinspector/index.js';
import {ZipConduitService} from './services/ios/zipconduit/index.js';
import type {DVTInstruments, SyslogService as SyslogServiceType, XCTestServices} from './services/types.js';

export {getAvailableDevices, getTunnelForDevice} from './lib/tunnel/tunnel-availability.js';
export {getAvailableTransports} from './lib/service-transport/index.js';

const SERVICE_WAIT_MS = DEFAULT_TUNNEL_SERVICE_WAIT_MS;
const TUNNEL_RESOLVERS = {resolveTunnelService, resolveTunnelServicePorts};

/**
 * Start the diagnostics service for the given device UDID.
 */
export async function startDiagnosticsService(
  udid: string,
  options?: StartServiceOptions,
): Promise<DiagnosticsService> {
  const transport = await resolveServiceTransport(
    udid,
    DiagnosticsService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new DiagnosticsService(udid, {transport});
}

/**
 * Start the companion proxy service for the given device UDID.
 */
export async function startCompanionProxyService(udid: string): Promise<CompanionProxyService> {
  await requireCatalogService(udid, CompanionProxyService.RSD_SERVICE_NAME);
  return new CompanionProxyService(udid);
}

/**
 * Start the notification proxy service for the given device UDID.
 */
export async function startNotificationProxyService(
  udid: string,
  options?: StartServiceOptions,
): Promise<NotificationProxyService> {
  const transport = await resolveServiceTransport(
    udid,
    NotificationProxyService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new NotificationProxyService(udid, {transport});
}

/**
 * Start the mobile configuration service for the given device UDID.
 */
export async function startMobileConfigService(
  udid: string,
  options?: StartServiceOptions,
): Promise<MobileConfigService> {
  const transport = await resolveServiceTransport(
    udid,
    MobileConfigService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new MobileConfigService(udid, {transport});
}

/**
 * Start the mobile image mounter service for the given device UDID.
 */
export async function startMobileImageMounterService(udid: string): Promise<MobileImageMounterService> {
  await requireCatalogService(udid, MobileImageMounterService.RSD_SERVICE_NAME);
  return new MobileImageMounterService(udid);
}

/**
 * Start the SpringBoard service for the given device UDID.
 */
export async function startSpringboardService(udid: string): Promise<SpringBoardService> {
  await requireCatalogService(udid, SpringBoardService.RSD_SERVICE_NAME);
  return new SpringBoardService(udid);
}

/**
 * Start the misagent service for the given device UDID.
 */
export async function startMisagentService(udid: string): Promise<MisagentService> {
  await requireCatalogService(udid, MisagentService.RSD_SERVICE_NAME);
  return new MisagentService(udid);
}

/**
 * Start the power assertion service for the given device UDID.
 */
export async function startPowerAssertionService(udid: string): Promise<PowerAssertionService> {
  await requireCatalogService(udid, PowerAssertionService.RSD_SERVICE_NAME);
  return new PowerAssertionService(udid);
}

/**
 * Start the AMFI service (Developer Mode control) for the given device UDID.
 */
export async function startAmfiService(udid: string): Promise<AmfiService> {
  await requireCatalogService(udid, AmfiService.RSD_SERVICE_NAME);
  await requireCatalogService(udid, MobileImageMounterService.RSD_SERVICE_NAME);
  return new AmfiService(udid);
}

/**
 * Start the CoreDevice HID Indigo service for the given device UDID.
 */
export async function startHidIndigoService(udid: string): Promise<HidIndigoService> {
  await requireCatalogService(udid, HidIndigoService.RSD_SERVICE_NAME);
  return new HidIndigoService(udid);
}

/**
 * Start the CoreDevice AppService for the given device UDID.
 *
 * Provides app and process management (list apps, launch apps, list processes,
 * signal processes, uninstall apps) over RemoteXPC.
 */
export async function startAppService(udid: string): Promise<AppService> {
  await requireCatalogService(udid, AppService.RSD_SERVICE_NAME);
  return new AppService(udid);
}

/**
 * Start the CoreDevice pasteboard service for the given device UDID.
 */
export async function startPasteboardService(udid: string): Promise<PasteboardService> {
  await requireCatalogService(udid, PasteboardService.RSD_SERVICE_NAME);
  return new PasteboardService(udid);
}

/**
 * Start the CoreDevice DeviceInfo service for the given device UDID.
 *
 * Queries device identity and state (device/display info, lock state, and
 * MobileGestalt values) over RemoteXPC — the backend used by `devicectl`.
 */
export async function startCoreDeviceInfoService(udid: string): Promise<CoreDeviceInfoService> {
  await requireCatalogService(udid, CoreDeviceInfoService.RSD_SERVICE_NAME);
  return new CoreDeviceInfoService(udid);
}

/**
 * Start the accessibility audit service for the given device UDID — the DTX
 * backend behind Xcode's Accessibility Inspector. Exposes the device's
 * accessibility settings and audit catalogue.
 */
export async function startAccessibilityAuditService(udid: string): Promise<AccessibilityAuditService> {
  await requireCatalogService(udid, AccessibilityAuditService.RSD_SERVICE_NAME);
  return AccessibilityAuditService.start(udid);
}

/**
 * Start the CoreDevice device-control service for the given device UDID.
 */
export async function startDeviceControlService(udid: string): Promise<DeviceControlService> {
  await requireCatalogService(udid, DeviceControlService.RSD_SERVICE_NAME);
  return new DeviceControlService(udid);
}

/**
 * Start the CoreDevice file service for the given device UDID.
 *
 * Lists, downloads, uploads, removes, renames files and creates directories in
 * one domain of the device (for example an app's data container) over RemoteXPC
 * — the backend of `devicectl device info files` and `devicectl device copy
 * from`/`to`. Call `close()` on the result when done.
 *
 * @param sessionOptions The domain (and its identifier and user) that the
 * service's paths are relative to.
 */
export async function startCoreDeviceFileService(
  udid: string,
  sessionOptions: FileServiceSessionOptions,
): Promise<CoreDeviceFileService> {
  await requireCatalogServices(udid, [CoreDeviceFileService.RSD_SERVICE_NAME, CoreDeviceFileService.DATA_SERVICE_NAME]);
  return new CoreDeviceFileService(udid, sessionOptions);
}

/**
 * Start the CoreDevice configuration service for the given device UDID.
 *
 * Reads and writes appearance and accessibility knobs (dark/light mode, Dynamic
 * Type text size, Reduce Motion / Transparency, Increase Contrast, color
 * filters, layout-debug borders, iOS 26 liquid-glass opacity) over RemoteXPC.
 */
export async function startConfigurationService(udid: string): Promise<ConfigurationService> {
  await requireCatalogService(udid, ConfigurationService.RSD_SERVICE_NAME);
  return new ConfigurationService(udid);
}

/**
 * Start the CoreDevice display service for the given device UDID.
 *
 * Negotiates live HEVC screen and system-audio streams over RTP — the backend
 * behind Xcode's device mirroring. Streaming requires iOS 27.0+; the capability
 * queries work on older versions, so check
 * {@link DisplayService.isStreamingSupported} first.
 */
export async function startDisplayService(udid: string): Promise<DisplayService> {
  await requireCatalogService(udid, DisplayService.RSD_SERVICE_NAME);
  return new DisplayService(udid);
}

const RSD_SYSLOG_BINARY_SERVICE_NAME = 'com.apple.os_trace_relay.shim.remote';
const RSD_SYSLOG_TEXT_SERVICE_NAME = 'com.apple.syslog_relay.shim.remote';

/** Options for {@link startXCTestServices}. */
export interface StartXCTestServicesOptions {
  /** Also resolve and return an InstallationProxyService for app lookup. */
  includeInstallationProxy?: boolean;
}

/** Options for {@link startInstallationProxyService}. */
export interface StartInstallationProxyServiceOptions extends StartServiceOptions {
  /**
   * Request timeout in milliseconds. Defaults to 30 seconds, or to 2 minutes for a lookup that asks
   * for the disk usage. The first such lookup can take longer on a device with many apps.
   */
  timeout?: number;
}

/**
 * Start the syslog service for the given device UDID.
 * Validates the os_trace_relay shim is present in the tunnel catalog.
 */
export async function startSyslogService(udid: string): Promise<SyslogServiceType> {
  await requireCatalogService(udid, RSD_SYSLOG_BINARY_SERVICE_NAME);
  return new SyslogService(udid);
}

/**
 * Resolve the syslog binary service (os_trace_relay RemoteXPC shim).
 */
export async function startSyslogBinaryService(
  udid: string,
): Promise<{syslogService: SyslogServiceType; serviceDescriptor: Service}> {
  return startSyslogWithServiceName(udid, RSD_SYSLOG_BINARY_SERVICE_NAME, {transport: 'tunnel'});
}

/**
 * Resolve the syslog text-relay service (iOS 18+ RemoteXPC shim).
 */
export async function startSyslogTextService(
  udid: string,
  options?: StartServiceOptions,
): Promise<{syslogService: SyslogServiceType; serviceDescriptor: Service}> {
  return startSyslogWithServiceName(udid, RSD_SYSLOG_TEXT_SERVICE_NAME, options);
}

/**
 * Start AFC service over RemoteXPC shim.
 */
export async function startAfcService(udid: string, options?: StartServiceOptions): Promise<AfcService> {
  const transport = await resolveServiceTransport(
    udid,
    AfcService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new AfcService(udid, undefined, undefined, {transport});
}

/**
 * Start streaming zip_conduit service over RemoteXPC shim.
 */
export async function startZipConduitService(udid: string, options?: StartServiceOptions): Promise<ZipConduitService> {
  const transport = await resolveServiceTransport(
    udid,
    ZipConduitService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new ZipConduitService(udid, {transport});
}

/**
 * Start CrashReportsService over RemoteXPC shim.
 */
export async function startCrashReportsService(udid: string): Promise<CrashReportsService> {
  await requireCatalogServices(udid, [
    CrashReportsService.RSD_COPY_MOBILE_NAME,
    CrashReportsService.RSD_CRASH_MOVER_NAME,
  ]);
  return new CrashReportsService(udid);
}

/**
 * Start the house arrest service for the given device UDID.
 */
export async function startHouseArrestService(
  udid: string,
  options?: StartServiceOptions,
): Promise<HouseArrestService> {
  const transport = await resolveServiceTransport(
    udid,
    HouseArrestService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new HouseArrestService(udid, {transport});
}

/**
 * Start the installation proxy service for the given device UDID.
 */
export async function startInstallationProxyService(
  udid: string,
  options?: StartInstallationProxyServiceOptions,
): Promise<InstallationProxyService> {
  const transport = await resolveServiceTransport(
    udid,
    InstallationProxyService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new InstallationProxyService(udid, {transport, timeout: options?.timeout});
}

/**
 * Start the web inspector service for the given device UDID.
 */
export async function startWebInspectorService(
  udid: string,
  options?: StartServiceOptions,
): Promise<WebInspectorService> {
  const transport = await resolveServiceTransport(
    udid,
    WebInspectorService.RSD_SERVICE_NAME,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  return new WebInspectorService(udid, {transport});
}

/**
 * Start the DVT secure socket proxy service and instrument clients.
 */
export async function startDVTService(udid: string): Promise<DVTInstruments> {
  await requireCatalogService(udid, DVTSecureSocketProxyService.RSD_SERVICE_NAME);

  const dvtService = new DVTSecureSocketProxyService(udid);
  await dvtService.connect();

  return {
    dvtService,
    locationSimulation: new LocationSimulation(dvtService),
    conditionInducer: new ConditionInducer(dvtService),
    screenshot: new Screenshot(dvtService),
    appListing: new ApplicationListing(dvtService),
    graphics: new Graphics(dvtService),
    deviceInfo: new DeviceInfo(dvtService),
    notification: new Notifications(dvtService),
    networkMonitor: new NetworkMonitor(dvtService),
    processControl: new ProcessControl(dvtService),
    sysmontap: new Sysmontap(dvtService),
    energyMonitor: new EnergyMonitor(dvtService),
    activityTraceTap: new ActivityTraceTap(dvtService),
  };
}

/**
 * Start the testmanagerd service for the given device UDID.
 */
export async function startTestmanagerdService(udid: string): Promise<DvtTestmanagedProxyService> {
  await requireCatalogService(udid, DvtTestmanagedProxyService.RSD_SERVICE_NAME);

  const testmanagerdService = new DvtTestmanagedProxyService(udid);
  await testmanagerdService.connect();
  return testmanagerdService;
}

/**
 * Start all services needed for an XCTest session using one registry catalog read.
 */
export async function startXCTestServices(udid: string, options?: StartXCTestServicesOptions): Promise<XCTestServices> {
  const serviceNames = [DvtTestmanagedProxyService.RSD_SERVICE_NAME, DVTSecureSocketProxyService.RSD_SERVICE_NAME];
  if (options?.includeInstallationProxy) {
    serviceNames.push(InstallationProxyService.RSD_SERVICE_NAME);
  }
  await requireCatalogServices(udid, serviceNames);

  let execTestmanagerd: DvtTestmanagedProxyService | null = null;
  let controlTestmanagerd: DvtTestmanagedProxyService | null = null;
  let dvtService: DVTSecureSocketProxyService | null = null;
  let installationProxy: InstallationProxyService | undefined;
  try {
    execTestmanagerd = new DvtTestmanagedProxyService(udid);
    await execTestmanagerd.connect();

    controlTestmanagerd = new DvtTestmanagedProxyService(udid);
    await controlTestmanagerd.connect();

    dvtService = new DVTSecureSocketProxyService(udid);
    await dvtService.connect();

    if (options?.includeInstallationProxy) {
      installationProxy = new InstallationProxyService(udid);
    }
  } catch (err) {
    installationProxy?.close();
    await dvtService?.close().catch(() => {});
    await controlTestmanagerd?.close().catch(() => {});
    await execTestmanagerd?.close().catch(() => {});
    throw err;
  }

  const processControl = new ProcessControl(dvtService);

  return {
    execTestmanagerd,
    controlTestmanagerd,
    dvtService,
    processControl,
    installationProxy,
  };
}

async function requireCatalogService(udid: string, serviceName: string): Promise<void> {
  await resolveTunnelService(udid, serviceName, {waitMs: SERVICE_WAIT_MS});
}

async function requireCatalogServices(udid: string, serviceNames: string[]): Promise<void> {
  await resolveTunnelServicePorts(udid, serviceNames, {
    waitMs: SERVICE_WAIT_MS,
  });
}

async function startSyslogWithServiceName(
  udid: string,
  serviceName: string,
  options?: StartServiceOptions,
): Promise<{syslogService: SyslogServiceType; serviceDescriptor: Service}> {
  const {transport, tunnelPort} = await resolveServiceTransportWithPort(
    udid,
    serviceName,
    options?.transport,
    TUNNEL_RESOLVERS,
  );
  // The port is only meaningful for the tunnel; the usbmux transport starts the service itself
  return {
    syslogService: new SyslogService(udid, {transport}),
    serviceDescriptor: {serviceName, port: String(tunnelPort ?? 0)},
  };
}

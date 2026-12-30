import {getLogger} from '../logger.js';
import {RsdServiceCatalogClient} from '../remote-xpc/rsd-service-catalog-client.js';
import type {Service} from '../remote-xpc/service-catalog.js';
import type {TunnelServiceCatalog} from '../types.js';

const log = getLogger('TunnelRsdDiscovery');

const DEFAULT_SCOPE = {};
const IN_FLIGHT_BY_SCOPE = new WeakMap<object, Map<string, Promise<Service[]>>>();

/**
 * Open RSD, read the service catalog, and close. Concurrent calls share a lookup
 * when the UDID, address, RSD port and scope all match.
 *
 * @param scope - Reuse the same object for one tunnel. A fresh object starts a
 * separate lookup even at the same endpoint. Calls that omit it share a default scope.
 */
export async function discoverServices(
  udid: string,
  address: string,
  rsdPort: number,
  scope: object = DEFAULT_SCOPE,
): Promise<Service[]> {
  let inFlight = IN_FLIGHT_BY_SCOPE.get(scope);
  if (!inFlight) {
    inFlight = new Map();
    IN_FLIGHT_BY_SCOPE.set(scope, inFlight);
  }
  const key = JSON.stringify([udid, address, rsdPort]);
  const existing = inFlight.get(key);
  if (existing) {
    return existing;
  }

  const promise = discoverServicesOnce(address, rsdPort);
  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
}

/** Serialize RSD handshake services into registry catalog shape. */
export function servicesToCatalog(services: Service[]): TunnelServiceCatalog {
  return Object.fromEntries(services.map((service) => [service.serviceName, {port: service.port}]));
}

async function discoverServicesOnce(address: string, rsdPort: number): Promise<Service[]> {
  const remoteXPC = new RsdServiceCatalogClient([address, rsdPort]);
  try {
    await remoteXPC.connect();
    return remoteXPC.getServices();
  } finally {
    try {
      await remoteXPC.close();
    } catch (err) {
      log.warn(
        `RSD discovery close failed for ${address}:${rsdPort}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

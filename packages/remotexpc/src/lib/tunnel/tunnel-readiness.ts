import type {TunnelRegistryEntry} from '../types.js';

interface Waiter {
  resolve: (entry: TunnelRegistryEntry) => void;
  timer: NodeJS.Timeout;
}

/** A long poll reached its deadline before the device had a ready tunnel. */
export class TunnelReadinessTimeoutError extends Error {
  constructor() {
    super('NOT_READY');
    this.name = new.target.name;
  }
}

/**
 * In-process readiness coordination for long-poll GET /tunnels/:udid?waitMs=.
 * Lives in the tunnel-creation / registry server process only.
 */
export class TunnelReadinessCoordinator {
  private readonly waitersByUdid = new Map<string, Set<Waiter>>();

  /**
   * @deprecated This method used to reject existing waiters. It now has no effect,
   * so each waiter keeps its original deadline.
   * Call {@link resolveReady} when the tunnel is ready.
   */
  markPending(_udid: string): void {}

  /**
   * Wait for {@link resolveReady} to publish the entry for `udid`.
   * Rejects with {@link TunnelReadinessTimeoutError} if `waitMs` elapses first.
   */
  waitForReady(udid: string, waitMs: number): Promise<TunnelRegistryEntry> {
    return new Promise<TunnelRegistryEntry>((resolve, reject) => {
      const waiters = this.waitersByUdid.get(udid) ?? new Set<Waiter>();
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        if (!waiters.size) {
          this.waitersByUdid.delete(udid);
        }
        reject(new TunnelReadinessTimeoutError());
      }, waitMs);

      const waiter: Waiter = {resolve, timer};
      waiters.add(waiter);
      this.waitersByUdid.set(udid, waiters);
    });
  }

  /** Unblock all waiters for `udid` with the published registry entry. */
  resolveReady(udid: string, entry: TunnelRegistryEntry): void {
    const waiters = this.waitersByUdid.get(udid);
    if (!waiters) {
      return;
    }
    this.waitersByUdid.delete(udid);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(entry);
    }
  }
}

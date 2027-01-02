import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {type TestContext, describe, it} from 'node:test';

import type {PlistDictionary} from '../../../src/lib/types.js';
import type {ServiceConnection} from '../../../src/service-connection.js';
import {InstallationProxyService, MAX_BROWSE_DURATION_MS} from '../../../src/services/ios/installation-proxy/index.js';
import {
  type FakeShimDaemon,
  type ShimReply,
  holdFirstReply,
  startFakeShimDaemon,
} from '../../helpers/fake-shim-daemon.js';

const UDID = 'phone-udid';
const USER_APP = 'com.example.app';
const SYSTEM_APP = 'com.apple.Preferences';
const HIDDEN_APP = 'com.example.hidden';
const IPA_PATH = '/PublicStaging/app.ipa';
const DEFAULT_TIMEOUT_MS = 30_000;
const TIMED_OUT = /Timed out waiting for plist response/;
const CONNECTION_CLOSED = /Connection closed while waiting for plist response/;
const CLOSED_BEFORE_SENDING = /The installation proxy service was closed before the request was sent/;
const CALLED_FROM_PROGRESS_CALLBACK = /A progress callback cannot make another call on the same installation proxy/;

/** What the fake device knows about its apps. */
const INSTALLED_APPS: Record<string, PlistDictionary> = {
  [USER_APP]: {CFBundleIdentifier: USER_APP, ApplicationType: 'User', Path: '/private/var/Example.app'},
  [SYSTEM_APP]: {CFBundleIdentifier: SYSTEM_APP, ApplicationType: 'System', Path: '/Applications/Preferences.app'},
  [HIDDEN_APP]: {CFBundleIdentifier: HIDDEN_APP, ApplicationType: 'Hidden', Path: '/Applications/Hidden.app'},
};

/** Disk usage is only returned when it is asked for by name, and not every app has it. */
const DISK_USAGE: Record<string, PlistDictionary> = {
  [USER_APP]: {StaticDiskUsage: 1024, DynamicDiskUsage: 2048},
};

/**
 * InstallationProxyService that resolves its shim service to the fake daemon instead of a tunnel.
 */
class TestInstallationProxyService extends InstallationProxyService {
  /** The connections the service has opened, in the order they were ready. */
  readonly connections: ServiceConnection[] = [];

  constructor(
    private readonly port: number,
    timeout?: number,
  ) {
    super(UDID, timeout);
  }

  override async startLockdownService(serviceName: string, options?: Record<string, any>): Promise<ServiceConnection> {
    const connection = await super.startLockdownService(serviceName, options);
    this.connections.push(connection);
    return connection;
  }

  /** Whether the socket of each opened connection is destroyed. */
  destroyedSockets(): boolean[] {
    return this.connections.map((connection) => connection.getSocket().destroyed);
  }

  protected override async resolveServiceAddress(): Promise<[string, number]> {
    return ['127.0.0.1', this.port];
  }
}

/**
 * Answers a Lookup the way installation_proxy does. Only the `BundleIDs`, `ApplicationType`
 * and `ReturnAttributes` client options are honored, any other key is ignored. Hidden apps are
 * only returned when there is no `ApplicationType`.
 */
function lookupReply(request: PlistDictionary): PlistDictionary {
  if (request.Command !== 'Lookup') {
    return {Error: 'UnknownCommand'};
  }
  const {BundleIDs, ApplicationType, ReturnAttributes} = (request.ClientOptions ?? {}) as {
    BundleIDs?: string[];
    ApplicationType?: string;
    ReturnAttributes?: string[];
  };
  const result: PlistDictionary = {};
  for (const [bundleId, info] of Object.entries(INSTALLED_APPS)) {
    if (BundleIDs && !BundleIDs.includes(bundleId)) {
      continue;
    }
    const matchesType =
      ApplicationType === 'Any' ? info.ApplicationType !== 'Hidden' : ApplicationType === info.ApplicationType;
    if (ApplicationType !== undefined && !matchesType) {
      continue;
    }
    const known: PlistDictionary = {...info, ...DISK_USAGE[bundleId]};
    result[bundleId] = ReturnAttributes
      ? Object.fromEntries(ReturnAttributes.filter((name) => name in known).map((name) => [name, known[name]]))
      : info;
  }
  return {LookupResult: result, Status: 'Complete'};
}

/** Answers an Install with one progress message per status, and a Lookup with {@link lookupReply}. */
function installReply(...statuses: string[]): ShimReply {
  return (request) =>
    request.Command === 'Install' ? statuses.map((Status) => ({PercentComplete: 50, Status})) : lookupReply(request);
}

/** Starts a fake daemon and a service wired to it. Both are closed after the test, also when it hangs. */
async function startService(
  t: TestContext,
  reply: ShimReply = lookupReply,
  timeout?: number,
): Promise<{service: TestInstallationProxyService; daemon: FakeShimDaemon}> {
  const daemon = await startFakeShimDaemon(reply);
  const service = new TestInstallationProxyService(daemon.port, timeout);
  t.after(async () => {
    service.close();
    await daemon.close();
  });
  return {service, daemon};
}

describe('InstallationProxyService', function () {
  describe('lookup options', function () {
    it('sends the options that are set, under the names installation_proxy expects', async function (t) {
      const {service, daemon} = await startService(t);
      await service.lookup([USER_APP], {returnAttributes: ['Path'], applicationType: 'User'});
      await service.lookup([USER_APP], {bundleIDs: [SYSTEM_APP]});
      await service.lookup([], {bundleIDs: [SYSTEM_APP]});
      await service.lookup(undefined, {returnAttributes: undefined, applicationType: undefined});

      assert.deepEqual(
        daemon.requests.map((request) => request.ClientOptions),
        [
          {BundleIDs: [USER_APP], ReturnAttributes: ['Path'], ApplicationType: 'User'},
          {BundleIDs: [USER_APP]},
          {BundleIDs: [SYSTEM_APP]},
          {},
        ],
      );
    });

    it('returns hidden apps from getApps only when no type is given', async function (t) {
      const {service} = await startService(t);

      assert.deepEqual(await service.getApps(), INSTALLED_APPS);
      assert.deepEqual(Object.keys(await service.getApps(undefined, false, [HIDDEN_APP])), [HIDDEN_APP]);
      assert.deepEqual(Object.keys(await service.getApps('Any')), [USER_APP, SYSTEM_APP]);
    });

    it('returns the default attributes and the sizes that an app has from getApps with sizes', async function (t) {
      const {service} = await startService(t);

      assert.deepEqual(await service.getApps('Any', true), {
        [USER_APP]: {
          CFBundleIdentifier: USER_APP,
          ApplicationType: 'User',
          StaticDiskUsage: 1024,
          DynamicDiskUsage: 2048,
        },
        [SYSTEM_APP]: {CFBundleIdentifier: SYSTEM_APP, ApplicationType: 'System'},
      });
    });
  });

  describe('lookup timeout', function () {
    for (const {name, sizes, timeout, expected} of [
      {name: 'is 30 seconds without sizes', sizes: false, timeout: undefined, expected: DEFAULT_TIMEOUT_MS},
      {name: 'is 2 minutes with sizes', sizes: true, timeout: undefined, expected: MAX_BROWSE_DURATION_MS},
      {name: 'is the one given to the service, also with sizes', sizes: true, timeout: 45_000, expected: 45_000},
    ]) {
      it(name, async function (t) {
        t.mock.timers.enable({apis: ['setTimeout']});
        const held = holdFirstReply(lookupReply);
        const {service} = await startService(t, held.reply, timeout);
        let isOver = false;
        const timedOut = assert.rejects(service.getApps('Any', sizes), TIMED_OUT).finally(() => {
          isOver = true;
        });
        await held.received;
        t.mock.timers.tick(expected - 1);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(isOver, false);

        t.mock.timers.tick(1);
        await timedOut;
      });
    }
  });

  describe('calls made at the same time', function () {
    it('run one by one on one connection', async function (t) {
      const installMessages: PlistDictionary[] = [
        {PercentComplete: 15, Status: 'CreatingStagingDirectory'},
        {PercentComplete: 90, Status: 'GeneratingApplicationMap'},
        {Status: 'Complete'},
      ];
      const {service} = await startService(t, (request) => {
        switch (request.Command) {
          case 'Install':
            return installMessages;
          case 'Browse':
            return {CurrentList: [INSTALLED_APPS[SYSTEM_APP]], Status: 'Complete'};
          default:
            return lookupReply(request);
        }
      });
      const progress: [number, string][] = [];
      const [, apps, browsed] = await Promise.all([
        service.install(IPA_PATH, {}, (percent, status) => {
          progress.push([percent, status]);
        }),
        service.lookup([USER_APP]),
        service.browse(),
      ]);

      assert.deepEqual(progress, [
        [15, 'CreatingStagingDirectory'],
        [90, 'GeneratingApplicationMap'],
      ]);
      assert.deepEqual(Object.keys(apps), [USER_APP]);
      assert.deepEqual(browsed, [INSTALLED_APPS[SYSTEM_APP]]);
      assert.equal(service.connections.length, 1);
    });

    it('do not use up their timeout while they wait', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      const {service} = await startService(t, held.reply);
      const sized = service.getApps('Any', true);
      await held.received;
      const short = service.isAppInstalled(SYSTEM_APP);
      // Lets the short lookup get as far as it can
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(MAX_BROWSE_DURATION_MS - 1);
      held.release();

      assert.deepEqual(Object.keys(await sized), [USER_APP, SYSTEM_APP]);
      assert.equal((await short).isInstalled, true);
    });
  });

  describe('calls made from a progress callback', function () {
    it('are rejected, and a call from outside still gets its turn', async function (t) {
      const {service, daemon} = await startService(t, installReply('Complete'));
      const install = service.install(IPA_PATH, {}, async () => {
        await assert.rejects(service.isAppInstalled(USER_APP), CALLED_FROM_PROGRESS_CALLBACK);
        await service.lookup([USER_APP]);
      });
      const waiting = service.lookup([SYSTEM_APP]);
      await assert.rejects(install, CALLED_FROM_PROGRESS_CALLBACK);

      assert.deepEqual(Object.keys(await waiting), [SYSTEM_APP]);
      assert.deepEqual(
        daemon.requests.map((request) => request.Command),
        ['Install', 'Lookup'],
      );
    });

    it('are rejected on each instance whose callback is still running', async function (t) {
      const {service} = await startService(t, installReply('Complete'));
      const {service: other} = await startService(t, installReply('Complete'));
      await service.install(IPA_PATH, {}, async () => {
        await other.install(IPA_PATH, {}, async () => {
          await assert.rejects(service.lookup(), CALLED_FROM_PROGRESS_CALLBACK);
          await assert.rejects(other.lookup(), CALLED_FROM_PROGRESS_CALLBACK);
        });
        // Only the first install still waits
        await assert.rejects(service.lookup(), CALLED_FROM_PROGRESS_CALLBACK);
        assert.deepEqual(Object.keys(await other.lookup([USER_APP])), [USER_APP]);
      });
    });

    it('wait for their turn when the callback is already over', async function (t) {
      const {service} = await startService(t, installReply('InstallingApplication', 'Complete'));
      const secondCallback = Promise.withResolvers<void>();
      let later: Promise<object> | undefined;
      await service.install(IPA_PATH, {}, () => {
        if (later) {
          secondCallback.resolve();
        } else {
          // Runs in the context of the first callback, while the second one is running
          later = secondCallback.promise.then(async () => await service.lookup([USER_APP]));
        }
      });

      assert.deepEqual(Object.keys((await later) ?? {}), [USER_APP]);
    });

    it('are tracked in one async context storage for all instances', async function (t) {
      // Node 22 keeps every storage that was used registered for the rest of the process
      const run = t.mock.method(AsyncLocalStorage.prototype, 'run');
      for (let i = 0; i < 2; i++) {
        const {service} = await startService(t, installReply('Complete'));
        await service.install(IPA_PATH, {}, () => {});
      }

      assert.equal(new Set(run.mock.calls.map((call) => call.this)).size, 1);
    });
  });

  describe('close', function () {
    it('closes a connection that is still being opened', async function (t) {
      const {service} = await startService(t);
      const connecting = assert.rejects(service.lookup([USER_APP]), CLOSED_BEFORE_SENDING);
      service.close();
      const next = service.lookup([SYSTEM_APP]);
      await connecting;

      assert.deepEqual(Object.keys(await next), [SYSTEM_APP]);
      // Only the connection of the first call is gone
      assert.equal(service.destroyedSockets().filter(Boolean).length, 1);
      assert.equal(service.connections.length, 2);
    });

    it('rejects the calls that run or wait, isAppInstalled too', async function (t) {
      const held = holdFirstReply(lookupReply);
      const {service, daemon} = await startService(t, held.reply);
      const running = assert.rejects(service.isAppInstalled(USER_APP), CONNECTION_CLOSED);
      await held.received;
      const waiting = [service.isAppInstalled(SYSTEM_APP), service.lookup([SYSTEM_APP])].map(
        async (call) => await assert.rejects(call, CLOSED_BEFORE_SENDING),
      );
      service.close();
      await Promise.all([running, ...waiting]);

      assert.equal(daemon.requests.length, 1);
      assert.equal((await service.isAppInstalled(SYSTEM_APP)).isInstalled, true);
    });

    it('lets a callback go on with a new connection, which the old install does not close', async function (t) {
      const {service} = await startService(t, installReply('InstallingApplication'));
      const install = service.install(IPA_PATH, {}, async () => {
        service.close();
        assert.deepEqual(Object.keys(await service.lookup([USER_APP])), [USER_APP]);
      });
      await assert.rejects(install, CONNECTION_CLOSED);

      assert.deepEqual(service.destroyedSockets(), [true, false]);
      assert.deepEqual(Object.keys(await service.lookup([SYSTEM_APP])), [SYSTEM_APP]);
      assert.equal(service.connections.length, 2);
    });
  });

  describe('connection after a failed request', function () {
    it('is replaced after a timeout, so the late reply is not read by the next lookup', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      const {service} = await startService(t, held.reply);
      const timedOut = assert.rejects(service.lookup([USER_APP]), TIMED_OUT);
      await held.received;
      const waiting = service.lookup([SYSTEM_APP]);
      t.mock.timers.tick(DEFAULT_TIMEOUT_MS);
      await timedOut;
      // Destroyed at once. A socket that is only ended stays open when the late reply is never read.
      assert.deepEqual(service.destroyedSockets(), [true]);
      held.release();

      assert.deepEqual(Object.keys(await waiting), [SYSTEM_APP]);
      assert.equal(service.connections.length, 2);
    });

    it('is kept when the device refuses a lookup', async function (t) {
      const {service} = await startService(t, (request, index) =>
        index === 0 ? {Error: 'LookupFailed'} : lookupReply(request),
      );
      // An earlier close() does not turn the refusal into an error
      service.close();

      assert.deepEqual(await service.isAppInstalled(USER_APP), {isInstalled: false});
      assert.equal((await service.isAppInstalled(USER_APP)).isInstalled, true);
      assert.equal(service.connections.length, 1);
    });
  });
});

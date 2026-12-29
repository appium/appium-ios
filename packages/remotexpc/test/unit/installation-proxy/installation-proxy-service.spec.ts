import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {once} from 'node:events';
import net, {type AddressInfo, type Socket} from 'node:net';
import {describe, it} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

import {framePlist} from '../../../src/lib/plist/plist-encoder.js';
import {PlistService} from '../../../src/lib/plist/plist-service.js';
import type {PlistDictionary} from '../../../src/lib/types.js';
import type {ServiceConnection} from '../../../src/service-connection.js';
import {
  DEFAULT_RETURN_ATTRIBUTES,
  InstallationProxyService,
  MAX_BROWSE_DURATION_MS,
} from '../../../src/services/ios/installation-proxy/index.js';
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
const DEFAULT_TIMEOUT_MS = 30_000;
const TIMED_OUT = /Timed out waiting for plist response/;
const CONNECTION_CLOSED = /Connection closed while waiting for plist response/;
const CLOSED_BEFORE_SENDING = /The installation proxy service was closed before the request was sent/;
const CALLED_FROM_PROGRESS_CALLBACK = /A progress callback cannot make another call on the same installation proxy/;

/** What the fake device knows about its apps. */
const INSTALLED_APPS: Record<string, PlistDictionary> = {
  [USER_APP]: {
    CFBundleIdentifier: USER_APP,
    CFBundleName: 'Example',
    CFBundleDisplayName: 'Example',
    CFBundleVersion: '42',
    CFBundleShortVersionString: '4.2',
    CFBundleExecutable: 'Example',
    ApplicationType: 'User',
    Path: '/private/var/containers/Bundle/Application/1/Example.app',
    Entitlements: {'application-identifier': `TEAM.${USER_APP}`},
  },
  [SYSTEM_APP]: {
    CFBundleIdentifier: SYSTEM_APP,
    CFBundleVersion: '1',
    CFBundleExecutable: 'Preferences',
    ApplicationType: 'System',
    Path: '/Applications/Preferences.app',
    Entitlements: {'application-identifier': SYSTEM_APP},
  },
  [HIDDEN_APP]: {
    CFBundleIdentifier: HIDDEN_APP,
    CFBundleVersion: '1',
    CFBundleExecutable: 'Hidden',
    ApplicationType: 'Hidden',
    Path: '/Applications/Hidden.app',
    Entitlements: {'application-identifier': HIDDEN_APP},
  },
};

/** Disk usage is only returned when it is asked for by name, and not every app has it. */
const DISK_USAGE: Record<string, PlistDictionary> = {
  [USER_APP]: {StaticDiskUsage: 1024, DynamicDiskUsage: 2048},
};

/**
 * InstallationProxyService that resolves its shim service to the fake daemon instead of a tunnel.
 */
class TestInstallationProxyService extends InstallationProxyService {
  /** Number of connections the service has started to open. */
  connects = 0;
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
    this.connects++;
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

/**
 * Runs `body` against a service wired to a fresh fake daemon, then tears both down.
 */
async function withService(
  body: (service: TestInstallationProxyService, daemon: FakeShimDaemon) => Promise<void>,
  reply: ShimReply = lookupReply,
  timeout?: number,
): Promise<void> {
  const daemon = await startFakeShimDaemon(reply);
  const service = new TestInstallationProxyService(daemon.port, timeout);
  try {
    await body(service, daemon);
  } finally {
    service.close();
    await daemon.close();
  }
}

describe('InstallationProxyService', function () {
  describe('lookup', function () {
    it('names the client options the way installation_proxy expects them', async function () {
      await withService(async (service, daemon) => {
        await service.lookup([USER_APP], {returnAttributes: ['CFBundleVersion'], applicationType: 'User'});

        assert.deepEqual(daemon.requests, [
          {
            Command: 'Lookup',
            ClientOptions: {
              BundleIDs: [USER_APP],
              ReturnAttributes: ['CFBundleVersion'],
              ApplicationType: 'User',
            },
          },
        ]);
      });
    });

    it('returns only the requested attributes', async function () {
      await withService(async (service) => {
        const apps = await service.lookup([USER_APP], {returnAttributes: ['CFBundleIdentifier', 'CFBundleVersion']});

        assert.deepEqual(apps, {[USER_APP]: {CFBundleIdentifier: USER_APP, CFBundleVersion: '42'}});
      });
    });

    it('returns only the apps of the requested type', async function () {
      await withService(async (service) => {
        const apps = await service.lookup(undefined, {applicationType: 'User'});

        assert.deepEqual(Object.keys(apps), [USER_APP]);
      });
    });

    it('accepts the bundle ids as an option', async function () {
      await withService(async (service) => {
        const apps = await service.lookup(undefined, {bundleIDs: [SYSTEM_APP]});

        assert.deepEqual(Object.keys(apps), [SYSTEM_APP]);
      });
    });

    it('prefers the bundle ids given as an argument', async function () {
      await withService(async (service, daemon) => {
        await service.lookup([USER_APP], {bundleIDs: [SYSTEM_APP]});
        await service.lookup([], {bundleIDs: [SYSTEM_APP]});

        assert.deepEqual(
          daemon.requests.map((request) => request.ClientOptions),
          [{BundleIDs: [USER_APP]}, {BundleIDs: [SYSTEM_APP]}],
        );
      });
    });

    it('sends no client option that was not set', async function () {
      await withService(async (service, daemon) => {
        await service.lookup([USER_APP], {returnAttributes: undefined, applicationType: undefined});
        await service.lookup();

        assert.deepEqual(
          daemon.requests.map((request) => request.ClientOptions),
          [{BundleIDs: [USER_APP]}, {}],
        );
      });
    });
  });

  describe('getApps', function () {
    it('returns only the apps of the requested type', async function () {
      await withService(async (service) => {
        assert.deepEqual(Object.keys(await service.getApps('User')), [USER_APP]);
        assert.deepEqual(Object.keys(await service.getApps('System')), [SYSTEM_APP]);
        assert.deepEqual(Object.keys(await service.getApps('Any')), [USER_APP, SYSTEM_APP]);
      });
    });

    it('returns hidden apps too when no type is given', async function () {
      await withService(async (service, daemon) => {
        assert.deepEqual(Object.keys(await service.getApps()), [USER_APP, SYSTEM_APP, HIDDEN_APP]);
        assert.deepEqual(Object.keys(await service.getApps(undefined, false, [HIDDEN_APP])), [HIDDEN_APP]);
        assert.deepEqual(Object.keys(await service.getApps(undefined, true)), [USER_APP, SYSTEM_APP, HIDDEN_APP]);

        assert.ok(daemon.requests.every(({ClientOptions}) => !('ApplicationType' in (ClientOptions as object))));
      });
    });

    it('returns the disk usage when sizes are requested', async function () {
      await withService(async (service) => {
        const apps = await service.getApps('Any', true, [USER_APP]);

        assert.equal(apps[USER_APP].StaticDiskUsage, 1024);
        assert.equal(apps[USER_APP].DynamicDiskUsage, 2048);
        assert.equal(apps[USER_APP].CFBundleIdentifier, USER_APP);
      });
    });

    it('returns apps without a disk usage when sizes are requested', async function () {
      await withService(async (service) => {
        const apps = await service.getApps('Any', true);

        assert.deepEqual(Object.keys(apps), [USER_APP, SYSTEM_APP]);
        assert.equal(apps[USER_APP].StaticDiskUsage, 1024);
        assert.equal(apps[USER_APP].DynamicDiskUsage, 2048);
        assert.ok(!('StaticDiskUsage' in apps[SYSTEM_APP]));
        assert.ok(!('DynamicDiskUsage' in apps[SYSTEM_APP]));
      });
    });

    it('returns only the default attributes and the disk usage when sizes are requested', async function () {
      await withService(async (service) => {
        const [withSizes, withoutSizes] = [await service.getApps('Any', true), await service.getApps()];

        assert.deepEqual(
          Object.keys(withSizes[USER_APP]).toSorted(),
          [...DEFAULT_RETURN_ATTRIBUTES, 'StaticDiskUsage', 'DynamicDiskUsage'].toSorted(),
        );
        assert.deepEqual(withoutSizes[USER_APP], INSTALLED_APPS[USER_APP]);
      });
    });
  });

  describe('lookup timeout', function () {
    it('waits longer than the default for a reply with sizes', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(async (service) => {
        const sized = service.getApps('Any', true);
        await held.received;
        t.mock.timers.tick(MAX_BROWSE_DURATION_MS - 1);
        held.release();

        assert.equal((await sized)[USER_APP].StaticDiskUsage, 1024);
      }, held.reply);
    });

    it('gives up on a reply with sizes in the end', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(async (service) => {
        const timedOut = assert.rejects(
          service.lookup([USER_APP], {returnAttributes: ['DynamicDiskUsage']}),
          new RegExp(`${TIMED_OUT.source} after ${MAX_BROWSE_DURATION_MS}ms`),
        );
        await held.received;
        t.mock.timers.tick(MAX_BROWSE_DURATION_MS);
        await timedOut;
      }, held.reply);
    });

    it('keeps the default for a reply without sizes', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(async (service) => {
        const timedOut = assert.rejects(service.getApps(), TIMED_OUT);
        await held.received;
        t.mock.timers.tick(DEFAULT_TIMEOUT_MS);
        await timedOut;
      }, held.reply);
    });

    it('uses the timeout given to the service for a reply with sizes too', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(
        async (service) => {
          const timedOut = assert.rejects(service.getApps('Any', true), TIMED_OUT);
          await held.received;
          t.mock.timers.tick(45_000);
          await timedOut;
        },
        held.reply,
        45_000,
      );
    });
  });

  describe('calls made at the same time', function () {
    it('opens one connection for all of them', async function () {
      await withService(async (service, daemon) => {
        const [first, second] = await Promise.all([service.lookup([USER_APP]), service.lookup([SYSTEM_APP])]);

        assert.deepEqual(Object.keys(first), [USER_APP]);
        assert.deepEqual(Object.keys(second), [SYSTEM_APP]);
        assert.equal(service.connects, 1);

        service.close();
        await daemon.settle();
        assert.equal(daemon.openConnections(), 0);
      });
    });

    it('does not start the timeout of a lookup that waits for a lookup with sizes', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(async (service) => {
        const sized = service.getApps('Any', true);
        await held.received;
        const short = service.isAppInstalled(SYSTEM_APP);
        // Lets the short lookup get as far as it can
        await new Promise((resolve) => setImmediate(resolve));
        t.mock.timers.tick(MAX_BROWSE_DURATION_MS - 1);
        held.release();

        assert.equal((await sized)[USER_APP].StaticDiskUsage, 1024);
        assert.equal((await short).isInstalled, true);
        assert.equal(service.connects, 1);
      }, held.reply);
    });

    it('does not hand a progress message of an install to a lookup', async function () {
      const installMessages: PlistDictionary[] = [
        {PercentComplete: 15, Status: 'CreatingStagingDirectory'},
        {PercentComplete: 50, Status: 'InstallingApplication'},
        {PercentComplete: 90, Status: 'GeneratingApplicationMap'},
        {Status: 'Complete'},
      ];
      const progress: [number, string][] = [];
      await withService(
        async (service) => {
          // Both calls below find this connection
          await service.lookup([SYSTEM_APP]);
          const [, apps] = await Promise.all([
            service.install('/PublicStaging/app.ipa', {}, (percent, status) => {
              progress.push([percent, status]);
            }),
            service.lookup([USER_APP]),
          ]);

          assert.deepEqual(Object.keys(apps), [USER_APP]);
          assert.deepEqual(progress, [
            [15, 'CreatingStagingDirectory'],
            [50, 'InstallingApplication'],
            [90, 'GeneratingApplicationMap'],
          ]);
          assert.equal(service.connects, 1);
        },
        (request) => (request.Command === 'Install' ? installMessages : lookupReply(request)),
      );
    });

    it('sends a request only when the call before it is over', async function () {
      await withService(
        async (service, daemon) => {
          let resumeInstall: () => void = () => {};
          const paused = new Promise<void>((resolve) => {
            resumeInstall = resolve;
          });
          let install: Promise<void> | undefined;
          await new Promise<void>((resolve) => {
            install = service.install('/PublicStaging/app.ipa', {}, () => {
              resolve();
              return paused;
            });
          });
          const lookup = service.lookup([USER_APP]);
          await daemon.settle();
          assert.deepEqual(
            daemon.requests.map((request) => request.Command),
            ['Install'],
          );
          resumeInstall();
          await install;

          assert.deepEqual(Object.keys(await lookup), [USER_APP]);
          assert.equal(service.connects, 1);
        },
        (request) =>
          request.Command === 'Install' ? {PercentComplete: 100, Status: 'Complete'} : lookupReply(request),
      );
    });
  });

  describe('calls made from a progress callback', function () {
    const completeInstall: ShimReply = (request) =>
      request.Command === 'Install' ? {PercentComplete: 100, Status: 'Complete'} : lookupReply(request);

    for (const [name, call] of [
      ['lookup', (service) => service.lookup([USER_APP])],
      ['isAppInstalled', (service) => service.isAppInstalled(USER_APP)],
      ['uninstall', (service) => service.uninstall(USER_APP)],
    ] as [string, (service: InstallationProxyService) => Promise<unknown>][]) {
      it(`fails an install that waits for ${name}`, async function () {
        await withService(async (service, daemon) => {
          const install = service.install('/PublicStaging/app.ipa', {timeoutMs: 200}, async () => {
            await call(service);
          });
          const waiting = service.lookup([SYSTEM_APP]);
          await assert.rejects(install, CALLED_FROM_PROGRESS_CALLBACK);

          // A call made outside of the callback still gets its turn
          assert.deepEqual(Object.keys(await waiting), [SYSTEM_APP]);
          assert.deepEqual(
            daemon.requests.map((request) => request.Command),
            ['Install', 'Lookup'],
          );
        }, completeInstall);
      });
    }

    it('lets the install go on when the callback handles the error', async function () {
      await withService(async (service) => {
        await service.install('/PublicStaging/app.ipa', {}, async () => {
          await assert.rejects(service.lookup([USER_APP]), CALLED_FROM_PROGRESS_CALLBACK);
        });

        assert.deepEqual(Object.keys(await service.lookup([USER_APP])), [USER_APP]);
        assert.equal(service.connects, 1);
      }, completeInstall);
    });

    it('queues a call that is made after the callback returned', async function () {
      await withService(
        async (service, daemon) => {
          let later: Promise<object> | undefined;
          await service.install('/PublicStaging/app.ipa', {}, async () => {
            if (later) {
              // Keeps the install running until the lookup below was made
              await delay(100);
              assert.equal(daemon.requests.length, 1);
              return;
            }
            later = delay(20).then(async () => await service.lookup([USER_APP]));
          });

          assert.deepEqual(Object.keys((await later) ?? {}), [USER_APP]);
          assert.equal(service.connects, 1);
        },
        (request) =>
          request.Command === 'Install'
            ? [
                {PercentComplete: 10, Status: 'CreatingStagingDirectory'},
                {PercentComplete: 100, Status: 'Complete'},
              ]
            : lookupReply(request),
      );
    });

    it('allows calls on another instance', async function () {
      await withService(async (service, daemon) => {
        const other = new TestInstallationProxyService(daemon.port);
        try {
          await service.install('/PublicStaging/app.ipa', {}, async () => {
            assert.deepEqual(Object.keys(await other.lookup([USER_APP])), [USER_APP]);
          });
        } finally {
          other.close();
        }
      }, completeInstall);
    });

    it('rejects a call on each instance whose callback is still running', async function () {
      await withService(async (service, daemon) => {
        const other = new TestInstallationProxyService(daemon.port);
        const rejected: Promise<void>[] = [];
        const expectRejected = (call: Promise<unknown>) =>
          rejected.push(assert.rejects(call, CALLED_FROM_PROGRESS_CALLBACK));
        try {
          await service.install('/PublicStaging/app.ipa', {}, async () => {
            await other.install('/PublicStaging/app.ipa', {}, () => {
              // Both installs wait for this callback
              expectRejected(service.lookup([USER_APP]));
              expectRejected(other.lookup([USER_APP]));
            });
            // Only the first install still waits
            expectRejected(service.lookup([USER_APP]));
            assert.deepEqual(Object.keys(await other.lookup([USER_APP])), [USER_APP]);
          });
          await Promise.all(rejected);

          assert.equal(rejected.length, 3);
          assert.deepEqual(Object.keys(await service.lookup([USER_APP])), [USER_APP]);
        } finally {
          other.close();
        }
      }, completeInstall);
    });

    it('queues a call that is made after the callback of another instance returned', async function () {
      await withService(async (service, daemon) => {
        const other = new TestInstallationProxyService(daemon.port);
        const otherIsOver = Promise.withResolvers<void>();
        const bothAreOver = Promise.withResolvers<void>();
        const later: Promise<object>[] = [];
        const rejected: Promise<void>[] = [];
        try {
          await service.install('/PublicStaging/app.ipa', {}, async () => {
            await other.install('/PublicStaging/app.ipa', {}, () => {
              // Both run in the context of this callback, but only after it returned
              later.push(
                otherIsOver.promise.then(async () => {
                  rejected.push(assert.rejects(service.lookup([USER_APP]), CALLED_FROM_PROGRESS_CALLBACK));
                  return await other.lookup([USER_APP]);
                }),
                bothAreOver.promise.then(async () => await service.lookup([SYSTEM_APP])),
              );
            });
            otherIsOver.resolve();
            assert.deepEqual(Object.keys(await later[0]), [USER_APP]);
          });
          bothAreOver.resolve();

          assert.deepEqual(Object.keys(await later[1]), [SYSTEM_APP]);
          await Promise.all(rejected);
          assert.equal(rejected.length, 1);
        } finally {
          other.close();
        }
      }, completeInstall);
    });

    it('uses one async context storage for all instances', async function (t) {
      // Node 22 keeps every storage that was used registered for the rest of the process
      const run = t.mock.method(AsyncLocalStorage.prototype, 'run');
      await withService(async (service, daemon) => {
        const other = new TestInstallationProxyService(daemon.port);
        try {
          await service.install('/PublicStaging/app.ipa', {}, () => {});
          await other.install('/PublicStaging/app.ipa', {}, () => {});
        } finally {
          other.close();
        }
      }, completeInstall);

      assert.equal(new Set(run.mock.calls.map((call) => call.this)).size, 1);
    });

    it('allows a call after the callback closed the service', async function () {
      await withService(async (service) => {
        let apps: object = {};
        const install = service.install('/PublicStaging/app.ipa', {}, async () => {
          service.close();
          apps = await service.lookup([USER_APP]);
        });
        await install;

        assert.deepEqual(Object.keys(apps), [USER_APP]);
        assert.equal(service.connects, 2);
      }, completeInstall);
    });

    it('rejects a call from the callback of an install that was made after close()', async function () {
      await withService(async (service) => {
        const rejected: Promise<void>[] = [];
        await service.install('/PublicStaging/app.ipa', {}, async () => {
          service.close();
          // The outer callback no longer counts for the service, but this one does
          await service.install('/PublicStaging/app.ipa', {}, () => {
            rejected.push(assert.rejects(service.lookup([USER_APP]), CALLED_FROM_PROGRESS_CALLBACK));
          });
        });
        await Promise.all(rejected);

        assert.equal(rejected.length, 1);
      }, completeInstall);
    });
  });

  describe('close', function () {
    it('closes a connection that is still being opened', async function () {
      await withService(async (service, daemon) => {
        const connecting = assert.rejects(service.lookup([USER_APP]), CLOSED_BEFORE_SENDING);
        service.close();
        const next = service.lookup([SYSTEM_APP]);
        await connecting;

        assert.deepEqual(Object.keys(await next), [SYSTEM_APP]);
        // Only the connection of the first call is gone
        assert.equal(service.connections.length, 2);
        assert.equal(service.destroyedSockets().filter(Boolean).length, 1);
        assert.deepEqual(Object.keys(await service.lookup([USER_APP])), [USER_APP]);
        assert.equal(service.connects, 2);

        service.close();
        await daemon.settle();
        assert.equal(daemon.openConnections(), 0);
      });
    });

    it('rejects the calls that wait for their turn', async function () {
      const held = holdFirstReply(lookupReply);
      await withService(async (service, daemon) => {
        const running = assert.rejects(service.lookup([USER_APP]), CONNECTION_CLOSED);
        await held.received;
        const waiting = [service.lookup([SYSTEM_APP]), service.browse(), service.uninstall(USER_APP)].map(
          async (call) => await assert.rejects(call, CLOSED_BEFORE_SENDING),
        );
        service.close();
        await Promise.all([running, ...waiting]);
        held.release();

        assert.equal(daemon.requests.length, 1);
        assert.deepEqual(Object.keys(await service.lookup([SYSTEM_APP])), [SYSTEM_APP]);
        assert.equal(service.connects, 2);
      }, held.reply);
    });
  });

  describe('isAppInstalled', function () {
    it('is rejected when close() comes while the connection is being opened', async function () {
      await withService(async (service, daemon) => {
        const connecting = assert.rejects(service.isAppInstalled(USER_APP), CLOSED_BEFORE_SENDING);
        service.close();
        await connecting;

        assert.equal(daemon.requests.length, 0);
      });
    });

    it('is rejected when close() comes while it runs or waits for its turn', async function () {
      const held = holdFirstReply(lookupReply);
      await withService(async (service, daemon) => {
        const running = assert.rejects(service.isAppInstalled(USER_APP), CONNECTION_CLOSED);
        await held.received;
        const waiting = assert.rejects(service.isAppInstalled(SYSTEM_APP), CLOSED_BEFORE_SENDING);
        service.close();
        await Promise.all([running, waiting]);
        held.release();

        assert.equal(daemon.requests.length, 1);
        assert.equal((await service.isAppInstalled(SYSTEM_APP)).isInstalled, true);
      }, held.reply);
    });

    it('reports an app as not installed when the lookup fails after an earlier close()', async function () {
      await withService(
        async (service) => {
          service.close();

          assert.deepEqual(await service.isAppInstalled(USER_APP), {isInstalled: false});
        },
        () => ({Error: 'LookupFailed'}),
      );
    });
  });

  describe('connection after a failed request', function () {
    it('does not hand the late reply of a timed out lookup to the next one', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(async (service) => {
        const timedOut = assert.rejects(service.lookup([USER_APP]), {
          message: `Timed out waiting for plist response after ${DEFAULT_TIMEOUT_MS}ms`,
        });
        await held.received;
        t.mock.timers.tick(DEFAULT_TIMEOUT_MS);
        await timedOut;
        held.release();

        assert.deepEqual(Object.keys(await service.lookup([SYSTEM_APP])), [SYSTEM_APP]);
        assert.equal(service.connects, 2);
      }, held.reply);
    });

    it('runs a lookup that waited for the failed one on a new connection', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(async (service) => {
        const timedOut = assert.rejects(service.lookup([USER_APP]), TIMED_OUT);
        await held.received;
        t.mock.timers.tick(DEFAULT_TIMEOUT_MS / 2);
        const waiting = service.lookup([SYSTEM_APP]);
        t.mock.timers.tick(DEFAULT_TIMEOUT_MS / 2);
        await timedOut;
        held.release();

        assert.deepEqual(Object.keys(await waiting), [SYSTEM_APP]);
        assert.equal(service.connects, 2);
      }, held.reply);
    });

    it('destroys the socket when the reply to a timed out lookup comes late', async function () {
      const sockets: Socket[] = [];
      const replied = Promise.withResolvers<void>();
      // Keeps its side open after the client ends, like a device that is still busy with the request
      const server = net.createServer({allowHalfOpen: true}, (socket) => {
        sockets.push(socket);
        const device = new PlistService(socket);
        void (async () => {
          await device.receivePlist();
          device.sendPlist({Request: 'RSDCheckin'});
          device.sendPlist({Request: 'StartService'});
          const request = await device.receivePlist();
          await once(socket, 'end');
          socket.end(framePlist(lookupReply(request)));
          replied.resolve();
        })();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const service = new TestInstallationProxyService((server.address() as AddressInfo).port, 200);
      try {
        await assert.rejects(service.lookup([USER_APP]), TIMED_OUT);
        await replied.promise;
        // Time for the late reply and the end of the stream to reach the client
        await delay(100);

        assert.deepEqual(service.destroyedSockets(), [true]);
      } finally {
        for (const connection of service.connections) {
          connection.getSocket().destroy();
        }
        for (const socket of sockets) {
          socket.destroy();
        }
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it('keeps the new connection when an older call fails later', async function () {
      await withService(
        async (service) => {
          let resumeInstall: () => void = () => {};
          const paused = new Promise<void>((resolve) => {
            resumeInstall = resolve;
          });
          let install: Promise<void> | undefined;
          await new Promise<void>((resolve) => {
            install = service.install('/PublicStaging/app.ipa', {}, () => {
              resolve();
              return paused;
            });
          });
          // The install is still busy with its progress callback
          service.close();
          await service.lookup([USER_APP]);
          resumeInstall();
          await assert.rejects(install!, CONNECTION_CLOSED);

          assert.deepEqual(Object.keys(await service.lookup([SYSTEM_APP])), [SYSTEM_APP]);
          assert.equal(service.connects, 2);
        },
        (request) =>
          request.Command === 'Install'
            ? {PercentComplete: 10, Status: 'CreatingStagingDirectory'}
            : lookupReply(request),
        500,
      );
    });

    for (const [name, run] of [
      ['browse', (service) => service.browse()],
      ['install', (service) => service.install('/PublicStaging/app.ipa')],
    ] as [string, (service: InstallationProxyService) => Promise<unknown>][]) {
      it(`reconnects after a timed out ${name}`, async function () {
        await withService(
          async (service) => {
            await assert.rejects(run(service), TIMED_OUT);

            assert.deepEqual(Object.keys(await service.lookup([USER_APP])), [USER_APP]);
            assert.equal(service.connects, 2);
          },
          (request) => (request.Command === 'Lookup' ? lookupReply(request) : {Status: 'InProgress'}),
          500,
        );
      });
    }

    it('reconnects after a progress callback that throws', async function () {
      const failure = new Error('callback failed');
      await withService(
        async (service) => {
          const install = service.install('/PublicStaging/app.ipa', {}, () => {
            throw failure;
          });
          await assert.rejects(install, (error) => error === failure);

          assert.deepEqual(Object.keys(await service.lookup([USER_APP])), [USER_APP]);
          assert.equal(service.connects, 2);
        },
        (request) =>
          request.Command === 'Lookup' ? lookupReply(request) : {PercentComplete: 10, Status: 'InProgress'},
      );
    });

    it('keeps the connection after a lookup the device refused', async function () {
      await withService(
        async (service) => {
          await assert.rejects(service.lookup([USER_APP]), {message: 'LookupFailed: No description'});

          assert.deepEqual(Object.keys(await service.lookup([USER_APP])), [USER_APP]);
          assert.equal(service.connects, 1);
        },
        (request, index) => (index === 0 ? {Error: 'LookupFailed'} : lookupReply(request)),
      );
    });
  });
});

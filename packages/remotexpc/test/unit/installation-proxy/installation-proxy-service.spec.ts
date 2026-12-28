import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {PlistDictionary} from '../../../src/lib/types.js';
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
  /** Number of connections the service has opened. */
  connects = 0;

  constructor(
    private readonly port: number,
    timeout?: number,
  ) {
    super(UDID, timeout);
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

    it('rejects a lookup that waits on the same connection', async function (t) {
      t.mock.timers.enable({apis: ['setTimeout']});
      const held = holdFirstReply(lookupReply);
      await withService(async (service) => {
        const timedOut = assert.rejects(service.lookup([USER_APP]), TIMED_OUT);
        await held.received;
        t.mock.timers.tick(DEFAULT_TIMEOUT_MS / 2);
        const inFlight = assert.rejects(service.lookup([SYSTEM_APP]), CONNECTION_CLOSED);
        t.mock.timers.tick(DEFAULT_TIMEOUT_MS / 2);
        await timedOut;
        held.release();
        await inFlight;

        assert.deepEqual(Object.keys(await service.lookup([SYSTEM_APP])), [SYSTEM_APP]);
        assert.equal(service.connects, 2);
      }, held.reply);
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
          // Fails while the install is still busy with its progress callback
          await assert.rejects(service.browse(), /BrowseFailed/);
          await service.lookup([USER_APP]);
          resumeInstall();
          await assert.rejects(install!, CONNECTION_CLOSED);

          assert.deepEqual(Object.keys(await service.lookup([SYSTEM_APP])), [SYSTEM_APP]);
          assert.equal(service.connects, 2);
        },
        (request) => {
          switch (request.Command) {
            case 'Install':
              return {PercentComplete: 10, Status: 'CreatingStagingDirectory'};
            case 'Browse':
              return {Error: 'BrowseFailed'};
            default:
              return lookupReply(request);
          }
        },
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

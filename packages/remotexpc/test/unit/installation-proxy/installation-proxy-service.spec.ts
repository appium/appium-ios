import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {PlistDictionary} from '../../../src/lib/types.js';
import {InstallationProxyService} from '../../../src/services/ios/installation-proxy/index.js';
import {type FakeShimDaemon, type ShimReply, startFakeShimDaemon} from '../../helpers/fake-shim-daemon.js';

const UDID = 'phone-udid';
const USER_APP = 'com.example.app';
const SYSTEM_APP = 'com.apple.Preferences';

/** What the fake device knows about its apps. */
const INSTALLED_APPS: Record<string, PlistDictionary> = {
  [USER_APP]: {
    CFBundleIdentifier: USER_APP,
    CFBundleVersion: '42',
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
};

/** Disk usage is only computed when it is asked for by name. */
const DISK_USAGE: PlistDictionary = {StaticDiskUsage: 1024, DynamicDiskUsage: 2048};

/**
 * InstallationProxyService that resolves its shim service to the fake daemon instead of a tunnel.
 */
class TestInstallationProxyService extends InstallationProxyService {
  constructor(private readonly port: number) {
    super(UDID);
  }

  protected override async resolveServiceAddress(): Promise<[string, number]> {
    return ['127.0.0.1', this.port];
  }
}

/**
 * Answers a Lookup the way installation_proxy does. Only the `BundleIDs`, `ApplicationType`
 * and `ReturnAttributes` client options are honored, any other key is ignored.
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
    if (ApplicationType !== undefined && ApplicationType !== 'Any' && ApplicationType !== info.ApplicationType) {
      continue;
    }
    const known: PlistDictionary = {...info, ...DISK_USAGE};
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
): Promise<void> {
  const daemon = await startFakeShimDaemon(reply);
  const service = new TestInstallationProxyService(daemon.port);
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
        assert.deepEqual(Object.keys(await service.getApps()), [USER_APP, SYSTEM_APP]);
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
  });
});

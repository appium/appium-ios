import assert from 'node:assert/strict';
import {arch} from 'node:os';
import path from 'node:path';
import {describe, beforeEach, afterEach, it} from 'node:test';

import {fs, plist, tempDir} from '@appium/support';
import sinon from 'sinon';

import {PLATFORM_NAME_IOS, PLATFORM_NAME_TVOS, PLATFORM_NAME_WATCHOS} from '../../lib/constants.js';
import {log} from '../../lib/logger.js';
import type {DeviceInfo} from '../../lib/types.js';
import {
  getXctestrunFilePath,
  getAdditionalRunContent,
  getXctestrunFileName,
  setXctestrunFile,
} from '../../lib/utils/index.js';

/** Checks that exactly one message mentions the removed value, and that it names the option that keeps it */
function assertLoggedOnce(messages: string[], removedValue: string, optionName: string): void {
  const logged = messages.filter((message) => message.includes(removedValue));
  assert.equal(logged.length, 1, messages.join('\n'));
  assert.ok(logged[0].includes(optionName), logged[0]);
}

function get_arch(): string {
  return arch() === 'arm64' ? 'arm64' : 'x86_64';
}

function buildXctestrun(runnerName: string, sdkDir: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>${runnerName}</key>
  <dict>
    <key>EnvironmentVariables</key>
    <dict>
      <key>OS_ACTIVITY_DT_MODE</key>
      <string>YES</string>
    </dict>
    <key>TestBundlePath</key>
    <string>__TESTHOST__/PlugIns/${runnerName}.xctest</string>
    <key>TestHostPath</key>
    <string>__TESTROOT__/${sdkDir}/${runnerName}-Runner.app</string>
    <key>TestingEnvironmentVariables</key>
    <dict>
      <key>DYLD_FRAMEWORK_PATH</key>
      <string>__TESTROOT__/${sdkDir}</string>
    </dict>
  </dict>
  <key>__xctestrun_metadata__</key>
  <dict>
    <key>FormatVersion</key>
    <integer>1</integer>
  </dict>
</dict>
</plist>
`;
}

describe('xctestrun', function () {
  describe('#getXctestrunFilePath', function () {
    const platformVersion = '12.0';
    const sdkVersion = '12.2';
    const udid = 'xxxxxyyyyyyzzzzzz';
    const bootstrapPath = 'path/to/data';
    const platformName = PLATFORM_NAME_IOS;
    let sandbox: sinon.SinonSandbox;

    beforeEach(function () {
      sandbox = sinon.createSandbox();
    });

    afterEach(function () {
      sandbox.restore();
    });

    it('should return sdk based path with udid', async function () {
      sandbox
        .stub(fs, 'exists')
        .withArgs(path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`))
        .resolves(true);
      sandbox.stub(fs, 'copyFile');
      const deviceInfo: DeviceInfo = {isRealDevice: true, udid, platformVersion, platformName};
      assert.strictEqual(
        await getXctestrunFilePath(deviceInfo, sdkVersion, bootstrapPath),
        path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`),
      );
      sandbox.assert.notCalled(fs.copyFile as any);
    });

    it('should return sdk based path without udid, copy them', async function () {
      const existsStub = sandbox.stub(fs, 'exists');
      existsStub.withArgs(path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`)).resolves(false);
      existsStub
        .withArgs(path.resolve(`${bootstrapPath}/WebDriverAgentRunner_iphoneos${sdkVersion}-arm64.xctestrun`))
        .resolves(true);
      sandbox
        .stub(fs, 'copyFile')
        .withArgs(
          path.resolve(`${bootstrapPath}/WebDriverAgentRunner_iphoneos${sdkVersion}-arm64.xctestrun`),
          path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`),
        )
        .resolves();
      const deviceInfo: DeviceInfo = {
        isRealDevice: true,
        udid,
        platformVersion,
        platformName: PLATFORM_NAME_IOS,
      };
      assert.strictEqual(
        await getXctestrunFilePath(deviceInfo, sdkVersion, bootstrapPath),
        path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`),
      );
    });

    it('should return platform based path', async function () {
      const existsStub = sandbox.stub(fs, 'exists');
      existsStub.withArgs(path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`)).resolves(false);
      existsStub
        .withArgs(
          path.resolve(`${bootstrapPath}/WebDriverAgentRunner_iphonesimulator${sdkVersion}-${get_arch()}.xctestrun`),
        )
        .resolves(false);
      existsStub.withArgs(path.resolve(`${bootstrapPath}/${udid}_${platformVersion}.xctestrun`)).resolves(true);
      sandbox.stub(fs, 'copyFile');
      const deviceInfo: DeviceInfo = {
        isRealDevice: false,
        udid,
        platformVersion,
        platformName: PLATFORM_NAME_IOS,
      };
      assert.strictEqual(
        await getXctestrunFilePath(deviceInfo, sdkVersion, bootstrapPath),
        path.resolve(`${bootstrapPath}/${udid}_${platformVersion}.xctestrun`),
      );
      sandbox.assert.notCalled(fs.copyFile as any);
    });

    it('should return platform based path without udid, copy them', async function () {
      const existsStub = sandbox.stub(fs, 'exists');
      existsStub.withArgs(path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`)).resolves(false);
      existsStub
        .withArgs(
          path.resolve(`${bootstrapPath}/WebDriverAgentRunner_iphonesimulator${sdkVersion}-${get_arch()}.xctestrun`),
        )
        .resolves(false);
      existsStub.withArgs(path.resolve(`${bootstrapPath}/${udid}_${platformVersion}.xctestrun`)).resolves(false);
      existsStub
        .withArgs(
          path.resolve(
            `${bootstrapPath}/WebDriverAgentRunner_iphonesimulator${platformVersion}-${get_arch()}.xctestrun`,
          ),
        )
        .resolves(true);
      sandbox
        .stub(fs, 'copyFile')
        .withArgs(
          path.resolve(
            `${bootstrapPath}/WebDriverAgentRunner_iphonesimulator${platformVersion}-${get_arch()}.xctestrun`,
          ),
          path.resolve(`${bootstrapPath}/${udid}_${platformVersion}.xctestrun`),
        )
        .resolves();

      const deviceInfo: DeviceInfo = {
        isRealDevice: false,
        udid,
        platformVersion,
        platformName: PLATFORM_NAME_IOS,
      };
      assert.strictEqual(
        await getXctestrunFilePath(deviceInfo, sdkVersion, bootstrapPath),
        path.resolve(`${bootstrapPath}/${udid}_${platformVersion}.xctestrun`),
      );
    });

    it('should prefer the sdk based template over an existing platform based path', async function () {
      const existsStub = sandbox.stub(fs, 'exists');
      existsStub.withArgs(path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`)).resolves(false);
      existsStub
        .withArgs(path.resolve(`${bootstrapPath}/WebDriverAgentRunner_iphoneos${sdkVersion}-arm64.xctestrun`))
        .resolves(true);
      existsStub.withArgs(path.resolve(`${bootstrapPath}/${udid}_${platformVersion}.xctestrun`)).resolves(true);
      const copyFileStub = sandbox.stub(fs, 'copyFile').resolves();
      const deviceInfo: DeviceInfo = {isRealDevice: true, udid, platformVersion, platformName};

      assert.strictEqual(
        await getXctestrunFilePath(deviceInfo, sdkVersion, bootstrapPath),
        path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`),
      );
      sandbox.assert.calledOnceWithExactly(
        copyFileStub,
        path.resolve(`${bootstrapPath}/WebDriverAgentRunner_iphoneos${sdkVersion}-arm64.xctestrun`),
        path.resolve(`${bootstrapPath}/${udid}_${sdkVersion}.xctestrun`),
      );
    });

    it('should raise an exception because of no files', async function () {
      const emptyBootstrapPath = await tempDir.openDir();
      const expected = path.resolve(
        `${emptyBootstrapPath}/WebDriverAgentRunner_iphonesimulator${sdkVersion}-${get_arch()}.xctestrun`,
      );

      const deviceInfo: DeviceInfo = {
        isRealDevice: false,
        udid,
        platformVersion,
        platformName: PLATFORM_NAME_IOS,
      };
      try {
        await assert.rejects(getXctestrunFilePath(deviceInfo, sdkVersion, emptyBootstrapPath), {
          message: `If you are using 'useXctestrunFile' capability then you need to have a xctestrun file (expected: '${expected}')`,
        });
        assert.deepEqual(await fs.readdir(emptyBootstrapPath), []);
      } finally {
        await fs.rimraf(emptyBootstrapPath);
      }
    });
  });

  describe('#getAdditionalRunContent', function () {
    it('should return ios format', function () {
      assert.deepEqual(getAdditionalRunContent(PLATFORM_NAME_IOS, 8000), {
        WebDriverAgentRunner: {EnvironmentVariables: {USE_PORT: '8000'}},
      });
    });

    it('should match the platform name case-insensitively', function () {
      assert.deepEqual(getAdditionalRunContent('WATCHOS', 8100, '0.0.0.0'), {
        WebDriverAgentRunner_watchOS: {EnvironmentVariables: {USE_PORT: '8100', USE_IP: '0.0.0.0'}},
      });
    });

    it('should return tvos format', function () {
      const wdaPort = getAdditionalRunContent(PLATFORM_NAME_TVOS, '9000');
      assert.strictEqual(wdaPort.WebDriverAgentRunner_tvOS.EnvironmentVariables.USE_PORT, '9000');
    });

    it('should return watchos format', function () {
      const wdaPort = getAdditionalRunContent(PLATFORM_NAME_WATCHOS, '9100');
      assert.strictEqual(wdaPort.WebDriverAgentRunner_watchOS.EnvironmentVariables.USE_PORT, '9100');
    });

    it('should include max HTTP request body size if provided', function () {
      const runContent = getAdditionalRunContent(PLATFORM_NAME_IOS, 8000, undefined, 1024);
      assert.strictEqual(runContent.WebDriverAgentRunner.EnvironmentVariables.MAX_HTTP_REQUEST_BODY_SIZE, '1024');
    });
  });

  describe('#getXctestrunFileName', function () {
    const platformVersion = '12.0';
    const udid = 'xxxxxyyyyyyzzzzzz';

    it('should return ios format, real device', function () {
      const platformName = 'iOs';
      const deviceInfo: DeviceInfo = {isRealDevice: true, udid, platformVersion, platformName};

      assert.strictEqual(
        getXctestrunFileName(deviceInfo, '10.2.0'),
        'WebDriverAgentRunner_iphoneos10.2.0-arm64.xctestrun',
      );
    });

    it('should return ios format, simulator', function () {
      const platformName = 'ios';
      const deviceInfo: DeviceInfo = {isRealDevice: false, udid, platformVersion, platformName};

      assert.strictEqual(
        getXctestrunFileName(deviceInfo, '10.2.0'),
        `WebDriverAgentRunner_iphonesimulator10.2.0-${get_arch()}.xctestrun`,
      );
    });

    it('should return tvos format, real device', function () {
      const platformName = 'tVos';
      const deviceInfo: DeviceInfo = {isRealDevice: true, udid, platformVersion, platformName};

      assert.strictEqual(
        getXctestrunFileName(deviceInfo, '10.2.0'),
        'WebDriverAgentRunner_tvOS_appletvos10.2.0-arm64.xctestrun',
      );
    });

    it('should return tvos format, simulator', function () {
      const platformName = 'tvOS';
      const deviceInfo: DeviceInfo = {isRealDevice: false, udid, platformVersion, platformName};

      assert.strictEqual(
        getXctestrunFileName(deviceInfo, '10.2.0'),
        `WebDriverAgentRunner_tvOS_appletvsimulator10.2.0-${get_arch()}.xctestrun`,
      );
    });

    it('should return watchos format, real device', function () {
      const platformName = 'watchOS';
      const deviceInfo: DeviceInfo = {isRealDevice: true, udid, platformVersion, platformName};

      assert.strictEqual(
        getXctestrunFileName(deviceInfo, '10.2.0'),
        'WebDriverAgentRunner_watchOS_watchos10.2.0-arm64.xctestrun',
      );
    });

    it('should return watchos format, simulator', function () {
      const platformName = 'watchOS';
      const deviceInfo: DeviceInfo = {isRealDevice: false, udid, platformVersion, platformName};

      assert.strictEqual(
        getXctestrunFileName(deviceInfo, '10.2.0'),
        `WebDriverAgentRunner_watchOS_watchsimulator10.2.0-${get_arch()}.xctestrun`,
      );
    });
  });

  describe('#setXctestrunFile', function () {
    const udid = '5E2B6C3A-1F0D-4C9E-9A7B-2D8F4E6A1C3B';
    let bootstrapPath: string;

    beforeEach(async function () {
      bootstrapPath = await tempDir.openDir();
    });

    afterEach(async function () {
      await fs.rimraf(bootstrapPath);
    });

    it('should copy the simulator template per device and inject the WDA environment', async function () {
      const template = path.join(bootstrapPath, `WebDriverAgentRunner_iphonesimulator18.2-${get_arch()}.xctestrun`);
      await fs.writeFile(template, buildXctestrun('WebDriverAgentRunner', 'Debug-iphonesimulator'));
      const deviceInfo: DeviceInfo = {
        isRealDevice: false,
        udid,
        platformVersion: '17.5',
        platformName: PLATFORM_NAME_IOS,
      };

      const result = await setXctestrunFile({
        deviceInfo,
        sdkVersion: '18.2',
        bootstrapPath,
        wdaRemotePort: 8100,
        wdaBindingIP: '127.0.0.1',
        maxHttpRequestBodySize: 1048576,
      });

      assert.strictEqual(result, path.resolve(bootstrapPath, `${udid}_18.2.xctestrun`));
      const content: Record<string, any> = await plist.parsePlistFile(result);
      assert.deepEqual(content.WebDriverAgentRunner.EnvironmentVariables, {
        OS_ACTIVITY_DT_MODE: 'YES',
        USE_PORT: '8100',
        USE_IP: '127.0.0.1',
        MAX_HTTP_REQUEST_BODY_SIZE: '1048576',
      });
      assert.strictEqual(
        content.WebDriverAgentRunner.TestHostPath,
        '__TESTROOT__/Debug-iphonesimulator/WebDriverAgentRunner-Runner.app',
      );
      assert.strictEqual(
        content.WebDriverAgentRunner.TestBundlePath,
        '__TESTHOST__/PlugIns/WebDriverAgentRunner.xctest',
      );
      assert.deepEqual(content.WebDriverAgentRunner.TestingEnvironmentVariables, {
        DYLD_FRAMEWORK_PATH: '__TESTROOT__/Debug-iphonesimulator',
      });
      assert.deepEqual(content.__xctestrun_metadata__, {FormatVersion: 1});
      // the shared template must stay untouched
      const templateContent: Record<string, any> = await plist.parsePlistFile(template);
      assert.deepEqual(templateContent.WebDriverAgentRunner.EnvironmentVariables, {OS_ACTIVITY_DT_MODE: 'YES'});
    });

    it('should update the tvOS runner entry of a real device file', async function () {
      await fs.writeFile(
        path.join(bootstrapPath, 'WebDriverAgentRunner_tvOS_appletvos18.2-arm64.xctestrun'),
        buildXctestrun('WebDriverAgentRunner_tvOS', 'Debug-appletvos'),
      );
      const deviceInfo: DeviceInfo = {
        isRealDevice: true,
        udid,
        platformVersion: '18.2',
        platformName: PLATFORM_NAME_TVOS,
      };

      const result = await setXctestrunFile({deviceInfo, sdkVersion: '18.2', bootstrapPath, wdaRemotePort: '8200'});

      const content: Record<string, any> = await plist.parsePlistFile(result);
      assert.deepEqual(Object.keys(content).sort(), ['WebDriverAgentRunner_tvOS', '__xctestrun_metadata__']);
      assert.deepEqual(content.WebDriverAgentRunner_tvOS.EnvironmentVariables, {
        OS_ACTIVITY_DT_MODE: 'YES',
        USE_PORT: '8200',
      });
    });

    it('should reuse the existing per-device file and overwrite its port', async function () {
      const template = path.join(bootstrapPath, `WebDriverAgentRunner_iphonesimulator18.2-${get_arch()}.xctestrun`);
      await fs.writeFile(template, buildXctestrun('WebDriverAgentRunner', 'Debug-iphonesimulator'));
      const deviceInfo: DeviceInfo = {
        isRealDevice: false,
        udid,
        platformVersion: '18.2',
        platformName: PLATFORM_NAME_IOS,
      };
      await setXctestrunFile({deviceInfo, sdkVersion: '18.2', bootstrapPath, wdaRemotePort: 8100});
      await fs.rimraf(template);

      const result = await setXctestrunFile({deviceInfo, sdkVersion: '18.2', bootstrapPath, wdaRemotePort: 8101});

      assert.strictEqual(result, path.resolve(bootstrapPath, `${udid}_18.2.xctestrun`));
      const content: Record<string, any> = await plist.parsePlistFile(result);
      assert.deepEqual(content.WebDriverAgentRunner.EnvironmentVariables, {
        OS_ACTIVITY_DT_MODE: 'YES',
        USE_PORT: '8101',
      });
    });

    describe('when the per-device file was written by a previous session', function () {
      const deviceInfo: DeviceInfo = {
        isRealDevice: true,
        udid,
        platformVersion: '18.2',
        platformName: PLATFORM_NAME_IOS,
      };
      let xctestrunPath: string;

      beforeEach(async function () {
        await fs.writeFile(
          path.join(bootstrapPath, 'WebDriverAgentRunner_iphoneos18.2-arm64.xctestrun'),
          buildXctestrun('WebDriverAgentRunner', 'Debug-iphoneos'),
        );
        xctestrunPath = await setXctestrunFile({
          deviceInfo,
          sdkVersion: '18.2',
          bootstrapPath,
          wdaRemotePort: 8100,
          wdaBindingIP: '192.168.1.20',
          maxHttpRequestBodySize: 1048576,
        });
      });

      it('should remove USE_IP when wdaBindingIP is not given', async function () {
        await setXctestrunFile({
          deviceInfo,
          sdkVersion: '18.2',
          bootstrapPath,
          wdaRemotePort: 8101,
          maxHttpRequestBodySize: 1048576,
        });

        const content: Record<string, any> = await plist.parsePlistFile(xctestrunPath);
        assert.deepEqual(content.WebDriverAgentRunner.EnvironmentVariables, {
          OS_ACTIVITY_DT_MODE: 'YES',
          USE_PORT: '8101',
          MAX_HTTP_REQUEST_BODY_SIZE: '1048576',
        });
      });

      it('should remove MAX_HTTP_REQUEST_BODY_SIZE when maxHttpRequestBodySize is not given', async function () {
        await setXctestrunFile({
          deviceInfo,
          sdkVersion: '18.2',
          bootstrapPath,
          wdaRemotePort: 8101,
          wdaBindingIP: '192.168.1.20',
        });

        const content: Record<string, any> = await plist.parsePlistFile(xctestrunPath);
        assert.deepEqual(content.WebDriverAgentRunner.EnvironmentVariables, {
          OS_ACTIVITY_DT_MODE: 'YES',
          USE_PORT: '8101',
          USE_IP: '192.168.1.20',
        });
      });

      it('should keep the remaining runner keys and metadata when both options are omitted', async function () {
        await setXctestrunFile({deviceInfo, sdkVersion: '18.2', bootstrapPath, wdaRemotePort: 8101});

        const content: Record<string, any> = await plist.parsePlistFile(xctestrunPath);
        assert.deepEqual(content, {
          WebDriverAgentRunner: {
            EnvironmentVariables: {OS_ACTIVITY_DT_MODE: 'YES', USE_PORT: '8101'},
            TestBundlePath: '__TESTHOST__/PlugIns/WebDriverAgentRunner.xctest',
            TestHostPath: '__TESTROOT__/Debug-iphoneos/WebDriverAgentRunner-Runner.app',
            TestingEnvironmentVariables: {DYLD_FRAMEWORK_PATH: '__TESTROOT__/Debug-iphoneos'},
          },
          __xctestrun_metadata__: {FormatVersion: 1},
        });
      });

      it('should log each value it removes', async function () {
        const sandbox = sinon.createSandbox();
        const info = sandbox.stub(log, 'info');
        try {
          await setXctestrunFile({deviceInfo, sdkVersion: '18.2', bootstrapPath, wdaRemotePort: 8101});
        } finally {
          sandbox.restore();
        }

        const messages = info.args.map(([message]) => String(message));
        assertLoggedOnce(messages, 'USE_IP=192.168.1.20', 'wdaBindingIP');
        assertLoggedOnce(messages, 'MAX_HTTP_REQUEST_BODY_SIZE=1048576', 'maxHttpRequestBodySize');
      });

      it('should replace USE_IP and MAX_HTTP_REQUEST_BODY_SIZE with the newly given values', async function () {
        await setXctestrunFile({
          deviceInfo,
          sdkVersion: '18.2',
          bootstrapPath,
          wdaRemotePort: 8101,
          wdaBindingIP: '10.0.0.5',
          maxHttpRequestBodySize: 2097152,
        });

        const content: Record<string, any> = await plist.parsePlistFile(xctestrunPath);
        assert.deepEqual(content.WebDriverAgentRunner.EnvironmentVariables, {
          OS_ACTIVITY_DT_MODE: 'YES',
          USE_PORT: '8101',
          USE_IP: '10.0.0.5',
          MAX_HTTP_REQUEST_BODY_SIZE: '2097152',
        });
      });
    });
  });
});

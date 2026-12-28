import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it, before, after} from 'node:test';

import {Simctl} from '../../lib/simctl.js';

// A fake xcrun that echoes its arguments and the SIMCTL_CHILD_* environment, one per line
const FAKE_XCRUN = '#!/bin/sh\nprintf "%s\\n" "$@"\nenv | grep ^SIMCTL_CHILD_ | sort\n';

describe('Simctl#exec', function () {
  let tmpDir: string;
  let xcrunPath: string;

  before(async function () {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'simctl-exec-'));
    xcrunPath = path.join(tmpDir, 'xcrun');
    await fs.writeFile(xcrunPath, FAKE_XCRUN, {mode: 0o755});
  });
  after(async function () {
    await fs.rm(tmpDir, {recursive: true, force: true});
  });

  async function run(opts: ConstructorParameters<typeof Simctl>[0], execOpts?: Parameters<Simctl['exec']>[1]) {
    const simctl = new Simctl({xcrun: {path: xcrunPath}, ...opts});
    const {stdout} = (await simctl.exec('list', execOpts)) as {stdout: string};
    return stdout.trim().split('\n');
  }

  it('should run xcrun simctl <subcommand> <args>', async function () {
    assert.deepStrictEqual(await run({}, {args: ['a', 'b']}), ['simctl', 'list', 'a', 'b']);
  });

  it('should pass the devices set path', async function () {
    assert.deepStrictEqual(await run({devicesSetPath: '/tmp/set'}), ['simctl', '--set', '/tmp/set', 'list']);
  });

  it('should prefix env variables with SIMCTL_CHILD_ exactly once', async function () {
    const lines = await run({}, {env: {FOO: 'bar', SIMCTL_CHILD_BAZ: 'qux'}});
    assert.deepStrictEqual(lines.slice(2), ['SIMCTL_CHILD_BAZ=qux', 'SIMCTL_CHILD_FOO=bar']);
  });

  it('should run through arch if architectures are given', async function () {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    assert.deepStrictEqual(await run({}, {architectures: [arch]}), ['simctl', 'list']);
  });

  it('should return a SubProcess for asynchronous execution', async function () {
    const simctl = new Simctl({xcrun: {path: xcrunPath}});
    const proc = await simctl.exec('list', {asynchronous: true});
    assert.strictEqual(proc.constructor.name, 'SubProcess');
  });

  it('should forward input bytes and close stdin', async function () {
    const echo = path.join(tmpDir, 'echo-stdin');
    await fs.writeFile(echo, '#!/bin/sh\ncat\n', {mode: 0o755});
    const simctl = new Simctl({xcrun: {path: echo}});
    const {stdout} = await simctl.exec('pbcopy', {input: Buffer.from([0, 0xe9]), encoding: 'hex', timeout: 5000});
    assert.strictEqual(stdout, '00e9');
  });

  it('should reject input instead of silently dropping it for asynchronous commands', async function () {
    const simctl = new Simctl({xcrun: {path: xcrunPath}});
    await assert.rejects(simctl.exec('pbcopy', {asynchronous: true, input: ''}), {
      name: 'TypeError',
      message: /input for asynchronous execution/,
    });
  });

  it('should rewrite the error message with the trimmed stderr', async function () {
    const failing = path.join(tmpDir, 'failing-xcrun');
    await fs.writeFile(failing, '#!/bin/sh\necho "  bad things " >&2\nexit 3\n', {mode: 0o755});
    const simctl = new Simctl({xcrun: {path: failing}});
    await assert.rejects(simctl.exec('boot'), /^Error: Error running 'boot': bad things$/);
  });

  it('should keep the original error if logErrors is disabled', async function () {
    const failing = path.join(tmpDir, 'failing-xcrun');
    const simctl = new Simctl({xcrun: {path: failing}, logErrors: false});
    await assert.rejects(simctl.exec('boot'), (e: Error) => !e.message.startsWith("Error running 'boot'"));
  });

  it('should time out', async function () {
    const slow = path.join(tmpDir, 'slow-xcrun');
    await fs.writeFile(slow, '#!/bin/sh\nsleep 5\n', {mode: 0o755});
    const simctl = new Simctl({xcrun: {path: slow}});
    await assert.rejects(simctl.exec('boot', {timeout: 200}), /timed out/i);
  });

  describe('requireXcrun', function () {
    it('should fail if the xcrun binary is not in PATH', async function () {
      const saved = process.env.XCRUN_BINARY;
      process.env.XCRUN_BINARY = 'definitely-not-xcrun';
      try {
        await assert.rejects(new Simctl().requireXcrun(), /definitely-not-xcrun tool has not been found in PATH/);
      } finally {
        if (saved === undefined) {
          delete process.env.XCRUN_BINARY;
        } else {
          process.env.XCRUN_BINARY = saved;
        }
      }
    });
  });

  describe('requireUdid', function () {
    it('should name the command in the error', function () {
      assert.throws(() => new Simctl().requireUdid('boot'), /udid is required to be set for the 'boot' command/);
      assert.throws(() => new Simctl().requireUdid(), /udid is required to be set for this simctl command/);
    });
  });
});

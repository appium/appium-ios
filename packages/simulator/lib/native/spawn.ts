import {once} from 'node:events';
import {finished} from 'node:stream/promises';

import type {NativeSimctl} from '@appium/coresim';

import type {SpawnOptions} from '../types.js';

const DEFAULT_GUEST_PROCESS_TIMEOUT_MS = 60_000;

/** `/bin/launchctl` — see {@link spawnAndWait}. */
export const LAUNCHCTL_PATH = '/bin/launchctl';
/** `/usr/bin/defaults` — see {@link spawnAndWait}. */
export const DEFAULTS_PATH = '/usr/bin/defaults';

/**
 * Spawns a guest process via `@appium/coresim` and waits for it to exit, throwing if it exits
 * non-zero — the same "run to completion, fail loudly" contract `simctl spawn`-mediated calls
 * used to have. Unlike `NativeSimctl.spawnProcess`/the public `Simulator.spawnProcess`, `args`
 * here is just the trailing argv (POSIX argv[0], conventionally `path` itself, is filled in
 * automatically) — this is a convenience wrapper for this package's own internal spawn call
 * sites, not a faithful mirror of `simctl spawn`'s own argv convention.
 *
 * If the process has not exited by the deadline, send SIGKILL and reject without waiting
 * for the termination callback. If a caller supplies a stderr check, the same
 * deadline covers draining stderr after exit. A failed exit takes precedence
 * over a timeout while draining stderr.
 *
 * @param nativeSimctl The native driver to spawn through.
 * @param udid UDID of the target device.
 * @param path Path to the executable, relative to the Simulator runtime root (`@appium/coresim`
 * resolves and confines it there) — e.g. {@link LAUNCHCTL_PATH}/{@link DEFAULTS_PATH}.
 * @param args Arguments to pass after argv[0].
 * @param options Environment, deadline after spawn (default 60 seconds), and optional stderr check.
 */
export async function spawnAndWait(
  nativeSimctl: NativeSimctl,
  udid: string,
  path: string,
  args: string[] = [],
  {
    environment,
    timeoutMs = DEFAULT_GUEST_PROCESS_TIMEOUT_MS,
    checkStderr,
  }: {
    environment?: SpawnOptions['environment'];
    timeoutMs?: number;
    checkStderr?: (stderr: string) => void;
  } = {},
): Promise<void> {
  // Node clamps out-of-range delays to 1 ms. Reject them before starting the process.
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new RangeError('timeoutMs must be an integer between 1 and 2147483647');
  }
  // `environment` must be omitted entirely (never passed as an explicit `undefined`) — the native
  // options-dictionary bridge chokes on that and crashes the whole process, not just this call.
  const spawnOptions: SpawnOptions = environment
    ? {arguments: [path, ...args], environment}
    : {arguments: [path, ...args]};
  const proc = await nativeSimctl.spawnProcess(udid, path, spawnOptions);
  let stderr = '';
  const onStderr = (chunk: Buffer) => {
    stderr += chunk;
  };
  const stderrSuffix = () => (stderr.trim() ? `: ${stderr.trim()}` : '');
  proc.stderr.on('data', onStderr);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const handleWaitError = (err: unknown): never => {
    if (!controller.signal.aborted) {
      throw err;
    }
    const message = `'${path}' timed out after ${timeoutMs} ms${stderrSuffix()}`;
    let cause: unknown = err;
    try {
      proc.kill('SIGKILL');
    } catch (killError) {
      // The process may have exited before its termination callback reached us.
      cause = killError;
    }
    const timeout = new Error(message, {cause});
    timeout.name = 'TimeoutError';
    throw timeout;
  };
  try {
    const [code, signal] = await once(proc, 'exit', {signal: controller.signal}).catch(handleWaitError);
    if (checkStderr) {
      // Exit can precede the last chunk. A drain failure must not mask a failed command.
      try {
        await finished(proc.stderr, {writable: false, cleanup: true, signal: controller.signal});
      } catch (err) {
        if (code === 0) {
          handleWaitError(err);
        }
      }
    }
    if (code !== 0) {
      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      throw new Error(`'${path}' failed with ${reason}${stderrSuffix()}`);
    }
    checkStderr?.(stderr);
  } finally {
    clearTimeout(timer);
    proc.stderr.off('data', onStderr);
    // Descendants can keep these pipes open even after the process has exited.
    proc.stdout.destroy();
    proc.stderr.destroy();
  }
}

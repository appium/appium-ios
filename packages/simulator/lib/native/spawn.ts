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
 * for the termination callback. For launchctl load/unload the same deadline covers reading
 * stderr, since those commands can report failures there even on a zero exit.
 *
 * @param nativeSimctl The native driver to spawn through.
 * @param udid UDID of the target device.
 * @param path Path to the executable, relative to the Simulator runtime root (`@appium/coresim`
 * resolves and confines it there) — e.g. {@link LAUNCHCTL_PATH}/{@link DEFAULTS_PATH}.
 * @param args Arguments to pass after argv[0].
 * @param environment Environment variables for the spawned process.
 * @param timeoutMs Maximum wait for exit in milliseconds after spawn (default 60 seconds).
 */
export async function spawnAndWait(
  nativeSimctl: NativeSimctl,
  udid: string,
  path: string,
  args: string[] = [],
  environment?: SpawnOptions['environment'],
  timeoutMs = DEFAULT_GUEST_PROCESS_TIMEOUT_MS,
): Promise<void> {
  // Node clamps out-of-range delays to 1 ms. Reject them before starting the process.
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new RangeError('timeoutMs must be an integer between 1 and 2147483647');
  }
  // `environment` must be omitted entirely (never passed as an explicit `undefined`) — the native
  // options-dictionary bridge chokes on that and crashes the whole process, not just this call.
  const options: SpawnOptions = environment ? {arguments: [path, ...args], environment} : {arguments: [path, ...args]};
  const proc = await nativeSimctl.spawnProcess(udid, path, options);
  let stderr = '';
  const onStderr = (chunk: Buffer) => {
    stderr += chunk;
  };
  const stderrSuffix = () => (stderr.trim() ? `: ${stderr.trim()}` : '');
  proc.stderr.on('data', onStderr);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const [code, signal] = await once(proc, 'exit', {signal: controller.signal});
    if (code !== 0) {
      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      throw new Error(`'${path}' failed with ${reason}${stderrSuffix()}`);
    }
    if (path === LAUNCHCTL_PATH && (args[0] === 'unload' || args[0] === 'load')) {
      // The exit event may precede the last stderr chunk. Drain under the same deadline.
      await finished(proc.stderr, {writable: false, cleanup: true, signal: controller.signal});
      // launchctl can report failure with a zero exit status. A recovery load may
      // find the service already loaded (EALREADY), which is the desired state.
      for (const line of stderr.split('\n')) {
        if (/^\s*(?:un)?load failed:/i.test(line) && !(args[0] === 'load' && /^\s*load failed:\s*37:/i.test(line))) {
          throw new Error(`'${path} ${args[0]}' failed${stderrSuffix()}`);
        }
      }
    }
  } catch (err) {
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
  } finally {
    clearTimeout(timer);
    proc.stderr.off('data', onStderr);
  }
}

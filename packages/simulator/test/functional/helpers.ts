import assert from 'node:assert/strict';

/** On CI one simulator is booted by the simulator-startup action and shared by all the tests. */
export const SHARED_SIMULATOR_UDID = process.env.SIMULATOR_UDID || undefined;

/** `skip` option of the tests that would shut down, erase, kill or boot simulators other than the shared one. */
export const LIFECYCLE_SKIP = SHARED_SIMULATOR_UDID ? 'changes the lifecycle of the simulator shared on CI' : false;

/** Adding media takes minutes on the slimmed simulator shared on CI; @appium/coresim's integration tests cover it. */
export const MEDIA_SKIP = SHARED_SIMULATOR_UDID ? 'too slow on the simulator shared on CI' : false;

export const LONG_TIMEOUT = 480 * 1000 * (process.env.CI ? 2 : 1);

/** Scales a short poll timeout up for CI, where hosted runners are several times slower. */
export function ciScale(waitMs: number): number {
  return waitMs * (process.env.CI ? 3 : 1);
}

export async function verifyStates(sim: any, shouldServerRun: boolean, shouldClientRun: boolean): Promise<void> {
  const isServerRunning = await sim.isRunning();
  assert.strictEqual(isServerRunning, shouldServerRun);
  const isClientRunning = await sim.isUIClientRunning();
  assert.strictEqual(isClientRunning, shouldClientRun);
}

export async function advanceUntilSettled<T>(
  promise: Promise<T>,
  advanceStep: () => void,
  maxIterations = 200,
): Promise<{status: 'fulfilled'; value: T} | {status: 'rejected'; reason: unknown}> {
  let outcome: {status: 'fulfilled'; value: T} | {status: 'rejected'; reason: unknown} | undefined;
  const tracked = promise.then(
    (value) => {
      outcome = {status: 'fulfilled', value};
    },
    (reason) => {
      outcome = {status: 'rejected', reason};
    },
  );
  for (let i = 0; i < maxIterations && !outcome; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (outcome) {
      break;
    }
    advanceStep();
  }
  await Promise.race([
    tracked,
    new Promise<never>((_, reject) =>
      setImmediate(() => {
        if (!outcome) {
          reject(new Error(`Promise did not settle within ${maxIterations} virtual timer ticks`));
        }
      }),
    ),
  ]);
  return outcome!;
}

import type {Readable} from 'node:stream';

/**
 * Resolves once `stream` has closed, without listening for its 'error' event, so a failure
 * that nothing else handles still surfaces as an unhandled error.
 */
export async function waitForClose(stream: Readable): Promise<void> {
  await new Promise<void>((resolve) => {
    stream.once('close', resolve);
  });
}

import type {Readable} from 'node:stream';

/**
 * Watches `stream` through a wait in which nothing else listens for its 'error' event, so a
 * failure in that wait is kept instead of being raised as an unhandled event.
 *
 * Call the returned function when a consumer takes the stream over: it throws the failure
 * kept so far, or stops watching when there is none. A stream that is never handed over
 * stays watched until it has closed, which covers one destroyed before it finished opening,
 * since that reports its failure only afterwards.
 */
export function watchStreamUntilConsumed(stream: Readable): () => void {
  let failure: Error | undefined;
  const onError = (error: Error): void => {
    failure ??= error;
  };
  const stopWatching = (): void => {
    stream.off('error', onError);
    stream.off('close', stopWatching);
  };
  stream.on('error', onError);
  stream.once('close', stopWatching);
  return () => {
    if (failure) {
      throw failure;
    }
    stopWatching();
  };
}

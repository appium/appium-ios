import {isErrored, type Readable} from 'node:stream';

// A rejected upload can be retried with the same unread stream. Keep just one
// listener pair until the caller retries successfully or closes the stream.
const PENDING_CLAIMS = new WeakMap<Readable, () => void>();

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
  const pending = PENDING_CLAIMS.get(stream);
  if (pending) {
    return pending;
  }
  let failure: Error | undefined;
  const onError = (error: Error): void => {
    failure ??= error;
  };
  const stopWatching = (): void => {
    PENDING_CLAIMS.delete(stream);
    stream.off('error', onError);
    stream.off('close', stopWatching);
  };
  const claim = (): void => {
    if (failure) {
      throw failure;
    }
    stopWatching();
  };
  // destroy(error) can mark the stream closed before emitting the queued error.
  // Once both events have fired, there is no future close to remove the listeners.
  if (!stream.closed || (stream.errored && !isErrored(stream))) {
    PENDING_CLAIMS.set(stream, claim);
    stream.on('error', onError);
    stream.once('close', stopWatching);
  }
  return claim;
}

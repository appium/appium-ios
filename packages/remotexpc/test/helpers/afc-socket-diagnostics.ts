import assert from 'node:assert/strict';
import type {Socket} from 'node:net';

import type {AppiumLogger} from '@appium/types';

import type AfcService from '../../src/services/ios/afc/index.js';

const observedSockets = new WeakSet<Socket>();

/** Observe the lazily opened socket after fopen, without intercepting AFC reads or writes. */
export function attachAfcSocketDiagnostics(afc: AfcService, logger: Pick<AppiumLogger, 'warn'>): void {
  const {socket} = afc as unknown as {readonly socket: Socket | null};
  assert.ok(socket, 'Expected an AFC socket after opening the remote file');
  if (observedSockets.has(socket)) {
    return;
  }
  observedSockets.add(socket);

  const startedAt = performance.now();
  for (const event of ['error', 'close', 'end', 'timeout'] as const) {
    socket.on(event, (...args: unknown[]) => {
      logger.warn(
        `AFC socket ${event} after ${(performance.now() - startedAt).toFixed(0)}ms ` +
          `(bytesIn=${socket.bytesRead} bytesOut=${socket.bytesWritten} ` +
          `writableLength=${socket.writableLength} destroyed=${socket.destroyed})`,
        ...(event === 'error' ? args : []),
      );
    });
  }
}

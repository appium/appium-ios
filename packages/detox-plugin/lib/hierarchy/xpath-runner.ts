import {Worker} from 'node:worker_threads';

import {errors} from 'appium/driver.js';

import type {Hierarchy} from './hierarchy.js';
import type {ViewNode} from './types.js';

export interface XPathRequest {
  id: number;
  xml: string;
  expression: string;
  /** Position of the context view among the views. */
  context?: number;
}

/** The positions of the selected views, why the expression selects wrongly, or what made it fail. */
export type XPathReply = {indexes: number[]} | {rejected: string} | {failed: string};

export interface XPathLimits {
  timeoutMs: number;
  heapMb: number;
}

const DEFAULT_LIMITS: XPathLimits = {timeoutMs: 10_000, heapMb: 256};

/**
 * Evaluates XPath on the hierarchy in a worker thread, so that an expression that takes too long or too much memory
 * ends the worker (a new one starts with the next one) and not the Appium server.
 */
export class XPathRunner {
  private worker?: Worker;
  private lastId = 0;
  /** Expressions run one after the other: the worker has one hierarchy loaded at a time. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly limits: XPathLimits = DEFAULT_LIMITS) {}

  /**
   * Views the expression selects, in document order.
   * @param context - Element-scoped search: the view is the context node of the expression and is not returned
   * @throws {errors.InvalidSelectorError} If the expression is malformed, does not select views, or takes too long or too much memory
   */
  async select(hierarchy: Hierarchy, expression: string, context?: ViewNode): Promise<ViewNode[]> {
    const request = {id: ++this.lastId, xml: hierarchy.toXml(), expression, context: context?.index};
    const reply = await this.inTurn(() => this.run(request));
    if ('indexes' in reply) {
      return reply.indexes.map((index) => hierarchy.views[index]);
    }
    throw 'rejected' in reply
      ? new errors.InvalidSelectorError(`The XPath '${expression}' ${reply.rejected}`)
      : new errors.InvalidSelectorError(`Invalid XPath '${expression.slice(0, 200)}': ${reply.failed}`);
  }

  private async inTurn<T>(task: () => Promise<T>): Promise<T> {
    const before = this.queue;
    let done!: () => void;
    this.queue = new Promise<void>((resolve) => (done = resolve));
    await before;
    try {
      return await task();
    } finally {
      done();
    }
  }

  /** Ends the worker; a later expression starts a new one. */
  async close(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    await worker?.terminate();
  }

  private run(request: XPathRequest): Promise<XPathReply> {
    const worker = (this.worker ??= this.start());
    return new Promise((resolve) => {
      const finish = (reply: XPathReply) => {
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        resolve(reply);
      };
      // A worker that was stopped is replaced by the next call
      const stop = (reason: string) => {
        if (this.worker === worker) {
          this.worker = undefined;
        }
        void worker.terminate();
        finish({failed: reason});
      };
      const onMessage = (message: {id: number; reply: XPathReply}) => {
        if (message.id === request.id) {
          finish(message.reply);
        }
      };
      const onError = (err: Error & {code?: string}) =>
        stop(
          err.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? `it needs more than ${this.limits.heapMb} MB of memory`
            : err.message,
        );
      const onExit = () => stop('the evaluation was stopped');
      const timer = setTimeout(() => stop(`it takes longer than ${this.limits.timeoutMs} ms`), this.limits.timeoutMs);
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      worker.postMessage(request);
    });
  }

  private start(): Worker {
    const worker = new Worker(new URL('./xpath-worker.js', import.meta.url), {
      resourceLimits: {maxOldGenerationSizeMb: this.limits.heapMb},
    });
    // An idle worker must not keep the server from exiting
    worker.unref();
    // A worker that died between expressions is replaced too
    worker.once('exit', () => {
      if (this.worker === worker) {
        this.worker = undefined;
      }
    });
    return worker;
  }
}

import {fork} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';

import {errors} from 'appium/driver.js';

import type {Hierarchy} from './hierarchy.js';
import type {ViewNode} from './types.js';

/** What the process is asked: the views an expression selects. */
export interface XPathRequest {
  /** The hierarchy as XML; null for the one sent last, which the process has kept as a document. */
  xml: string | null;
  expression: string;
  /** Position of the context view among the views. */
  context?: number;
}

/** The positions of the selected views, why the expression selects wrongly, or what made it fail. */
export type XPathReply = {indexes: number[]} | {rejected: string} | {failed: string};

/** What one request may use before the process is stopped. */
export interface XPathLimits {
  timeoutMs: number;
  /** Old-space heap of the process, which holds the hierarchy too. */
  heapMb: number;
}

const DEFAULT_LIMITS: XPathLimits = {timeoutMs: 10_000, heapMb: 256};
const START_TIMEOUT_MS = 30_000;

/**
 * Evaluates XPath on the hierarchy in a child process with limits, so that an expression that takes too long
 * or too much memory ends the process (a new one starts with the next one) and not the Appium server.
 * Not a worker thread: V8 aborts the whole process on some of its out-of-memory errors.
 */
export class XPathRunner {
  private child: ChildProcess | null = null;
  /** Counts the closes: a request made before one is refused. */
  private generation = 0;
  /** The XML that the process holds as a document. */
  private sentXml: string | null = null;
  /** Expressions run one after the other: the process has one hierarchy loaded at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly limits: XPathLimits = DEFAULT_LIMITS) {}

  /**
   * Views the expression selects, in document order.
   * @param context - Element-scoped search: the view is the context node of the expression and is not returned
   * @throws {errors.InvalidSelectorError} If the expression is malformed, does not select views, or takes too long or too much memory
   */
  async select(hierarchy: Hierarchy, expression: string, context?: ViewNode): Promise<ViewNode[]> {
    const xml = hierarchy.toXml();
    const generation = this.generation;
    const reply = await this.inTurn(async () => {
      const unchanged = this.child?.connected && xml === this.sentXml;
      return await this.exchange({xml: unchanged ? null : xml, expression, context: context?.index}, xml, generation);
    });
    if ('indexes' in reply) {
      return reply.indexes.map((index) => hierarchy.views[index]);
    }
    throw 'rejected' in reply
      ? new errors.InvalidSelectorError(`The XPath '${expression.slice(0, 200)}' ${reply.rejected}`)
      : new errors.InvalidSelectorError(`Invalid XPath '${expression.slice(0, 200)}': ${reply.failed}`);
  }

  /** Ends the process and refuses the expressions that wait; a later expression starts a new process. */
  close(): void {
    this.generation++;
    this.stop();
  }

  /** Runs the requests one after the other; the limits of each apply when its turn comes. */
  private async inTurn<T>(task: () => Promise<T>): Promise<T> {
    const before = this.queue;
    const turn = (async () => {
      await before;
      return await task();
    })();
    this.queue = Promise.allSettled([turn]);
    return await turn;
  }

  /** @param xml - What the process holds after this request */
  private async exchange(request: XPathRequest, xml: string, generation: number): Promise<XPathReply> {
    const child = await this.start(generation);
    child.send(request);
    const outcome = await receive(child, this.limits.timeoutMs);
    if (outcome === 'exit' || outcome === 'timeout') {
      this.stop();
      this.checkOpen(generation);
      return {
        failed:
          outcome === 'timeout'
            ? `it takes longer than ${this.limits.timeoutMs} ms`
            : `it needs more than ${this.limits.heapMb} MB of memory, or crashed`,
      };
    }
    this.sentXml = xml;
    return outcome.message as XPathReply;
  }

  /** The running process, started if there is none. */
  private async start(generation: number): Promise<ChildProcess> {
    this.checkOpen(generation);
    if (this.child?.connected) {
      return this.child;
    }
    this.stop();
    const child = fork(new URL('./xpath-process.js', import.meta.url), [], {
      // A flag on the command line wins over `NODE_OPTIONS` of the server
      execArgv: [`--max-old-space-size=${this.limits.heapMb}`],
      // Copies strings as they are
      serialization: 'advanced',
      // A crashing process would dump its heap statistics into the server log
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    // Failures are seen by `receive`, and one that comes later must not end the server
    child.on('error', () => {});
    // An idle process must not keep the server from exiting
    child.unref();
    child.channel?.unref();
    this.child = child;
    // The first message only says that the process is ready
    if (typeof (await receive(child, START_TIMEOUT_MS)) === 'string') {
      this.stop();
      this.checkOpen(generation);
      throw new Error('Cannot start the XPath process');
    }
    return child;
  }

  private stop(): void {
    this.child?.kill('SIGKILL');
    this.child = null;
    this.sentXml = null;
  }

  private checkOpen(generation: number): void {
    if (generation !== this.generation) {
      throw new Error('Cannot evaluate XPath: the Detox session is stopped');
    }
  }
}

/** The next message of the process, or why there is none. */
async function receive(child: ChildProcess, timeoutMs: number): Promise<{message: unknown} | 'exit' | 'timeout'> {
  return await new Promise((resolve) => {
    const finish = (outcome: {message: unknown} | 'exit' | 'timeout') => {
      clearTimeout(timer);
      child.off('message', onMessage).off('exit', onExit).off('error', onExit);
      resolve(outcome);
    };
    const onMessage = (message: unknown) => finish({message});
    const onExit = () => finish('exit');
    const timer = setTimeout(() => finish('timeout'), timeoutMs);
    child.on('message', onMessage).on('exit', onExit).on('error', onExit);
  });
}

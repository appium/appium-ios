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

/** Evaluates XPath on the hierarchy in a child process with limits, so that a costly expression cannot take the server down. */
export class XPathRunner {
  private child: ChildProcess | null = null;
  private closed = false;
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
    const reply = await this.inTurn(async () => await this.exchange(xml, expression, context?.index));
    if ('indexes' in reply) {
      return reply.indexes.map((index) => hierarchy.views[index]);
    }
    throw 'rejected' in reply
      ? new errors.InvalidSelectorError(`The XPath '${expression.slice(0, 200)}' ${reply.rejected}`)
      : new errors.InvalidSelectorError(`Invalid XPath '${expression.slice(0, 200)}': ${reply.failed}`);
  }

  /** Ends the process and refuses the expressions that wait and the ones that follow. */
  close(): void {
    this.closed = true;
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

  /** Asks the process; one that was killed from outside (idle or not) is replaced once, as the expression is not at fault. */
  private async exchange(xml: string, expression: string, context?: number): Promise<XPathReply> {
    for (let retried = false; ; retried = true) {
      const child = await this.start();
      child.send({xml: xml === this.sentXml ? null : xml, expression, context} satisfies XPathRequest);
      const outcome = await receive(child, this.limits.timeoutMs);
      if ('message' in outcome) {
        this.sentXml = xml;
        return outcome.message as XPathReply;
      }
      this.stop();
      this.checkOpen();
      if ('ended' in outcome && !retried && isKilledFromOutside(outcome.ended)) {
        continue;
      }
      return {
        failed:
          'timedOut' in outcome
            ? `it takes longer than ${this.limits.timeoutMs} ms`
            : `it needs more than ${this.limits.heapMb} MB of memory, or crashed`,
      };
    }
  }

  /** The running process, started if there is none. */
  private async start(): Promise<ChildProcess> {
    this.checkOpen();
    if (this.child?.connected) {
      return this.child;
    }
    this.stop();
    const child = fork(new URL('./xpath-process.js', import.meta.url), [String(this.limits.timeoutMs)], {
      execArgv: [`--max-old-space-size=${this.limits.heapMb}`],
      // Other heap flags of the server (a percentage, say) would override the limit
      env: {...process.env, NODE_OPTIONS: ''},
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
    if (!('message' in (await receive(child, START_TIMEOUT_MS)))) {
      this.stop();
      this.checkOpen();
      throw new Error('Cannot start the XPath process');
    }
    return child;
  }

  private stop(): void {
    this.child?.kill('SIGKILL');
    this.child = null;
    this.sentXml = null;
  }

  private checkOpen(): void {
    if (this.closed) {
      throw new Error('Cannot evaluate XPath: the Detox session is stopped');
    }
  }
}

/** How the process ended: by a signal, with a code, or unknown. */
type Ended = NodeJS.Signals | number | null;

type Outcome = {message: unknown} | {ended: Ended} | {timedOut: true};

/** A kill from outside is not the expression's doing; a crash, an abort of V8 or an exit by itself may be. */
function isKilledFromOutside(ended: Ended): boolean {
  return ended === null || ended === 'SIGKILL' || ended === 'SIGTERM' || ended === 'SIGINT' || ended === 'SIGHUP';
}

/** The next message of the process, or why there is none. */
async function receive(child: ChildProcess, timeoutMs: number): Promise<Outcome> {
  return await new Promise((resolve) => {
    const finish = (outcome: Outcome) => {
      clearTimeout(timer);
      child.off('message', onMessage).off('exit', onExit).off('error', onError);
      resolve(outcome);
    };
    const onMessage = (message: unknown) => finish({message});
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => finish({ended: signal ?? code});
    const onError = () => finish({ended: null});
    const timer = setTimeout(() => finish({timedOut: true}), timeoutMs);
    child.on('message', onMessage).on('exit', onExit).on('error', onError);
  });
}

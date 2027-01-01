import {errors} from '@appium/base-driver';
import {util, timing} from '@appium/support';
import type {StringRecord} from '@appium/types';
import {retryInterval, withTimeout} from 'asyncbox';

import {getScriptForAtom} from '../atoms.js';
import type {AtomName} from '../atoms.js';
import {createAsyncCallback, createPagePromise} from '../page-scripts/async-execute.js';
import {toCallExpression} from '../page-scripts/serialize.js';
import type {RemoteDebugger} from '../remote-debugger.js';
import type {AppIdKey, PageIdKey, ScriptExecutionOptions, ExecuteAtomOptions} from '../types.js';
import {
  checkParams,
  simpleStringify,
  convertJavascriptEvaluationResult,
  runInBackground,
  RESPONSE_LOG_LENGTH,
} from '../utils/index.js';
import {
  getAppIdKey,
  getPageIdKey,
  getGarbageCollectOnExecute,
  getEmulateUserGestureForInteractionAtoms,
} from './property-accessors.js';

/* How many milliseconds to wait for webkit to return a response before timing out */
const RPC_RESPONSE_TIMEOUT_MS = 5000;

/* Same limit as the atom */
const MAX_PROMISE_TIMEOUT_MS = 60 * 60 * 1000;
/* Lets the page timer, with its exact message, answer first */
const NODE_TIMEOUT_MARGIN_MS = 1000;
/** An atom which may return a promise. */
interface PromiseAtom {
  /** What gets waited for, as messages name it. */
  awaited: string;
  /** Whether `timeoutMs` limits the wait. */
  hasTimeout: boolean;
  getArgs: (args: any[], timeoutMs: number | undefined) => any[];
}

const PROMISE_ATOMS: Partial<Record<AtomName, PromiseAtom>> = {
  execute_script: {
    awaited: 'the promise returned by the script',
    hasTimeout: true,
    // stringify, default window, timeout
    getArgs: ([script, scriptArgs = []], timeoutMs) => [script, scriptArgs, true, undefined, timeoutMs],
  },
  // W3C has no timeout for actions, and the page could not be stopped by a Node timer anyway
  perform_actions: {awaited: 'the end of the actions', hasTimeout: false, getArgs: (args) => args},
};

/** Options of the promise-returning atoms of executeAtom. */
interface PromiseAtomOptions {
  timeoutMs?: number;
  emulateUserGesture?: boolean;
}

/** App and page keys of the selected page. */
interface PageKeys {
  appIdKey: AppIdKey;
  pageIdKey: PageIdKey;
}

/**
 * Executes a Selenium atom in Safari by generating the atom script and
 * executing it in the page context.
 *
 * `execute_script` awaits a returned thenable (https://w3c.github.io/webdriver/#execute-script).
 *
 * @param atom - Name of the Selenium atom to execute (see atoms/ directory).
 * @param args - Arguments to pass to the atom function. Defaults to empty array.
 * @param frames - Frame context array for frame-specific execution. Defaults to empty array.
 * @param options - Options for this evaluation only. An explicit user-gesture value
 * overrides the opt-in interaction-atom policy. Without either opt-in, emulation
 * defaults to false.
 * @returns A promise that resolves to the result received from the atom execution.
 * @example
 * // Opt in for this call without enabling the interaction-atom policy.
 * await remoteDebugger.executeAtom('click', [element], frames, {emulateUserGesture: true});
 * @see ScriptExecutionOptions.emulateUserGesture for user-activation side effects.
 */
export async function executeAtom<R = any>(
  this: RemoteDebugger,
  atom: AtomName,
  args: any[] = [],
  frames: string[] = [],
  options: ExecuteAtomOptions = {},
): Promise<R> {
  this.log.debug(`Executing atom '${atom}' with 'args=${JSON.stringify(args)}; frames=${frames.join(',')}'`);
  const emulateUserGesture =
    options.emulateUserGesture ?? (getEmulateUserGestureForInteractionAtoms(this) && isGestureInteraction(atom, args));
  const promiseAtom = PROMISE_ATOMS[atom];
  let value: any;
  if (promiseAtom) {
    const timeoutMs = promiseAtom.hasTimeout ? options.timeoutMs : undefined;
    const executor = new PromiseAtomExecutor(this, promiseAtom.awaited, {timeoutMs, emulateUserGesture});
    value = await executor.run(atom, promiseAtom.getArgs(args, timeoutMs), frames);
  } else {
    value = await this.execute<R>(await getScriptForAtom(atom, args, frames), undefined, {emulateUserGesture});
  }
  this.log.debug(
    `Received result for atom '${atom}' execution: ${util.truncateString(simpleStringify(value), RESPONSE_LOG_LENGTH)}`,
  );
  return value;
}

/**
 * Executes a Selenium atom asynchronously by creating a Promise in the page context
 * and waiting for the atom to resolve it. Falls back to polling if Runtime.awaitPromise
 * is not available.
 *
 * @param atom - Name of the Selenium atom to execute (see atoms/ directory).
 * @param args - Arguments to pass to the atom function. Defaults to empty array.
 *               If args[2] is provided, it will be used as the timeout in milliseconds.
 * @param frames - Frame context array for frame-specific execution. Defaults to empty array.
 * @returns A promise that resolves to the result received from the atom execution.
 */
export async function executeAtomAsync<R = any>(
  this: RemoteDebugger,
  atom: AtomName,
  args: any[] = [],
  frames: string[] = [],
): Promise<R> {
  return await new AsyncAtomExecutor(this).run(atom, args, frames);
}

/**
 * Executes a JavaScript command in the page context and returns the result.
 * Optionally performs garbage collection before execution if configured.
 *
 * @param command - The JavaScript command string to execute.
 * @param override - Deprecated and unused parameter; does not enable user-gesture emulation.
 * @param options - Options for this evaluation only; user-gesture emulation defaults to false.
 * @returns A promise that resolves to the result of the JavaScript evaluation,
 *          converted to a usable format.
 * @example
 * await remoteDebugger.execute(command, undefined, {emulateUserGesture: true});
 * @see ScriptExecutionOptions.emulateUserGesture for user-activation side effects.
 */
export async function execute<R = any>(
  this: RemoteDebugger,
  command: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for API compatibility
  override?: boolean,
  options: ScriptExecutionOptions = {},
): Promise<R> {
  const {appIdKey, pageIdKey} = checkParams({
    appIdKey: getAppIdKey(this),
    pageIdKey: getPageIdKey(this),
  });

  if (getGarbageCollectOnExecute(this)) {
    await this.garbageCollect();
  }

  const rpcClient = this.requireRpcClient(true);
  await rpcClient.waitForPage(appIdKey as AppIdKey, pageIdKey as PageIdKey);
  this.log.debug(`Sending javascript command: '${util.truncateString(command, 50)}'`);
  const res = await rpcClient.send('Runtime.evaluate', {
    expression: command,
    emulateUserGesture: options.emulateUserGesture ?? false,
    returnByValue: true,
    appIdKey,
    pageIdKey,
  });
  return convertJavascriptEvaluationResult(res) as R;
}

/**
 * Calls a JavaScript function on a remote object identified by objectId.
 * Optionally performs garbage collection before execution if configured.
 *
 * @param objectId - The object identifier of the remote object to call the function on.
 * @param fn - The function declaration string to execute on the object.
 * @param args - Optional array of arguments to pass to the function.
 * @returns A promise that resolves to the result of the function call,
 *          converted to a usable format.
 */
export async function callFunction<R = any>(
  this: RemoteDebugger,
  objectId: string,
  fn: string,
  args?: any[],
): Promise<R> {
  const {appIdKey, pageIdKey} = checkParams({
    appIdKey: getAppIdKey(this),
    pageIdKey: getPageIdKey(this),
  });

  if (getGarbageCollectOnExecute(this)) {
    await this.garbageCollect();
  }

  this.log.debug('Calling javascript function');
  const res = await this.requireRpcClient(true).send('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: fn,
    arguments: args,
    returnByValue: true,
    appIdKey,
    pageIdKey,
  });

  return convertJavascriptEvaluationResult(res) as R;
}

/** `Runtime.evaluate` on the given page. Returns the raw result. */
async function evaluateOnPage(
  rd: RemoteDebugger,
  keys: PageKeys,
  command: string,
  opts: {emulateUserGesture: boolean; returnByValue: boolean},
): Promise<any> {
  if (getGarbageCollectOnExecute(rd)) {
    await rd.garbageCollect(undefined, keys);
  }
  const rpcClient = rd.requireRpcClient(true);
  await rpcClient.waitForPage(keys.appIdKey, keys.pageIdKey);
  rd.log.debug(`Sending javascript command: '${util.truncateString(command, 50)}'`);
  return await rpcClient.send('Runtime.evaluate', {expression: command, ...opts, ...keys});
}

/** Drops the inspector's reference to a page object. Not awaited: a busy page may not answer. */
function releaseRemoteObject(rd: RemoteDebugger, objectId: string, keys: PageKeys): void {
  runInBackground(
    (async () =>
      await rd
        .requireRpcClient(true)
        // the abort drops the reply listeners of a command that is never answered
        .send('Runtime.releaseObject', {objectId, ...keys}, true, AbortSignal.timeout(RPC_RESPONSE_TIMEOUT_MS)))(),
    (e: Error) => rd.log.debug(`Could not release the remote object '${objectId}': ${e.message}`),
  );
}

/** Keep the compatibility policy narrower than arbitrary JavaScript or special-key input. */
function isGestureInteraction(atom: AtomName, args: any[]): boolean {
  if (atom === 'click' || atom === 'clear' || atom === 'submit') {
    return true;
  }
  if (atom === 'perform_actions') {
    return hasGestureAction(args[0]);
  }
  if (atom !== 'type') {
    return false;
  }
  const values = Array.isArray(args[1]) ? args[1] : [args[1]];
  if (!values.every((value) => typeof value === 'string' || typeof value === 'number')) {
    return false;
  }
  const text = values.join('');
  // WebDriver's private-use keys include Escape and modifier shortcuts. Permit
  // only Enter/Return; callers can still opt in explicitly for other keys.
  const hasOnlyTextOrNewlines = Array.from(text).every(
    (char) => char === '\n' || (char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
  );
  return text.length > 0 && hasOnlyTextOrNewlines && !/[\uE000-\uE005\uE008-\uF8FF]/u.test(text);
}

/** Whether W3C actions press or release a pointer, or else type only text and newlines. */
function hasGestureAction(sources: unknown): boolean {
  const actions: any[] = Array.isArray(sources) ? sources.flatMap((source) => source?.actions ?? []) : [];
  // a click fires on the release, which may come in a call of its own
  if (actions.some((action) => action?.type === 'pointerDown' || action?.type === 'pointerUp')) {
    return true;
  }
  const keys = actions
    .filter((action) => action?.type === 'keyDown')
    .map(({value}) => (value === '\uE006' || value === '\uE007' ? '\n' : value));
  return isGestureInteraction('type', [undefined, keys]);
}

/**
 * The atoms of `PROMISE_ATOMS`: one `Runtime.evaluate` of the atom (stringify, no returnByValue): a
 * sync result is a string; a returned promise comes back as an object, awaited by
 * `Runtime.awaitPromise`.
 */
class PromiseAtomExecutor {
  /** The promise exists only on the page that created it. */
  private readonly keys: PageKeys;

  /**
   * @param rd - The remote debugger with the selected page.
   * @param awaited - What gets waited for, as messages name it.
   * @param opts - Timeout and user gesture for this call.
   * @throws When no app or page is selected.
   */
  constructor(
    private readonly rd: RemoteDebugger,
    private readonly awaited: string,
    private readonly opts: PromiseAtomOptions,
  ) {
    this.keys = checkParams({appIdKey: getAppIdKey(rd), pageIdKey: getPageIdKey(rd)}) as PageKeys;
  }

  /**
   * Runs the atom and waits for a promise that it returns.
   *
   * @param atom - Name of the atom.
   * @param args - Arguments of the atom.
   * @param frames - Frame context array for frame-specific execution.
   * @returns The value of the atom, or of the promise that it returns.
   * @throws {errors.ScriptTimeoutError} When the promise does not settle within `timeoutMs`.
   * @throws {errors.UnknownError} When the page goes before the promise settles.
   */
  async run(atom: AtomName, args: any[], frames: string[]): Promise<any> {
    const atomScript = await getScriptForAtom(atom, args, frames);
    // the gesture is for the script only
    const res = await evaluateOnPage(this.rd, this.keys, atomScript, {
      emulateUserGesture: this.opts.emulateUserGesture ?? false,
      returnByValue: false,
    });
    const promiseObjectId = res?.result?.objectId;
    if (!promiseObjectId) {
      return convertJavascriptEvaluationResult(res);
    }
    try {
      return await this.awaitPromise(promiseObjectId);
    } finally {
      releaseRemoteObject(this.rd, promiseObjectId, this.keys);
    }
  }

  private async awaitPromise(promiseObjectId: string): Promise<any> {
    const {timeoutMs} = this.opts;
    // the same limit as the atom's page timer
    const limitMs =
      typeof timeoutMs === 'number' ? Math.min(Math.max(0, timeoutMs), MAX_PROMISE_TIMEOUT_MS) : undefined;
    this.rd.log.debug(
      limitMs === undefined
        ? `Waiting for ${this.awaited} with no timeout`
        : `Waiting up to ${limitMs} ms for ${this.awaited} (Node backup timer: +${NODE_TIMEOUT_MARGIN_MS} ms)`,
    );
    const wait = this.rd.requireRpcClient(true).send('Runtime.awaitPromise', {
      promiseObjectId,
      returnByValue: true,
      ...this.keys,
    });
    const settled = limitMs === undefined ? await wait : await this.waitWithTimeout(wait, limitMs);
    // success: the atom's JSON string; WebKit error: an object (e.g. page gone before the wait)
    // no atom response: the page changed
    const pageChanged = `The page changed before ${this.awaited} settled`;
    if (settled?.error) {
      throw new errors.UnknownError(settled.error.message ?? pageChanged);
    }
    if (typeof settled !== 'string') {
      throw new errors.UnknownError(pageChanged);
    }
    return convertJavascriptEvaluationResult(settled);
  }

  /** W3C: the remote end ends the wait, also when the page timer cannot fire. */
  private async waitWithTimeout<T>(wait: Promise<T>, limitMs: number): Promise<T> {
    return await withTimeout(
      wait,
      limitMs + NODE_TIMEOUT_MARGIN_MS,
      new errors.ScriptTimeoutError(`Timed out waiting for ${this.awaited} after ${limitMs} ms`),
    );
  }
}

/**
 * The atom settles a promise created on the page, which `Runtime.awaitPromise` waits for.
 * Every command goes to the page selected at the start.
 */
class AsyncAtomExecutor {
  private readonly keys: PageKeys;
  private readonly promiseName = `appiumAsyncExecutePromise${util.uuidV4().replace(/-/g, '')}`;

  /**
   * @param rd - The remote debugger with the selected page.
   * @throws When no app or page is selected.
   */
  constructor(private readonly rd: RemoteDebugger) {
    this.keys = checkParams({appIdKey: getAppIdKey(rd), pageIdKey: getPageIdKey(rd)}) as PageKeys;
  }

  /**
   * Runs an atom which calls back with its result.
   *
   * @param atom - Name of the atom.
   * @param args - Arguments of the atom; `args[2]` is the timeout in milliseconds.
   * @param frames - Frame context array for frame-specific execution.
   * @returns The value that the atom calls back with.
   */
  async run(atom: AtomName, args: any[], frames: string[]): Promise<any> {
    const promiseObjectId = await this.createPagePromise();
    try {
      // the promise is on the top window, whatever `frames` is
      const asyncCallBack = toCallExpression(createAsyncCallback, this.promiseName);
      const atomScript = await getScriptForAtom(atom, args, frames, asyncCallBack);
      convertJavascriptEvaluationResult(
        await evaluateOnPage(this.rd, this.keys, atomScript, {emulateUserGesture: false, returnByValue: true}),
      );
      return convertJavascriptEvaluationResult(await this.awaitPromise(promiseObjectId, args));
    } finally {
      this.disposePagePromise(promiseObjectId);
    }
  }

  private async send(method: string, opts: StringRecord, signal?: AbortSignal): Promise<any> {
    return await this.rd
      .requireRpcClient(true)
      .send(method, {returnByValue: false, ...this.keys, ...opts}, true, signal);
  }

  /** Creates the promise, with its resolvers, on the page. Gives its object id. */
  private async createPagePromise(): Promise<string> {
    const obj = await this.send('Runtime.evaluate', {
      expression: toCallExpression(createPagePromise, this.promiseName),
    });
    return obj.result.objectId;
  }

  private async awaitPromise(promiseObjectId: string, args: any[]): Promise<any> {
    try {
      return await this.send('Runtime.awaitPromise', {promiseObjectId, returnByValue: true, generatePreview: true});
    } catch (err: any) {
      if (!err.message.includes(`'Runtime.awaitPromise' was not found`)) {
        throw err;
      }
      return await this.pollForResult(args.length >= 3 ? args[2] : RPC_RESPONSE_TIMEOUT_MS);
    }
  }

  /** awaitPromise is not always available, so simulate it with poll. */
  private async pollForResult(timeout: number): Promise<any> {
    const retryWait = 100;
    // if the timeout math turns up 0 retries, make sure it happens once
    const retries = parseInt(`${timeout / retryWait}`, 10) || 1;
    const timer = new timing.Timer().start();
    this.rd.log.debug(`Waiting up to ${timeout}ms for async execute to finish`);
    return await retryInterval(retries, retryWait, async () => {
      // the atom _will_ return, either because it finished or an error
      // including a timeout error
      const hasValue = await this.send('Runtime.evaluate', {
        expression: `window.hasOwnProperty('${this.promiseName}Value');`,
        returnByValue: true,
      });
      if (hasValue) {
        // we only put the property on `window` when the callback is called,
        // so if it is there, everything is done
        return await this.send('Runtime.evaluate', {
          expression: `window.${this.promiseName}Value;`,
          returnByValue: true,
        });
      }
      // throw a TimeoutError, or else it needs to be caught and re-thrown
      throw new errors.TimeoutError(
        `Timed out waiting for asynchronous script ` +
          `result after ${timer.getDuration().asMilliSeconds.toFixed(0)}ms'));`,
      );
    });
  }

  /** Not awaited: a busy or closed page may not answer. */
  private disposePagePromise(promiseObjectId: string): void {
    runInBackground(
      this.send(
        'Runtime.evaluate',
        {expression: `delete window.${this.promiseName};delete window.${this.promiseName}Value;`, returnByValue: true},
        AbortSignal.timeout(RPC_RESPONSE_TIMEOUT_MS),
      ),
      (e: Error) => this.rd.log.debug(`Could not delete '${this.promiseName}': ${e.message}`),
    );
    releaseRemoteObject(this.rd, promiseObjectId, this.keys);
  }
}

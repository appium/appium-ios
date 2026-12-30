import {BotError, ErrorCode, isBotError, stateForCode} from './error.js';

/**
 * An arbitrary function of unknown arity/signature, as decompiled from an injected script. Uses
 * `any` params (not `unknown`) so concretely-typed functions (e.g. `(el: Element) => void`) remain
 * assignable to it.
 */
export type AnyFunction = (...args: any[]) => unknown;

/** Key used to identify DOM elements in the WebDriver wire protocol. */
export const ELEMENT_KEY = 'ELEMENT';

/** Key used to identify DOM elements in the W3C WebDriver wire protocol. */
export const W3C_ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';

/** Key used to identify Window objects in the WebDriver wire protocol. */
export const WINDOW_KEY = 'WINDOW';

/**
 * Converts a value to a JSON-friendly value so it can be stringified for transmission:
 *  - booleans, numbers, strings, and null are returned as-is
 *  - undefined values become null
 *  - functions become their source string
 *  - each element of an array is recursively processed
 *  - DOM elements/documents are wrapped as WebDriver element handles
 *  - Windows are wrapped as WebDriver window handles
 *  - all other objects are treated as hash-maps, recursively processed for string/number keys
 */
export function wrapValue(value: unknown): unknown {
  function wrap(value: unknown, seen: object[]): unknown {
    if (value === null || value === undefined) {
      return null;
    }

    switch (typeof value) {
      case 'string':
      case 'number':
      case 'boolean':
        return value;

      case 'function':
        return value.toString();

      case 'object':
        break;

      default:
        return null;
    }

    const obj = value as Record<string, unknown>;

    if (seen.includes(obj)) {
      throw new BotError(ErrorCode.JAVASCRIPT_ERROR, 'Recursive object cannot be transferred');
    }

    // Sniff out DOM elements/documents/shadow roots via duck-typing rather than instanceof, since
    // instanceof may not always work (e.g. a value from another window/realm). A ShadowRoot has a
    // `host` back-reference to its host element, so without this it would fall through to
    // plain-object serialization below and recurse forever via `host.shadowRoot === obj`.
    if (
      'nodeType' in obj &&
      (obj.nodeType === Node.ELEMENT_NODE ||
        obj.nodeType === Node.DOCUMENT_NODE ||
        (obj.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in obj))
    ) {
      const elementKey = addElement(obj as unknown as Element);
      return {[ELEMENT_KEY]: elementKey, [W3C_ELEMENT_KEY]: elementKey};
    }

    // Sniff out a Window.
    if ('document' in obj) {
      return {[WINDOW_KEY]: addElement(obj as unknown as Window)};
    }

    if (Array.isArray(value)) {
      return value.map((v) => wrap(v, seen));
    }

    seen = [...seen, obj];
    if (isArrayLike(value)) {
      return Array.from(value as ArrayLike<unknown>).map((v) => wrap(v, seen));
    }

    const result: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      result[key] = wrap(obj[key], seen);
    }
    return result;
  }

  return wrap(value, []);
}

/**
 * Unwraps any DOM elements encoded in the given value.
 */
export function unwrapValue(value: unknown, doc?: Document): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => unwrapValue(v, doc));
  }

  if (isPlainObjectLike(value)) {
    if (typeof value === 'function') {
      return value;
    }

    const obj = value as Record<string, unknown>;
    if (ELEMENT_KEY in obj) {
      return getElement(obj[ELEMENT_KEY] as string, doc);
    }
    if (W3C_ELEMENT_KEY in obj) {
      return getElement(obj[W3C_ELEMENT_KEY] as string, doc);
    }
    if (WINDOW_KEY in obj) {
      return getElement(obj[WINDOW_KEY] as string, doc);
    }

    const result: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      result[key] = unwrapValue(obj[key], doc);
    }
    return result;
  }

  return value;
}

/** The status/value envelope used to report the result of an injected script back to the caller. */
export interface ResponseObject {
  status: ErrorCode;
  value: unknown;
}

/**
 * Wraps the response to an injected script that executed successfully, so it can be JSON-ified
 * for transmission to the process that injected the script.
 */
export function wrapResponse(value: unknown): ResponseObject {
  return {status: ErrorCode.SUCCESS, value: wrapValue(value)};
}

/**
 * Wraps a JavaScript error in an object literal so it can be JSON-ified for transmission. The
 * wrapped value carries both the legacy numeric status code and its W3C WebDriver error string
 * equivalent, so callers can consume either. A thrown BotError keeps its code; any other value,
 * even one with a `code` (e.g. a DOMException), is an unknown error.
 */
export function wrapError(err: unknown): ResponseObject {
  const code = getAutomationErrorCode(err) ?? ErrorCode.UNKNOWN_ERROR;
  return {
    status: code,
    value: {
      message: getErrorMessage(err, ''),
      error: stateForCode(code),
    },
  };
}

/** The message of a script error that has no text of its own. */
export const SCRIPT_ERROR_FALLBACK = 'The script threw an error';

/** The code of a thrown BotError of this bundle, or undefined for any other value, even one that claims to be one. */
function getAutomationErrorCode(value: unknown): ErrorCode | undefined {
  return isBotError(value) ? value.code : undefined;
}

/**
 * The message of a thrown value or rejection reason, or `fallback` if it has no text or cannot be read.
 * An error name other than `Error` leads the message; an object without a message is JSON-ified.
 */
export function getErrorMessage(reason: unknown, fallback: string): string {
  let message = '';
  try {
    if (reason !== null && reason !== undefined) {
      const text = (reason as {message?: unknown}).message;
      if (text !== undefined) {
        // a BotError has its own name, such as StaleElementReferenceError: no prefix
        const name =
          getAutomationErrorCode(reason) === undefined ? String((reason as {name?: unknown}).name ?? '') : '';
        message = String(text);
        message = name && name !== 'Error' ? (message ? `${name}: ${message}` : name) : message;
      } else {
        message = typeof reason === 'object' ? (JSON.stringify(reason) ?? '') : String(reason);
        message = message === '{}' ? '' : message;
      }
    }
  } catch {
    // e.g. Object.create(null), a circular object or a throwing getter
  }
  return message || fallback;
}

/**
 * A thrown BotError keeps its code; any other thrown value is a script error (W3C `javascript error`).
 * Not the `code` of the value: a DOMException has one that is no WebDriver code.
 */
export function toBotError(thrown: unknown, fallback: string): BotError {
  return new BotError(getAutomationErrorCode(thrown) ?? ErrorCode.JAVASCRIPT_ERROR, getErrorMessage(thrown, fallback));
}

/**
 * Executes an injected script. Should never be called from within JavaScript itself — used from
 * an external source injecting a script for execution.
 */
export function executeScript(
  fn: AnyFunction | string,
  args: unknown[],
  stringify?: boolean,
  win: Window = window,
): string | ResponseObject {
  let ret: ResponseObject;
  try {
    const recompiled = recompileFunction(fn, win);
    const unwrappedArgs = unwrapValue(args, win.document) as unknown[];
    ret = wrapResponse(recompiled.apply(null, unwrappedArgs));
  } catch (ex) {
    ret = wrapError(ex);
  }
  return stringify ? JSON.stringify(ret) : ret;
}

/** iOS Safari can fire pagehide without unload, e.g. for the back/forward cache. */
export const PAGE_LEAVE_EVENTS = ['unload', 'pagehide'];

/**
 * Executes an injected script expected to finish asynchronously before `timeout`. When the
 * script finishes (by invoking its supplied callback) or an error/timeout occurs, `onDone` is
 * invoked with a single {@link ResponseObject} argument (or its JSON string, if `stringify`).
 */
export function executeAsyncScript(
  fn: AnyFunction | string,
  args: unknown[],
  timeout: number,
  onDone: (result: string | ResponseObject) => void,
  stringify?: boolean,
  win: Window = window,
): void {
  let timeoutId: ReturnType<Window['setTimeout']>;
  let responseSent = false;

  function sendResponse(status: ErrorCode, value: unknown): void {
    if (responseSent) {
      return;
    }
    // Before onDone: a throwing onDone must not get a second response
    responseSent = true;
    for (const event of PAGE_LEAVE_EVENTS) {
      win.removeEventListener(event, onunload, true);
    }
    win.clearTimeout(timeoutId);

    let wrapped: ResponseObject;
    if (status !== ErrorCode.SUCCESS) {
      const err = value as {message?: string; stack?: string} | null | undefined;
      const botError = new BotError(status, err?.message || `${value}`);
      botError.stack = err?.stack || '';
      wrapped = wrapError(botError);
    } else {
      wrapped = wrapResponse(value);
    }
    onDone(stringify ? JSON.stringify(wrapped) : wrapped);
  }

  function onunload(): void {
    sendResponse(
      ErrorCode.UNKNOWN_ERROR,
      Error('Detected a page unload or pagehide event; asynchronous script execution does not work across page loads.'),
    );
  }

  if (win.closed) {
    sendResponse(ErrorCode.UNKNOWN_ERROR, 'Unable to execute script; the target window is closed.');
    return;
  }

  for (const event of PAGE_LEAVE_EVENTS) {
    win.addEventListener(event, onunload, true);
  }

  const startTime = Date.now();
  try {
    const recompiled = recompileFunction(fn, win);
    const unwrappedArgs = unwrapValue(args, win.document) as unknown[];
    unwrappedArgs.push((value: unknown) => sendResponse(ErrorCode.SUCCESS, value));
    recompiled.apply(win, unwrappedArgs);

    // Register the timeout *after* invoking the function, so a callback invoked synchronously
    // (or with a 0-based timeout) doesn't spuriously time out.
    timeoutId = win.setTimeout(
      () => {
        sendResponse(
          ErrorCode.SCRIPT_TIMEOUT,
          Error(`Timed out waiting for asynchronous script result after ${Date.now() - startTime} ms`),
        );
      },
      Math.max(0, timeout),
    );
  } catch (ex) {
    const botError = toBotError(ex, SCRIPT_ERROR_FALLBACK);
    sendResponse(botError.code, botError);
  }
}

/** The prefix for each key stored in the cache. */
export const ELEMENT_KEY_PREFIX = ':wdc:';

/**
 * Adds an element (or Window) to its owner document's cache.
 * @return The key generated for the cached element.
 */
export function addElement(el: Element | Window): string {
  // For a Window, `ownerDocument` is undefined, so this (like the original Selenium code) falls
  // back to the currently executing document/frame's cache rather than the target window's own.
  const ownerDocument = (el as unknown as {ownerDocument?: Document}).ownerDocument;
  const cache = getCache(ownerDocument);
  const knownId = findId(cache, el);
  if (knownId !== undefined && cache.entries[knownId]) {
    return knownId;
  }
  // A closed window may keep its document alive, so a new window does not wait for the next sweep
  if (isWindow(el) || cache.size >= cache.sweepAt) {
    sweep(cache, ownerDocument || document);
  }
  const id = ELEMENT_KEY_PREFIX + cache.nextId++;
  // Elements are held weakly, so a detached one can be collected; Windows are few
  const ref = isWindow(el) ? holdStrongly(el) : holdElement(el);
  cache.entries[id] = ref;
  cache.size++;
  // Only a sweep frees a detached element held strongly, so do not let the next one wait
  if (ref.strong && !isWindow(el)) {
    cache.sweepAt = SWEEP_THRESHOLD;
  }
  cache.ids?.set(el, id);
  return id;
}

/**
 * Retrieves an element (or Window) from the cache, verifying it is still attached to the DOM (or
 * open, for a Window) before returning it.
 */
export function getElement(key: string, doc?: Document): Element | Window {
  const d = doc || document;
  const cache = getCache(d);
  const id = tryDecodeKey(key) ?? '';
  const ref = cache.entries[id];
  if (!ref) {
    // Throw STALE_ELEMENT_REFERENCE instead of NO_SUCH_ELEMENT, since the key may have been
    // defined by a prior document's cache.
    throw new BotError(ErrorCode.STALE_ELEMENT_REFERENCE, 'Element does not exist in cache');
  }

  const el = ref.deref();
  if (el && !isStale(d, el)) {
    return el;
  }

  if (el && isWindow(el)) {
    removeEntry(cache, id);
    throw new BotError(ErrorCode.NO_SUCH_WINDOW, 'Window has been closed.');
  }
  // A detached element held weakly keeps its id: it is valid again if the page re-attaches it
  if (!el || ref.strong) {
    removeEntry(cache, id);
  }
  throw new BotError(ErrorCode.STALE_ELEMENT_REFERENCE, 'Element is no longer attached to the DOM');
}

/** Decodes a cache key, or gives `undefined` if it is malformed (e.g. `bad%`). */
function tryDecodeKey(key: string): string | undefined {
  try {
    return decodeURIComponent(key);
  } catch {
    return undefined;
  }
}

function isPlainObjectLike(value: unknown): value is Record<string, unknown> {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function isArrayLike(val: unknown): val is ArrayLike<unknown> {
  if (Array.isArray(val)) {
    return true;
  }
  return typeof val === 'object' && val !== null && typeof (val as {length?: unknown}).length === 'number';
}

/**
 * Recompiles `fn` in the context of another window, so the correct symbol table is used when
 * the function is executed. Assumes `fn` can be decompiled via `Function.prototype.toString` and
 * only refers to symbols defined in the target window's context.
 */
function recompileFunction(fn: AnyFunction | string, theWindow: Window): AnyFunction {
  if (typeof fn === 'string') {
    return new (theWindow as unknown as {Function: FunctionConstructor}).Function(fn) as AnyFunction;
  }
  return theWindow === window
    ? fn
    : (new (theWindow as unknown as {Function: FunctionConstructor}).Function(
        `return (${fn}).apply(null,arguments);`,
      ) as AnyFunction);
}

// All atoms injected into a document share the cache stored under this key, so they must agree on
// its layout: change the key together with the layout.
const CACHE_KEY = '$wdc2_';

/** What the cache holds for an element or a window. */
interface ElementRef {
  deref(): Element | Window | undefined;
  /** Set if the garbage collector cannot free the target while it is cached. */
  strong?: boolean;
}

interface ElementCache {
  /** A plain object rather than a `Map`, as a page may declare its own `Map`. */
  entries: Record<string, ElementRef>;
  /** The number of entries. */
  size: number;
  /** Missing if the page has replaced `WeakMap`. */
  ids?: WeakMap<Element | Window, string>;
  nextId: number;
  /** The number of entries at which the next addition sweeps the cache. */
  sweepAt: number;
}

function getCache(doc?: Document): ElementCache {
  const d = (doc || document) as unknown as Record<string, ElementCache | undefined>;
  return (d[CACHE_KEY] ??= {
    entries: Object.create(null),
    size: 0,
    ids: createIds(),
    nextId: Date.now(),
    sweepAt: SWEEP_THRESHOLD,
  });
}

/**
 * The native constructor, unless the page has replaced it, as a replacement may hold strongly.
 * `globalThis` skips a `class WeakRef {}` of the page.
 */
function getNative<K extends 'WeakMap' | 'WeakRef'>(name: K): (typeof globalThis)[K] | undefined {
  try {
    const ctor = globalThis[name];
    // a regex literal, as the page may have replaced `RegExp` too
    const [, nativeName] =
      /^function (\w+)\(\)\s*\{\s*\[native code\]/.exec(Function.prototype.toString.call(ctor)) ?? [];
    return nativeName === name ? ctor : undefined;
  } catch {
    // e.g. a throwing getter of the page
    return undefined;
  }
}

function createIds(): ElementCache['ids'] {
  const NativeWeakMap = getNative('WeakMap');
  return NativeWeakMap && new NativeWeakMap();
}

/** A weak reference, or a strong one if the page has replaced `WeakRef`. */
function holdElement(el: Element): ElementRef {
  const NativeWeakRef = getNative('WeakRef');
  return NativeWeakRef ? new NativeWeakRef(el) : holdStrongly(el);
}

function holdStrongly(el: Element | Window): ElementRef {
  return {deref: () => el, strong: true};
}

function findId(cache: ElementCache, el: Element | Window): string | undefined {
  return cache.ids ? cache.ids.get(el) : Object.keys(cache.entries).find((id) => cache.entries[id].deref() === el);
}

function removeEntry(cache: ElementCache, id: string): void {
  delete cache.entries[id];
  cache.size--;
}

/** The smallest number of entries worth a sweep. */
const SWEEP_THRESHOLD = 200;

function isWindow(el: Element | Window): el is Window {
  return 'setInterval' in el;
}

/**
 * Determines whether a cached value is stale: a closed Window, or an Element no longer attached
 * to the document it was cached against.
 */
function isStale(doc: Document, el: Element | Window): boolean {
  if (isWindow(el)) {
    return !!el.closed;
  }

  // Make sure the element is still attached to the DOM.
  let node: Node | null = el as Node;
  while (node) {
    if (node === doc.documentElement) {
      return false;
    }
    if ((node as unknown as {host?: Node}).host && node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      node = (node as unknown as {host: Node}).host;
    }
    node = node.parentNode;
  }
  return true;
}

/**
 * Removes the entries of collected elements and the stale strong ones. Memory of a detached element
 * held weakly is freed by the garbage collector, this only drops what is left of its entry.
 */
function sweep(cache: ElementCache, doc: Document): void {
  for (const [id, ref] of Object.entries(cache.entries)) {
    const el = ref.deref();
    if (!el || (ref.strong && isStale(doc, el))) {
      removeEntry(cache, id);
    }
  }
  // Doubling keeps the cost per addition constant
  cache.sweepAt = Math.max(SWEEP_THRESHOLD, cache.size * 2);
}

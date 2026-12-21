/** Entry point of the child process of `XPathRunner`. */
import {Worker} from 'node:worker_threads';

import {DOMParser} from '@xmldom/xmldom';
import type {Document, Element} from '@xmldom/xmldom';
import fontoxpath from 'fontoxpath';

import type {XPathReply, XPathRequest} from './xpath-runner.js';

const IS_ELEMENT = 1;
/** Messages can quote what the expression built, which must not fill the memory of the server. */
const MAX_REASON_LENGTH = 2000;

/** What the parent allows for a request, which it enforces; the watchdog ends the process a little later. */
const TIMEOUT_MS = Number(process.argv[2]);
const GRACE_MS = 1000;
/** The time by which the request in progress must be answered, 0 if there is none. */
const deadline = new Float64Array(new SharedArrayBuffer(Float64Array.BYTES_PER_ELEMENT));

/** The last hierarchy, so that polling the same screen does not parse it again. */
let loaded: {doc: Document; views: Map<Element, number>} | undefined;

function load(xml: string): NonNullable<typeof loaded> {
  // The old document is released before the new one takes its memory
  loaded = undefined;
  const doc = new DOMParser({onError: () => {}}).parseFromString(xml, 'text/xml');
  const views = new Map<Element, number>();
  // Views are the elements below the root, in document order
  const visit = (parent: Element): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === IS_ELEMENT) {
        views.set(child as Element, views.size);
        visit(child as Element);
      }
    }
  };
  visit(doc.documentElement as Element);
  loaded = {doc, views};
  return loaded;
}

async function select({xml, expression, context}: XPathRequest): Promise<XPathReply> {
  // oxlint-disable-next-line import/no-named-as-default-member -- fontoxpath is CommonJS: Node ESM sees no named exports
  const {evaluateXPathToAsyncIterator} = fontoxpath;
  const {doc, views} = xml === null ? (loaded as NonNullable<typeof loaded>) : load(xml);
  const contextElement = context === undefined ? undefined : [...views.keys()][context];
  const indexes: number[] = [];
  let count = 0;
  // `fn:trace` must not write to the output of the server
  const options = {logger: {trace: () => {}}};
  for await (const item of evaluateXPathToAsyncIterator(
    expression,
    (contextElement ?? doc) as unknown,
    null,
    null,
    options,
  )) {
    if ((item as Node | null)?.nodeType !== IS_ELEMENT) {
      return {rejected: 'must select elements'};
    }
    if (++count > views.size + 1) {
      return {rejected: 'selects more nodes than the screen has views'};
    }
    // The root `ViewHierarchy` is not a view, and neither is the context node
    const index = views.get(item as unknown as Element);
    if (index !== undefined && index !== context) {
      indexes.push(index);
    }
  }
  return {indexes};
}

process.on('message', async (request: XPathRequest) => {
  let reply: XPathReply;
  deadline[0] = Date.now() + TIMEOUT_MS + GRACE_MS;
  try {
    reply = await select(request);
  } catch (err) {
    reply = {failed: String((err as Error).message).slice(0, MAX_REASON_LENGTH)};
  }
  deadline[0] = 0;
  process.send?.(reply);
});
process.on('disconnect', () => process.exit());
const watchdog = new Worker(new URL('./xpath-watchdog.js', import.meta.url), {
  workerData: {deadline, parent: process.ppid},
});
// The channel to the server keeps the process alive, not the watchdog
watchdog.unref();
process.send?.('ready');

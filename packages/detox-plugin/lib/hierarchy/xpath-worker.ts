import {parentPort} from 'node:worker_threads';

import {DOMParser} from '@xmldom/xmldom';
import type {Document, Element} from '@xmldom/xmldom';
import fontoxpath from 'fontoxpath';

import type {XPathReply, XPathRequest} from './xpath-runner.js';

const IS_ELEMENT = 1;

/** The last hierarchy, so that polling the same screen does not parse it again. */
let loaded: {xml: string; doc: Document; views: Map<Element, number>} | undefined;

function load(xml: string): NonNullable<typeof loaded> {
  if (loaded?.xml !== xml) {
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
    loaded = {xml, doc, views};
  }
  return loaded;
}

async function select({xml, expression, context}: XPathRequest): Promise<XPathReply> {
  // oxlint-disable-next-line import/no-named-as-default-member -- fontoxpath is CommonJS: Node ESM sees no named exports
  const {evaluateXPathToAsyncIterator} = fontoxpath;
  const {doc, views} = load(xml);
  const contextElement = context === undefined ? undefined : [...views.keys()][context];
  const indexes: number[] = [];
  let count = 0;
  for await (const item of evaluateXPathToAsyncIterator(expression, (contextElement ?? doc) as unknown)) {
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

parentPort?.on('message', async (request: XPathRequest) => {
  let reply: XPathReply;
  try {
    reply = await select(request);
  } catch (err) {
    reply = {failed: (err as Error).message};
  }
  parentPort?.postMessage({id: request.id, reply});
});

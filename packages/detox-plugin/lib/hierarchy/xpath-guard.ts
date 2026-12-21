import {DOMImplementation} from '@xmldom/xmldom';
import type {Element} from '@xmldom/xmldom';
import {errors} from 'appium/driver.js';
import fontoxpath from 'fontoxpath';

const XQX = 'http://www.w3.org/2005/XQueryX';
const AST_DOCUMENT = new DOMImplementation().createDocument(null, '', null);

/** Expressions that can build sequences of any size: ranges, loops, `!` and function items. */
const FORBIDDEN_EXPRESSIONS = new Map([
  ['rangeSequenceExpr', 'ranges (`1 to 9`)'],
  ['flworExpr', '`for` and `let` expressions'],
  ['simpleMapExpr', 'the `!` operator'],
  ['inlineFunctionExpr', 'inline functions'],
  ['namedFunctionRef', 'function references'],
  ['dynamicFunctionInvocationExpr', 'calls of function items'],
]);

/** Functions for matching views; each returns a value or a sequence no longer than its input. */
const ALLOWED_FUNCTIONS = new Set(
  `boolean not true false string number data name local-name root
  string-length normalize-space concat string-join contains starts-with ends-with
  substring substring-before substring-after upper-case lower-case translate
  matches replace tokenize contains-token normalize-unicode
  count sum avg min max exists empty position last abs round floor ceiling
  distinct-values index-of head tail reverse subsequence one-or-more exactly-one`.split(/\s+/),
);

/**
 * Rejects what builds huge sequences in the Appium server, where XPath runs; it is no limit (nested paths still multiply).
 * @throws {errors.InvalidSelectorError} If the expression uses what is not supported
 */
export function assertSupported(expression: string): void {
  let ast: Element;
  try {
    // oxlint-disable-next-line import/no-named-as-default-member -- fontoxpath is CommonJS: Node ESM sees no named exports
    const {evaluateXPath, parseScript} = fontoxpath;
    ast = parseScript(
      expression,
      {language: evaluateXPath.XPATH_3_1_LANGUAGE},
      AST_DOCUMENT as unknown as Document,
    ) as unknown as Element;
  } catch (err) {
    // Also what the parser cannot take (a deep nesting overflows its stack), which the evaluator might still run
    throw new errors.InvalidSelectorError(`Invalid XPath '${expression.slice(0, 200)}': ${(err as Error).message}`);
  }
  const reject = (what: string) =>
    new errors.InvalidSelectorError(`The XPath '${expression}' uses ${what}, which the DETOX context does not support`);
  const stack: Element[] = [ast];
  while (stack.length > 0) {
    const node = stack.pop() as Element;
    if (node.namespaceURI === XQX) {
      const forbidden = FORBIDDEN_EXPRESSIONS.get(node.localName ?? '');
      if (forbidden) {
        throw reject(forbidden);
      }
      const callee = calleeOf(node);
      if (callee && !isAllowed(callee.name, callee.prefix)) {
        throw reject(`the function '${callee.prefix ? `${callee.prefix}:` : ''}${callee.name}'`);
      }
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) {
        stack.push(child as Element);
      }
    }
  }
}

/** The function a call or an arrow step (`=>`) names. */
function calleeOf(node: Element): {name: string; prefix: string} | undefined {
  const name = node.localName === 'functionCallExpr' ? child(node, 'functionName') : undefined;
  if (name) {
    return {name: name.textContent ?? '', prefix: name.getAttributeNS(XQX, 'prefix') ?? ''};
  }
  const arrow = node.localName === 'arrowExpr' ? child(node, 'EQName') : undefined;
  return arrow && {name: arrow.textContent ?? '', prefix: arrow.getAttributeNS(XQX, 'prefix') ?? ''};
}

/** Functions of the default namespace and the `xs:` constructors (`xs:integer(@x)`). */
function isAllowed(name: string, prefix: string): boolean {
  return prefix === 'xs' || ((prefix === '' || prefix === 'fn') && ALLOWED_FUNCTIONS.has(name));
}

function child(node: Element, localName: string): Element | undefined {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1 && (c as Element).localName === localName) {
      return c as Element;
    }
  }
  return undefined;
}

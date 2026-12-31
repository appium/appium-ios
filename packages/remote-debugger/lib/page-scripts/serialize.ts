// Page scripts are sent to the web page as source text, so each one must be self-contained: no imports,
// module constants or outer helpers. Only the serializers below run in Node.

/** Wraps a page script as a function body, for the `execute_script` atom. */
export function toFunctionBody(script: (...args: any[]) => unknown): string {
  return `return (${script.toString()}).apply(null, arguments)`;
}

/** Wraps a page script as an expression which calls it with JSON-serializable arguments. */
export function toCallExpression<A extends unknown[]>(script: (...args: A) => unknown, ...args: A): string {
  return `(${script.toString()})(${args.map((arg) => JSON.stringify(arg)).join(',')})`;
}

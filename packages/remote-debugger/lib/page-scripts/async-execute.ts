/** A promise which carries its own resolvers. */
type PagePromise = Promise<unknown> & {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
};

/** Creates a promise, with its resolvers, as `window[name]`. */
export function createPagePromise(name: string): Promise<unknown> {
  // the resolvers, which reference the promise, are kept out of the page globals
  let res!: PagePromise['resolve'];
  let rej!: PagePromise['reject'];
  const promise = new Promise((resolve, reject) => {
    res = resolve;
    rej = reject;
  }) as PagePromise;
  promise.resolve = res;
  promise.reject = rej;
  (window as unknown as Record<string, PagePromise>)[name] = promise;
  return promise;
}

/** Creates the atom callback which resolves {@linkcode createPagePromise} and keeps the value for polling. */
export function createAsyncCallback(name: string): (value: unknown) => void {
  return (value) => {
    const w = window as unknown as Record<string, unknown>;
    (w[name] as PagePromise).resolve(value);
    w[`${name}Value`] = value;
  };
}

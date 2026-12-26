/**
 * A `Map` for the few entries an atom needs. Atoms must not use `Map` or `Set`: they run among the
 * globals of the page, which may declare its own.
 */
export class ArrayMap<K, V> {
  constructor(readonly pairs: Array<[K, V]> = []) {}

  get(key: K): V | undefined {
    return this.pairs.find(([k]) => k === key)?.[1];
  }

  has(key: K): boolean {
    return this.pairs.some(([k]) => k === key);
  }

  set(key: K, value: V): void {
    const pair = this.pairs.find(([k]) => k === key);
    if (pair) {
      pair[1] = value;
    } else {
      this.pairs.push([key, value]);
    }
  }
}

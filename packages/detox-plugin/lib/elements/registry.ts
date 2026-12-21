import {randomUUID} from 'node:crypto';

import {errors} from 'appium/driver.js';

import type {ElementRef} from './types.js';

/** Element ids handed out in the `DETOX` context; cleared when the session ends. */
export class ElementRegistry {
  private readonly refs = new Map<string, ElementRef>();
  private readonly ids = new Map<string, string>();

  /** Registers a reference and returns its element id (the same id for the same matcher and index). */
  add(ref: ElementRef): string {
    const key = JSON.stringify([ref.predicate, ref.index]);
    let id = this.ids.get(key);
    if (id === undefined) {
      id = `detox-${randomUUID()}`;
      this.ids.set(key, id);
      this.refs.set(id, ref);
    }
    return id;
  }

  /** The reference behind an id, if the id was issued by this registry. */
  get(id: string): ElementRef | undefined {
    return this.refs.get(id);
  }

  /** The reference behind an id, or `no such element` for an id this registry did not issue. */
  require(id: string): ElementRef {
    const ref = this.refs.get(id);
    if (!ref) {
      throw new errors.NoSuchElementError(`The element '${id}' was not found in the DETOX context`);
    }
    return ref;
  }

  /** Forgets every id. */
  clear(): void {
    this.refs.clear();
    this.ids.clear();
  }
}

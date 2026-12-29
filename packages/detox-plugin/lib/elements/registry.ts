import {randomUUID} from 'node:crypto';

import {errors} from 'appium/driver.js';
import {LRUCache} from 'lru-cache';

import type {ElementRef} from './types.js';

/** Upper bound of remembered elements; the least recently used ones are forgotten first. */
export const MAX_REGISTERED_ELEMENTS = 10_000;
/** Upper bound of all remembered matchers together, in characters of their JSON: a child's matcher holds its parent's. */
export const MAX_REGISTERED_CHARS = 8_000_000;
/** Upper bound of one matcher in characters of its JSON. */
export const MAX_MATCHER_CHARS = 1_000_000;

interface Entry {
  ref: ElementRef;
  /** Matcher and index as JSON: what makes two references the same element. */
  key: string;
}

export interface ElementRegistryLimits {
  /** How many elements to remember. */
  maxElements: number;
  /** How many characters of matchers to remember in all. */
  maxChars: number;
  /** The largest matcher that is remembered. */
  maxMatcherChars: number;
}

export interface ElementRegistryOptions extends Partial<ElementRegistryLimits> {
  /** Receives warnings about ids that cannot all be remembered. */
  warn?: (message: string) => void;
}

/** Element ids handed out in the `DETOX` context, in bounded memory; cleared when the session ends. */
export class ElementRegistry {
  private readonly entries: LRUCache<string, Entry>;
  // Reverse index; `entries`' dispose hook removes its keys, so it never outgrows `entries`
  private readonly ids = new Map<string, string>();
  private readonly maxMatcherChars: number;
  private readonly maxElements: number;
  private readonly maxChars: number;
  private readonly warn: (message: string) => void;

  constructor({
    maxElements = MAX_REGISTERED_ELEMENTS,
    maxChars = MAX_REGISTERED_CHARS,
    maxMatcherChars = MAX_MATCHER_CHARS,
    warn = () => {},
  }: ElementRegistryOptions = {}) {
    this.warn = warn;
    // One matcher cannot exceed the total; `lru-cache` throws if it may
    this.maxMatcherChars = Math.min(maxMatcherChars, maxChars);
    this.maxElements = maxElements;
    this.maxChars = maxChars;
    this.entries = new LRUCache<string, Entry>({
      max: maxElements,
      maxSize: maxChars,
      maxEntrySize: this.maxMatcherChars,
      sizeCalculation: ({key}) => key.length,
      // Keeps the reverse index in step with every removal: eviction, clear and overwrite
      dispose: ({key}) => this.ids.delete(key),
    });
  }

  /**
   * Registers a reference and returns its element id (the same id for the same matcher and index, while it is remembered).
   * @throws {errors.InvalidSelectorError} If the matcher is too large to remember
   */
  add(ref: ElementRef): string {
    const key = JSON.stringify([ref.predicate, ref.index]);
    const known = this.ids.get(key);
    if (known !== undefined && this.entries.has(known)) {
      this.entries.get(known); // marks it as recently used
      return known;
    }
    if (key.length > this.maxMatcherChars) {
      throw new errors.InvalidSelectorError(`The locator is too large for an element: ${key.length} characters`);
    }
    const id = `detox-${randomUUID()}`;
    this.ids.set(key, id);
    this.entries.set(id, {ref, key});
    return id;
  }

  /**
   * Registers the references of one response. If they exceed the limits, warns and returns only the first ones,
   * so that every returned id resolves.
   * @throws {errors.InvalidSelectorError} If a matcher is too large to remember
   */
  addAll(refs: ElementRef[]): string[] {
    const sizes = refs.map(({predicate, index}) => JSON.stringify([predicate, index]).length);
    let kept = 0;
    let chars = 0;
    while (kept < refs.length && kept < this.maxElements && chars + sizes[kept] <= this.maxChars) {
      chars += sizes[kept++];
    }
    if (kept < refs.length) {
      this.warn(
        `The locator matches ${refs.length} elements, more than the ${this.maxElements} elements ` +
          `(${this.maxChars} characters of matchers) that can be remembered at once. ` +
          `Only the first ${kept} are returned; narrow the locator down.`,
      );
    }
    return refs.slice(0, kept).map((ref) => this.add(ref));
  }

  /** The reference behind an id, if the id was issued by this registry and is remembered. */
  get(id: string): ElementRef | undefined {
    return this.entries.get(id)?.ref;
  }

  /** The reference behind an id, or `no such element` for an id this registry did not issue or has forgotten. */
  require(id: string): ElementRef {
    const ref = this.get(id);
    if (!ref) {
      throw new errors.NoSuchElementError(`The element '${id}' was not found in the DETOX context`);
    }
    return ref;
  }

  /** Forgets every id. */
  clear(): void {
    this.entries.clear();
    this.ids.clear();
  }
}

import type {DetoxPredicate} from '../elements/index.js';
import type {Hierarchy, ViewKey, ViewNode} from '../hierarchy/index.js';
import {cellOf, keyOf, sameKey, shapeOf} from './view-key.js';

/** Detox's attributes of every view a matcher finds, in Detox's order (none when it finds nothing). */
export type Matches = (predicate: DetoxPredicate) => Promise<Record<string, any>[]>;

/** One of the views Detox found for a matcher. */
export interface Candidate {
  attrs: Record<string, any>;
  /** Position among all matches of the matcher. */
  index: number;
  key?: ViewKey;
}

/** Detox's answers per matcher, asked for once. */
export class Lookups {
  private readonly answers = new Map<string, Promise<Candidate[]>>();
  private readonly indexes = new Map<string, Promise<Index<Candidate>>>();

  constructor(private readonly matches: Matches) {}

  of(predicate: DetoxPredicate): Promise<Candidate[]> {
    return memo(this.answers, JSON.stringify(predicate), async () =>
      (await this.matches(predicate)).map((attrs, index) => ({attrs, index, key: keyOf(attrs)})),
    );
  }

  /** The candidates that are the same view as the key. */
  async like(predicate: DetoxPredicate, key: ViewKey, anyClass: boolean): Promise<Candidate[]> {
    const index = await memo(this.indexes, JSON.stringify(predicate), async () => {
      const candidates = new Index<Candidate>();
      for (const candidate of await this.of(predicate)) {
        if (candidate.key) {
          candidates.add(candidate.key, candidate);
        }
      }
      return candidates;
    });
    return index
      .near(key)
      .filter((candidate) => sameKey(candidate.key as ViewKey, key, anyClass))
      .sort((a, b) => a.index - b.index);
  }
}

/** Views of the XML, looked up by what they share. */
export class Twins {
  private readonly views = new Index<ViewNode>();

  constructor(hierarchy: Hierarchy) {
    for (const view of hierarchy.views) {
      this.views.add(view, view);
    }
  }

  /** The views that look the same as the key (the view itself included), only within `within` if it is given. */
  of(key: ViewKey, anyClass: boolean, within?: ViewNode): ViewNode[] {
    return this.views
      .near(key)
      .filter((view) => sameKey(view, key, anyClass) && isInside(view, within))
      .sort((a, b) => a.index - b.index);
  }
}

/** The cached answer for `name`, made (once) by `make`. */
export function memo<T>(cache: Map<string, Promise<T>>, name: string, make: () => Promise<T>): Promise<T> {
  const cached = cache.get(name) ?? make();
  cache.set(name, cached);
  return cached;
}

/** Items by id, label and size, and by the cell of the position, so a look-up does not scan the views that are elsewhere. */
class Index<T> {
  private readonly buckets = new Map<string, T[]>();

  add(key: ViewKey, item: T): void {
    append(this.buckets, bucketOf(key, ...cellOf(key)), item);
  }

  /** The items in the cells around the key's (more than the ones that are the same view). */
  near(key: ViewKey): T[] {
    const [cx, cy] = cellOf(key);
    const items: T[] = [];
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (const item of this.buckets.get(bucketOf(key, x, y)) ?? []) {
          items.push(item);
        }
      }
    }
    return items;
  }
}

const bucketOf = (key: ViewKey, cx: number, cy: number) => `${shapeOf(key)}\n${cx},${cy}`;

function isInside(view: ViewNode, ancestor?: ViewNode): boolean {
  if (!ancestor) {
    return true;
  }
  for (let parent = view.parent; parent; parent = parent.parent) {
    if (parent === ancestor) {
      return true;
    }
  }
  return false;
}

function append<T>(lists: Map<string, T[]>, name: string, item: T): void {
  const list = lists.get(name);
  if (list) {
    list.push(item);
  } else {
    lists.set(name, [item]);
  }
}

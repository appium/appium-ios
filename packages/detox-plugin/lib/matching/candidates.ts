import type {DetoxPredicate} from '../elements.js';
import type {Hierarchy, ViewKey, ViewNode} from '../hierarchy/index.js';
import {keyOf, sameKey, shapeOf} from './view-key.js';

/** Detox's attributes of every view a matcher finds, in Detox's order (none when it finds nothing). */
export type Matches = (predicate: DetoxPredicate) => Promise<Record<string, any>[]>;

export interface Candidate {
  attrs: Record<string, any>;
  /** Position among all matches of the matcher. */
  index: number;
  key?: ViewKey;
}

/** Detox's answers per matcher, asked for once. */
export class Lookups {
  private readonly answers = new Map<string, Promise<Candidate[]>>();
  /** Candidates by what they share besides class and position. */
  private readonly shapes = new Map<string, Promise<Map<string, Candidate[]>>>();

  constructor(private readonly matches: Matches) {}

  of(predicate: DetoxPredicate): Promise<Candidate[]> {
    return memo(this.answers, JSON.stringify(predicate), async () =>
      (await this.matches(predicate)).map((attrs, index) => ({attrs, index, key: keyOf(attrs)})),
    );
  }

  /** The candidates that are the same view as the key. */
  async like(predicate: DetoxPredicate, key: ViewKey): Promise<Candidate[]> {
    const shapes = await memo(this.shapes, JSON.stringify(predicate), async () => {
      const byShape = new Map<string, Candidate[]>();
      for (const candidate of await this.of(predicate)) {
        if (candidate.key) {
          append(byShape, shapeOf(candidate.key), candidate);
        }
      }
      return byShape;
    });
    return (shapes.get(shapeOf(key)) ?? []).filter((candidate) => sameKey(candidate.key as ViewKey, key));
  }
}

/** Views of the XML by what they share besides class and position. */
export class Twins {
  private readonly shapes = new Map<string, ViewNode[]>();

  constructor(hierarchy: Hierarchy) {
    for (const view of hierarchy.views) {
      append(this.shapes, shapeOf(view), view);
    }
  }

  /** The views that look the same as the key (the view itself included), only within `within` if it is given. */
  of(key: ViewKey, within?: ViewNode): ViewNode[] {
    return (this.shapes.get(shapeOf(key)) ?? []).filter((view) => sameKey(view, key) && isInside(view, within));
  }
}

export function isInside(view: ViewNode, ancestor?: ViewNode): boolean {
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

export function memo<T>(cache: Map<string, Promise<T>>, name: string, make: () => Promise<T>): Promise<T> {
  const cached = cache.get(name) ?? make();
  cache.set(name, cached);
  return cached;
}

function append<T>(lists: Map<string, T[]>, name: string, item: T): void {
  const list = lists.get(name);
  if (list) {
    list.push(item);
  } else {
    lists.set(name, [item]);
  }
}

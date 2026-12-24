import {type Frame, type ViewNode, ancestorsOf, isScrollView} from '../hierarchy/index.js';

/** Rounding of the sums of the offsets in the XML. */
const ORIGIN_TOLERANCE = 3;

/**
 * Pairs look-alike views of the XML with those of Detox when exactly one shift (the scroll offsets) puts each onto one frame.
 * Every scroll view has an offset of its own, which the XML does not tell, so no position (not even the one as it is)
 * tells look-alikes apart when they are in different scroll views.
 * Scroll views are known by their class name (see `isScrollView`), so one with another name is not noticed
 * and such views may still be paired the wrong way round.
 * @returns The position in `screenFrames` of every view, or `undefined` when there is not exactly one such shift
 */
export function pairViews<T extends Pick<ViewNode, 'origin' | 'parent'>>(
  views: T[],
  screenFrames: Frame[],
): Map<T, number> | undefined {
  if (views.length !== screenFrames.length || views.length === 0) {
    return undefined;
  }
  if (views.length === 1) {
    return new Map([[views[0], 0]]);
  }
  // Frames by grid cell, so that a position is looked up in constant time
  const cell = ORIGIN_TOLERANCE * 2;
  const cellOf = (value: number) => Math.floor(value / cell);
  const grid = new Map<string, number[]>();
  screenFrames.forEach((frame, i) => {
    const key = `${cellOf(frame.x)},${cellOf(frame.y)}`;
    const bucket = grid.get(key);
    if (bucket) {
      bucket.push(i);
    } else {
      grid.set(key, [i]);
    }
  });
  const near = (x: number, y: number): number[] => {
    const hits: number[] = [];
    for (let cx = cellOf(x) - 1; cx <= cellOf(x) + 1; cx++) {
      for (let cy = cellOf(y) - 1; cy <= cellOf(y) + 1; cy++) {
        for (const i of grid.get(`${cx},${cy}`) ?? []) {
          if (
            Math.abs(screenFrames[i].x - x) <= ORIGIN_TOLERANCE &&
            Math.abs(screenFrames[i].y - y) <= ORIGIN_TOLERANCE
          ) {
            hits.push(i);
          }
        }
      }
    }
    return hits;
  };
  // The shift maps the leftmost and topmost view onto the leftmost and topmost frame: other anchors cannot fit
  const least = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
  const [first] = views;
  const fromX = least(views.map((view) => view.origin.x)) - first.origin.x - least(screenFrames.map((f) => f.x));
  const fromY = least(views.map((view) => view.origin.y)) - first.origin.y - least(screenFrames.map((f) => f.y));
  let found: Map<T, number> | undefined;
  for (const anchor of screenFrames) {
    if (Math.abs(anchor.x + fromX) > ORIGIN_TOLERANCE * 2 || Math.abs(anchor.y + fromY) > ORIGIN_TOLERANCE * 2) {
      continue;
    }
    const [dx, dy] = [anchor.x - first.origin.x, anchor.y - first.origin.y];
    const options = views.map((view) => near(view.origin.x + dx, view.origin.y + dy));
    if (options.some((hits) => hits.length === 0)) {
      continue; // This shift leaves a view without a position
    }
    // With more than one position for a view, or a position for two, which view is which is a guess
    if (options.some((hits) => hits.length > 1) || new Set(options.map(([i]) => i)).size < views.length) {
      return undefined;
    }
    if (found) {
      return undefined;
    }
    found = new Map(views.map((view, i) => [view, options[i][0]]));
  }
  return found && !inSeparateScrollViews(views) ? found : undefined;
}

/** Whether a view has a scroll view of its own, that the others are not in. */
function inSeparateScrollViews(views: Pick<ViewNode, 'parent'>[]): boolean {
  const ancestors = views.map((view) => [...ancestorsOf(view)]);
  const shared = new Set(ancestors[0].filter((view) => ancestors.every((list) => list.includes(view))));
  return ancestors.some((list) => list.some((view) => !shared.has(view) && isScrollView(view.className)));
}

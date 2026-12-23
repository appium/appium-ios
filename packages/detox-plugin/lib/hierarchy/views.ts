import type {ViewNode} from './types.js';

/** Class names of the views that scroll their content (`UIScrollView`, `UITableView`, `MyApp.FeedCollectionView`, ...). */
const SCROLLING = /(Scroll|Table|Collection)View(?![A-Za-z])/;

/** The containers of a view, the nearest first. */
export function* ancestorsOf(view: Pick<ViewNode, 'parent'>): Generator<ViewNode> {
  for (let parent = view.parent; parent; parent = parent.parent) {
    yield parent;
  }
}

/**
 * Whether a class is known to scroll its content, judged by its name only, so the answer is not complete:
 * a scroller named otherwise (`UITextView`, `PagerView`, `MyApp.FeedList`, a mangled `_TtC5MyApp...`) is missed,
 * and a `TableView` that does not scroll is taken for one.
 */
export function isScrollView(className: string): boolean {
  return SCROLLING.test(className);
}

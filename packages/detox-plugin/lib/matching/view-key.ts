import {clean, type ViewKey} from '../hierarchy/index.js';

/** Rounding of the XML (it has whole numbers). */
const FRAME_TOLERANCE = 1;

/** Detox names the class of a nested, private or generic Swift class by its mangled name. */
const MANGLED_SWIFT = /^_Tt/;

/** Detox's attributes of a view as a key, or `undefined` when they lack what the key needs. */
export function keyOf(attrs: Record<string, any>): ViewKey | undefined {
  const frame = attrs.elementFrame;
  if (
    typeof attrs.className !== 'string' ||
    !frame ||
    ![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite)
  ) {
    return undefined;
  }
  return {
    className: attrs.className,
    id: attrs.identifier ?? '',
    label: attrs.label ?? '',
    // The XML has the sizes as whole numbers, cut as Swift's `Int(_:)` does
    frame: {x: frame.x, y: frame.y, width: Math.trunc(frame.width), height: Math.trunc(frame.height)},
  };
}

/** What views must share to be the same one, apart from class and position: a bucket for looking them up. */
export function shapeOf(key: ViewKey): string {
  return `${clean(key.id)}\n${clean(key.label)}\n${key.frame.width}x${key.frame.height}`;
}

/** Whether the keys are of the same view: size exactly, position to a point, id and label as the XML holds them. */
export function sameKey(a: ViewKey, b: ViewKey): boolean {
  return (
    sameClass(a.className, b.className) &&
    shapeOf(a) === shapeOf(b) &&
    Math.abs(a.frame.x - b.frame.x) <= FRAME_TOLERANCE &&
    Math.abs(a.frame.y - b.frame.y) <= FRAME_TOLERANCE
  );
}

/** The XML has no module (`Button`), Detox has it (`MyApp.Button`) or a mangled name (`_Tt…`) that cannot be compared. */
function sameClass(a: string, b: string): boolean {
  const bare = (name: string) => {
    const generic = name.indexOf('<');
    const head = generic < 0 ? name : name.slice(0, generic);
    return head.slice(head.lastIndexOf('.') + 1) + (generic < 0 ? '' : name.slice(generic));
  };
  return a === b || MANGLED_SWIFT.test(a) || MANGLED_SWIFT.test(b) || bare(a) === bare(b);
}

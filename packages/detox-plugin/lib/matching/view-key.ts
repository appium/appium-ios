import {clean, type ViewKey} from '../hierarchy/index.js';

/** Rounding of the XML (it has whole numbers). */
const FRAME_TOLERANCE = 1;

/** Detox names the class of a nested, private or generic Swift class by its mangled name, such as `_TtC5MyApp7Overlay`. */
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
    // The XML has the frame as whole numbers, cut as Swift's `Int(_:)` does
    frame: {
      x: Math.trunc(frame.x),
      y: Math.trunc(frame.y),
      width: Math.trunc(frame.width),
      height: Math.trunc(frame.height),
    },
  };
}

/** What views must share to be the same one, apart from class and position: a bucket for looking them up. */
export function shapeOf(key: ViewKey): string {
  return `${clean(key.id)}\n${clean(key.label)}\n${key.frame.width}x${key.frame.height}`;
}

/** The cell of the position, two points wide: keys that are a point apart are in the same or in next cells. */
export function cellOf(key: ViewKey): [number, number] {
  return [Math.floor(key.frame.x / 2), Math.floor(key.frame.y / 2)];
}

/**
 * Whether the keys are of the same view: size exactly, position to a point, id and label as the XML holds them.
 * @param anyClass - The class does not tell (the id is unique, so it names the view)
 */
export function sameKey(a: ViewKey, b: ViewKey, anyClass = false): boolean {
  return (
    (anyClass || sameClass(a.className, b.className)) &&
    shapeOf(a) === shapeOf(b) &&
    Math.abs(a.frame.x - b.frame.x) <= FRAME_TOLERANCE &&
    Math.abs(a.frame.y - b.frame.y) <= FRAME_TOLERANCE
  );
}

/** The XML has no module (`Button`), Detox has it (`MyApp.Button`) or a mangled name that holds the name with its length. */
function sameClass(a: string, b: string): boolean {
  const bare = (name: string) => {
    const generic = name.indexOf('<');
    const head = generic < 0 ? name : name.slice(0, generic);
    return head.slice(head.lastIndexOf('.') + 1);
  };
  const suffix = (name: string) => name.slice(name.indexOf('<') < 0 ? name.length : name.indexOf('<'));
  // Mangled names prefix an identifier with its length in UTF-8 bytes
  const mentions = (mangled: string, name: string) => mangled.includes(`${Buffer.byteLength(bare(name))}${bare(name)}`);
  if (a === b) {
    return true;
  }
  if (MANGLED_SWIFT.test(a)) {
    return mentions(a, b);
  }
  return MANGLED_SWIFT.test(b) ? mentions(b, a) : bare(a) === bare(b) && suffix(a) === suffix(b);
}

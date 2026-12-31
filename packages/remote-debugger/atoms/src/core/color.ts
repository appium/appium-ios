// Extracted from the W3C CSS spec: http://www.w3.org/TR/CSS/#properties
const COLOR_PROPERTIES = [
  'backgroundColor',
  'borderTopColor',
  'borderRightColor',
  'borderBottomColor',
  'borderLeftColor',
  'color',
  'outlineColor',
];

const RGBA_COLOR_RE = /^(?:rgba)?\((\d{1,3}),\s?(\d{1,3}),\s?(\d{1,3}),\s?(0|1|0\.\d*)\)$/i;
const RGB_COLOR_RE = /^(?:rgb)?\((0|[1-9]\d{0,2}),\s?(0|[1-9]\d{0,2}),\s?(0|[1-9]\d{0,2})\)$/i;

/**
 * Returns a property, with a color in the `rgb()` or `rgba()` form of a computed style
 * standardized to `rgba()`.
 * @param propertyName Name of the CSS property in camelCase.
 * @param propertyValue The value of the CSS property.
 * @return The value, in a standardized format if it is a color property.
 */
export function standardizeColor(propertyName: string, propertyValue: string): string {
  if (!COLOR_PROPERTIES.includes(propertyName)) {
    return propertyValue;
  }
  const rgba = maybeParseRgbaColor(propertyValue) || maybeParseRgbColor(propertyValue);
  return rgba ? `rgba(${rgba.join(', ')})` : propertyValue;
}

/**
 * Attempts to parse a string as an rgba color: `(r, g, b, a)` or
 * `rgba(r, g, b, a)`, where r, g, b are ints in [0, 255] and a is a float in
 * [0, 1].
 */
function maybeParseRgbaColor(str: string): [number, number, number, number] | null {
  const m = str.match(RGBA_COLOR_RE);
  if (m) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = Number(m[4]);
    if (r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255 && a >= 0 && a <= 1) {
      return [r, g, b, a];
    }
  }
  return null;
}

/**
 * Attempts to parse a string as an rgb color: `(r, g, b)` or `rgb(r, g, b)`,
 * where each component is an int in [0, 255].
 */
function maybeParseRgbColor(str: string): [number, number, number, number] | null {
  const m = str.match(RGB_COLOR_RE);
  if (m) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    if (r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255) {
      return [r, g, b, 1];
    }
  }
  return null;
}

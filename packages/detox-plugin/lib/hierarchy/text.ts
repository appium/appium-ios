/** Characters that XML 1.0 forbids, even as references (form feed, say), become U+FFFD. */
export function clean(text: string): string {
  return text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD');
}

/** A valid XML name for the name of a Swift type: every other character becomes `_`. */
export function toName(name: string): string {
  const valid = name.replace(/[^\p{L}\p{N}_.-]/gu, '_');
  return /^[\p{L}_]/u.test(valid) ? valid : `_${valid}`;
}

/** The text as XML content, or as a double-quoted attribute value if `attribute`. */
export function escapeText(text: string, attribute: boolean): string {
  const escaped = clean(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return attribute
    ? escaped.replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;')
    : escaped;
}

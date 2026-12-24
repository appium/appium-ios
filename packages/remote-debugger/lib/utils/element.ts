/**
 * The prefix of every web element id made by the atoms.
 * Keep in sync with `ELEMENT_KEY_PREFIX` in `atoms/src/core/inject.ts` (guarded by a unit test).
 */
export const WEB_ELEMENT_ID_PREFIX = ':wdc:';

const WEB_ELEMENT_ID_REGEX = new RegExp(`^${WEB_ELEMENT_ID_PREFIX}\\d+$`);

/**
 * Checks whether a value has the format of a web element id made by the atoms.
 * It does not tell whether the element is still in the page. Only the canonical form the atoms
 * return is recognized, not a URL-encoded one (e.g. `%3Awdc%3A1`).
 *
 * @param id - The value to check
 * @returns True if the value is a web element id
 */
export function isWebElementId(id: unknown): id is string {
  return typeof id === 'string' && WEB_ELEMENT_ID_REGEX.test(id);
}

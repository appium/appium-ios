/** What the user gesture policy needs to know about a W3C Actions payload. */

/** Whether a pointer gets pressed or released. */
export function hasPointerPress(sources: unknown): boolean {
  // a click fires on the release, which may come in a call of its own
  return getActions(sources).some((action) => action?.type === 'pointerDown' || action?.type === 'pointerUp');
}

/** The pressed key values, with ENTER and RETURN as newlines. */
export function getTypedKeys(sources: unknown): unknown[] {
  return getActions(sources)
    .filter((action) => action?.type === 'keyDown')
    .map(({value}) => (value === '\uE006' || value === '\uE007' ? '\n' : value));
}

/** The actions of all input sources; the atom validates the payload. */
function getActions(sources: unknown): any[] {
  return Array.isArray(sources) ? sources.flatMap((source) => source?.actions ?? []) : [];
}

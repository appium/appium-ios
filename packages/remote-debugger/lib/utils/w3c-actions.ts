/** What the host side needs to know about a W3C Actions payload. */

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

/** How long the ticks take at least, and how many there are. */
export function getTickTotals(sources: unknown): {durationMs: number; ticks: number} {
  // only arrays, as the atom has not validated the payload yet: a huge `length` would block Node
  const perSource: any[][] = Array.isArray(sources)
    ? sources.map((source) => (Array.isArray(source?.actions) ? source.actions : []))
    : [];
  const ticks = perSource.reduce((max, actions) => Math.max(max, actions.length), 0);
  let durationMs = 0;
  for (let tick = 0; tick < ticks; tick++) {
    durationMs += Math.max(0, ...perSource.map((actions) => Number(actions[tick]?.duration) || 0));
  }
  return {durationMs, ticks};
}

/** The actions of all input sources; the atom validates the payload. */
function getActions(sources: unknown): any[] {
  return Array.isArray(sources) ? sources.flatMap((source) => source?.actions ?? []) : [];
}

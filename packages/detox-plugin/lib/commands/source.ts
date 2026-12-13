import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    getPageSource(next: Next): Promise<string>;
  }
}

/** In `DETOX`, returns Detox's view hierarchy XML. */
export async function getPageSource(this: DetoxXcuitestPlugin, next: Next): Promise<string> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const res = await (await this._activeDetox()).send('generateViewHierarchyXml', {shouldInjectTestIds: false});
  return String(res.params?.viewHierarchy ?? '');
}

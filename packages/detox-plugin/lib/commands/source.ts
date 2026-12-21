import {Hierarchy} from '../hierarchy/index.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    getPageSource(next: Next): Promise<string>;
  }
}

/** In `DETOX`, returns Detox's view hierarchy as well-formed XML (the document XPath runs on), or as the app wrote it when that cannot be read. */
export async function getPageSource(this: DetoxXcuitestPlugin, next: Next): Promise<string> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const xml = await this._viewHierarchyXml();
  try {
    return Hierarchy.parse(xml).toXml();
  } catch (err) {
    this.log.warn(`Returning Detox's view hierarchy as it is: ${(err as Error).message}`);
    return xml;
  }
}

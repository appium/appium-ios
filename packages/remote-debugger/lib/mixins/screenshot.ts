import type {Rect} from '@appium/types';

import type {RemoteDebugger} from '../remote-debugger.js';
import {getAppIdKey, getPageIdKey} from './property-accessors.js';

/**
 * Options for capturing a screenshot.
 */
export interface ScreenshotCaptureOptions {
  /** The rectangle to capture. If null, captures the whole viewport. */
  rect?: Rect | null;
  /** The coordinate system to use for the rectangle. */
  coordinateSystem?: 'Viewport' | 'Page';
  /**
   * Treat `rect` as viewport-relative but capture it in the 'Page' coordinate system,
   * so parts outside the viewport are rendered too (instead of transparent pixels).
   * Takes precedence over `coordinateSystem`; requires `rect`.
   */
  captureBeyondViewport?: boolean;
  /**
   * Capture the whole top document. The page is scrolled to its origin for the capture and then
   * scrolled back. Takes precedence over all other options.
   */
  fullPage?: boolean;
}

// The minimum scroll position is the document origin: negative in RTL and vertical writing modes
const MEASURE_DOCUMENT_SCRIPT = `
  const scrollX = window.pageXOffset;
  const scrollY = window.pageYOffset;
  window.scrollTo({left: -1e9, top: -1e9, behavior: 'instant'});
  // scroll snapping may stop past the origin, which is never positive
  const x = Math.min(window.pageXOffset, 0);
  const y = Math.min(window.pageYOffset, 0);
  const root = document.scrollingElement || document.documentElement;
  return {x, y, width: root.scrollWidth, height: root.scrollHeight, scrollX, scrollY};
`;

// iOS syncs scrolling with the UI process asynchronously, so a stale position may override a new
// one. Hence scroll until the position holds for a while.
const SCROLL_SCRIPT = `
  const [left, top] = arguments;
  return new Promise((resolve) => {
    let attempts = 20;
    let stable = 0;
    const scroll = () => {
      if (window.pageXOffset === left && window.pageYOffset === top) {
        stable++;
      } else {
        stable = 0;
        window.scrollTo({left, top, behavior: 'instant'});
      }
      if (stable < 4 && --attempts) {
        setTimeout(scroll, 50);
      } else {
        resolve(null);
      }
    };
    scroll();
  });
`;
const SCROLL_TIMEOUT_MS = 5000;

/**
 * Captures a screenshot of a rectangular area of the page or the entire viewport.
 * If no rectangle is provided, captures the full viewport by default.
 *
 * @param opts - Screenshot capture options. If not provided, captures the entire viewport.
 *               - rect: The rectangle to capture. If null, captures the whole viewport.
 *               - coordinateSystem: The coordinate system to use ('Viewport' or 'Page').
 *                                  Defaults to 'Viewport'.
 *               - captureBeyondViewport: Interpret `rect` as viewport-relative, but also capture
 *                                  its parts that are outside the viewport.
 *               - fullPage: Capture the whole top document. Inner scroll containers stay clipped,
 *                                  and content loaded on scroll is not triggered.
 * @returns A promise that resolves to a base64-encoded string of the screenshot
 *          (without the data URL prefix).
 */
export async function captureScreenshot(this: RemoteDebugger, opts: ScreenshotCaptureOptions = {}): Promise<string> {
  const {rect = null, captureBeyondViewport = false, fullPage = false} = opts;
  let {coordinateSystem = 'Viewport'} = opts;
  this.log.debug('Capturing screenshot');
  if (fullPage) {
    return await captureFullPage.call(this);
  }

  let arect =
    rect ??
    (await this.executeAtom<Rect>('execute_script', [
      'return {x: 0, y: 0, width: window.innerWidth, height: window.innerHeight}',
      [],
    ]));
  if (rect && captureBeyondViewport) {
    // 'Page' expects document coordinates, so shift the viewport-relative rect by the scroll offset
    const {x: scrollX, y: scrollY} = await this.executeAtom<{x: number; y: number}>('execute_script', [
      'return {x: window.pageXOffset, y: window.pageYOffset}',
      [],
    ]);
    arect = {...rect, x: rect.x + scrollX, y: rect.y + scrollY};
    coordinateSystem = 'Page';
  }
  return await snapshotRect.call(this, arect, coordinateSystem);
}

async function captureFullPage(this: RemoteDebugger): Promise<string> {
  const {scrollX, scrollY, ...rect} = await this.executeAtom<Rect & {scrollX: number; scrollY: number}>(
    'execute_script',
    [MEASURE_DOCUMENT_SCRIPT, []],
  );
  const scroll = (left: number, top: number) =>
    this.executeAtom('execute_script', [SCROLL_SCRIPT, [left, top]], [], {timeoutMs: SCROLL_TIMEOUT_MS});
  // measuring scrolls to the origin, which only moves pages that are scrolled or overflow backwards
  const hasMoved = Boolean(scrollX || scrollY || rect.x || rect.y);
  try {
    // fixed elements are rendered at the current scroll position, so go to the initial one
    if (hasMoved) {
      await scroll(0, 0);
    }
    return await snapshotRect.call(this, rect, 'Page');
  } finally {
    if (hasMoved) {
      try {
        await scroll(scrollX, scrollY);
      } catch (e: any) {
        this.log.warn(`Could not restore the scroll position: ${e.message}`);
      }
    }
  }
}

async function snapshotRect(this: RemoteDebugger, rect: Rect, coordinateSystem: 'Viewport' | 'Page'): Promise<string> {
  const response = await this.requireRpcClient().send('Page.snapshotRect', {
    ...rect,
    appIdKey: getAppIdKey(this),
    pageIdKey: getPageIdKey(this),
    coordinateSystem,
  });

  if (response.error) {
    throw new Error(response.error);
  }

  return response.dataURL.replace(/^data:image\/png;base64,/, '');
}

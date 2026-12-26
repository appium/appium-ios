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

type DocumentMeasure = Rect & {scrollX: number; scrollY: number; documentId: number};

// The origin is negative along the axes which overflow backwards, in RTL and vertical writing modes.
// Scrolling there to read it is not reliable, as iOS 26 may report the position unclamped.
const MEASURE_DOCUMENT_SCRIPT = `
  const root = document.scrollingElement || document.documentElement;
  // non-default values and the dir attribute of <html> apply to the document, otherwise those of <body>
  const html = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body || document.documentElement);
  const isExplicitDir = /^(ltr|rtl|auto)$/i.test(document.documentElement.getAttribute('dir'));
  const isRtl = html.direction === 'rtl' || (!isExplicitDir && body.direction === 'rtl');
  const writingMode = html.writingMode === 'horizontal-tb' ? body.writingMode : html.writingMode;
  const isVertical = writingMode !== 'horizontal-tb';
  const isReversedX = isVertical ? writingMode.endsWith('-rl') : isRtl;
  const isReversedY = isVertical && isRtl !== (writingMode === 'sideways-lr');
  return {
    x: isReversedX ? Math.min(root.clientWidth - root.scrollWidth, 0) : 0,
    y: isReversedY ? Math.min(root.clientHeight - root.scrollHeight, 0) : 0,
    width: root.scrollWidth,
    height: root.scrollHeight,
    scrollX: window.pageXOffset,
    scrollY: window.pageYOffset,
    documentId: performance.timeOrigin,
  };
`;

// iOS syncs scrolling with the UI process asynchronously, so a stale position may override a new
// one. Hence scroll until the position holds for a while. Resolves to false if it never does.
const SCROLL_SCRIPT = `
  const [left, top, documentId] = arguments;
  return new Promise((resolve) => {
    // the page may have navigated away, then there is nothing to scroll
    if (performance.timeOrigin !== documentId) {
      resolve(null);
      return;
    }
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
        resolve(stable >= 4);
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
  const measure = () => this.executeAtom<DocumentMeasure>('execute_script', [MEASURE_DOCUMENT_SCRIPT, []]);
  const initial = await measure();
  const {scrollX, scrollY, documentId} = initial;
  const scroll = async (left: number, top: number) => {
    const isStable = await this.executeAtom<boolean | null>(
      'execute_script',
      [SCROLL_SCRIPT, [left, top, documentId]],
      [],
      {timeoutMs: SCROLL_TIMEOUT_MS},
    );
    // not an error: e.g. scroll snapping makes some positions unreachable
    if (isStable === false) {
      this.log.warn(`The page did not stay at the scroll position ${left},${top}`);
    }
  };
  const isScrolled = Boolean(scrollX || scrollY);
  try {
    // fixed elements are rendered at the current scroll position, so go to the initial one
    if (isScrolled) {
      await scroll(0, 0);
    }
    // the layout may depend on the scroll position, so measure again after scrolling
    const {x, y, width, height} = isScrolled ? await measure() : initial;
    return await snapshotRect.call(this, {x, y, width, height}, 'Page');
  } finally {
    if (isScrolled) {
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

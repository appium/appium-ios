/** Reads the scrollable area, the scroll position and the identity of the document. */
export function measureDocument() {
  const root = document.scrollingElement || document.documentElement;
  // non-default values and the dir attribute of <html> apply to the document, otherwise those of <body>
  const html = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body || document.documentElement);
  const isExplicitDir = /^(ltr|rtl|auto)$/i.test(document.documentElement.getAttribute('dir') ?? '');
  const isRtl = html.direction === 'rtl' || (!isExplicitDir && body.direction === 'rtl');
  const writingMode = html.writingMode === 'horizontal-tb' ? body.writingMode : html.writingMode;
  const isVertical = writingMode !== 'horizontal-tb';
  const isReversedX = isVertical ? writingMode.endsWith('-rl') : isRtl;
  const isReversedY = isVertical && isRtl !== (writingMode === 'sideways-lr');
  // The origin is negative along the axes which overflow backwards, in RTL and vertical writing modes.
  // Scrolling there to read it is not reliable, as iOS 26 may report the position unclamped.
  return {
    x: isReversedX ? Math.min(root.clientWidth - root.scrollWidth, 0) : 0,
    y: isReversedY ? Math.min(root.clientHeight - root.scrollHeight, 0) : 0,
    width: root.scrollWidth,
    height: root.scrollHeight,
    scrollX: window.pageXOffset,
    scrollY: window.pageYOffset,
    documentId: performance.timeOrigin,
  };
}

/**
 * Scrolls until the position holds for a while: iOS syncs scrolling with the UI process
 * asynchronously, so a stale position may override a new one.
 *
 * @returns False if the position never holds, or null if the page is not `documentId` anymore
 */
export function scrollUntilStable(left: number, top: number, documentId: number): Promise<boolean | null> {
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
}

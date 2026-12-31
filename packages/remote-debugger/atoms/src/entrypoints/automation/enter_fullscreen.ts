/**
 * Requests fullscreen on the document element, invoking `callback` once the request settles
 * (accepted or rejected) rather than returning synchronously - fullscreen requests are async.
 */
export default function automationEnterFullscreen(callback: (result: boolean) => void): void {
  if (!document.fullscreenEnabled) {
    callback(false);
    return;
  }
  if (document.fullscreenElement) {
    callback(true);
    return;
  }

  const settle = (): void => callback(!!document.fullscreenElement);
  document.documentElement.requestFullscreen().then(settle, settle);
}

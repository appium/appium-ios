/** The app did not log in (or become ready) in time. */
export class DetoxConnectTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The app did not connect to Detox within ${timeoutMs}ms`);
    this.name = 'DetoxConnectTimeoutError';
  }
}

/** The app dropped the ws connection while a request was pending. */
export class DetoxAppDisconnectedError extends Error {
  constructor(message = 'The app disconnected from Detox') {
    super(message);
    this.name = 'DetoxAppDisconnectedError';
  }
}

/** The app answered `testFailed` or `error` to a request. */
export class DetoxTestFailedError extends Error {
  readonly details: string;
  readonly viewHierarchy?: string;

  constructor(details: string, viewHierarchy?: string) {
    super(details);
    this.name = 'DetoxTestFailedError';
    this.details = details;
    this.viewHierarchy = viewHierarchy;
  }
}

/** A request got no answer within its timeout. */
export class DetoxRequestTimeoutError extends Error {
  constructor(type: string, timeoutMs: number) {
    super(`No response to '${type}' within ${timeoutMs}ms`);
    this.name = 'DetoxRequestTimeoutError';
  }
}

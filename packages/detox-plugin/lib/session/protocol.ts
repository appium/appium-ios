/** Wire message exchanged with the Detox in-app client over ws. */
export interface DetoxMessage {
  /** Message kind, e.g. `login`, `invoke`, `invokeResult`. */
  type: string;
  /** Payload; its shape depends on `type`. */
  params?: Record<string, any>;
  /** Correlates an answer with its request. */
  messageId?: number;
}

/** `messageId` Detox itself uses for `isReady` / `reactNativeReload`. */
export const READY_MESSAGE_ID = -1000;

/** `role` the in-app client logs in with. */
export const APP_ROLE = 'app';

/** Wire message exchanged with the Detox in-app client over ws. */
export interface DetoxMessage {
  type: string;
  params?: Record<string, any>;
  messageId?: number;
}

/** `messageId` Detox itself uses for `isReady` / `reactNativeReload`. */
export const READY_MESSAGE_ID = -1000;

export const APP_ROLE = 'app';

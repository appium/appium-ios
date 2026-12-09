let verboseErrorLogging = false;

/** Whether detailed plist parsing/transport errors are logged. */
export function isVerboseErrorLoggingEnabled(): boolean {
  return verboseErrorLogging;
}

export function setVerboseErrorLogging(enabled: boolean): void {
  verboseErrorLogging = enabled;
}

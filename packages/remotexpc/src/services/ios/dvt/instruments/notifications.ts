import {getLogger} from '../../../../lib/logger.js';
import {MessageAux} from '../dtx-message.js';
import {decodeNSKeyedArchiver} from '../nskeyedarchiver-decoder.js';
import {BaseInstrument} from './base-instrument.js';

const log = getLogger('Notifications');

/**
 * Application state notification data structure
 */
export interface ApplicationStateNotificationData {
  /** High-precision Mach absolute time timestamp */
  mach_absolute_time: bigint;
  /** Full path to the executable (e.g., '/private/var/containers/Bundle/Application/.../MobileCal.app') */
  execName: string;
  /** Short application name (e.g., 'MobileCal') */
  appName: string;
  /** Process ID of the application */
  pid: number;
  /** Application state: 'Foreground' | 'Background' | 'Suspended' | 'Terminated' */
  state_description: string;
}

/**
 * Memory level notification data structure
 */
export interface MemoryLevelNotificationData {
  /** Memory pressure level code (0=Normal, 1=Warning, 2=Critical, 3=...) */
  code: number;
  /** High-precision Mach absolute time timestamp */
  mach_absolute_time: bigint;
  /** NSDate timestamp object with NS.time property */
  timestamp: number;
  /** Process ID (-1 for system-wide notifications) */
  pid: number;
}

/**
 * Application state notification message
 */
export interface ApplicationStateNotification {
  selector: 'applicationStateNotification:';
  data: ApplicationStateNotificationData;
}

/**
 * Memory level notification message
 */
export interface MemoryLevelNotification {
  selector: 'memoryLevelNotification:';
  data: MemoryLevelNotificationData;
}

/**
 * Monitor memory and app notification
 *
 * @example
 * ```typescript
 * for await (const msg of notifications.messages()) {
 *   if (!msg) continue;
 *
 *   if (msg.selector === 'applicationStateNotification:') {
 *     const notif = msg.data;
 *     console.log(`${notif.appName} is ${notif.state_description}`);
 *   }
 * }
 * ```
 */
export type NotificationMessage = ApplicationStateNotification | MemoryLevelNotification;

/**
 * Notifications service for monitoring iOS system events
 *
 * @example
 * ```typescript
 * const {notification, dvtService} = await Services.startDVTService(udid);
 * try {
 *   for await (const msg of notification.messages()) {
 *     if (msg.selector === 'applicationStateNotification:') {
 *       const app = msg.data;
 *       console.log(`${app.appName}: ${app.state_description}`);
 *     }
 *   }
 * } finally {
 *   await dvtService.close();
 * }
 * ```
 */
export class Notifications extends BaseInstrument {
  /** DTX service identifier for mobile notifications */
  static override readonly IDENTIFIER = 'com.apple.instruments.server.services.mobilenotifications';

  async start(): Promise<void> {
    await this.initialize();
    const channel = this.requireChannel();
    const args = new MessageAux().appendObj(true);
    await channel.call('setApplicationStateNotificationsEnabled_')(args);
    await channel.call('setMemoryNotificationsEnabled_')(args);
  }

  async stop(): Promise<void> {
    const channel = this.requireChannel();
    const args = new MessageAux().appendObj(false);
    await channel.call('setApplicationStateNotificationsEnabled_')(args);
    await channel.call('setMemoryNotificationsEnabled_')(args);
  }

  /**
   * Yields notification messages from the iOS device.
   *
   * Frames whose first auxiliary is missing, not an `NSKeyedArchiver` payload,
   * or decodes to something other than a decoded dictionary (e.g. `null`, an
   * array, or a raw undecoded archive) are skipped. The stream ends if decoding
   * throws or if the underlying channel closes/errors.
   */
  async *messages(): AsyncGenerator<NotificationMessage, void, undefined> {
    log.debug('Network monitoring has started');
    await this.start();

    try {
      const channel = this.requireChannel();
      while (true) {
        const [selector, auxiliaries] = await channel.receivePlistWithAux();

        // Decode NSKeyedArchiver format in auxiliaries first index
        const decodedData = auxiliaries?.[0];
        if (decodedData && typeof decodedData === 'object' && decodedData.$archiver === 'NSKeyedArchiver') {
          let data: unknown;
          try {
            data = decodeNSKeyedArchiver(decodedData);
          } catch (error) {
            log.warn('Failed to decode NSKeyedArchiver data:', error);
            break;
          }
          if (
            !data ||
            typeof data !== 'object' ||
            Array.isArray(data) ||
            Buffer.isBuffer(data) ||
            '$archiver' in data
          ) {
            log.warn('Skipping invalid decoded NSKeyedArchiver notification payload');
            continue;
          }
          yield {
            selector: selector as 'applicationStateNotification:' | 'memoryLevelNotification:',
            data,
          } as NotificationMessage;
        }
      }
    } finally {
      log.debug('Network monitoring has ended');
      await this.stop();
    }
  }
}

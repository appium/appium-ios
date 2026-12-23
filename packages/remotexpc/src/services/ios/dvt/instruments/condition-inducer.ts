import {inspect} from 'node:util';

import {formatValue} from '../../../../lib/format-error.js';
import {getLogger} from '../../../../lib/logger.js';
import type {ConditionGroup} from '../../../types.js';
import {MessageAux} from '../dtx-message.js';
import {describeNSError, hasNSErrorIndicators} from '../utils.js';
import {BaseInstrument} from './base-instrument.js';

const log = getLogger('ConditionInducer');

/**
 * Condition Inducer service for simulating various device conditions
 * such as network conditions, thermal states, etc.
 */
export class ConditionInducer extends BaseInstrument {
  static override readonly IDENTIFIER = 'com.apple.instruments.server.services.ConditionInducer';

  /**
   * List all available condition inducers and their profiles
   * @returns Array of condition groups with their available profiles
   */
  async list(): Promise<ConditionGroup[]> {
    await this.initialize();
    const channel = this.requireChannel();

    const messageId = await channel.call('availableConditionInducers')();
    const result = await channel.receiveReply(messageId);

    // Handle different response formats
    if (!result) {
      log.warn('Received null/undefined response from availableConditionInducers');
      return [];
    }

    // If result is already an array, return it
    if (Array.isArray(result)) {
      return result as ConditionGroup[];
    }

    const reason = hasNSErrorIndicators(result) ? describeNSError(result) : formatValue(result);
    throw new Error(`Unexpected response format from availableConditionInducers: ${reason}`);
  }

  /**
   * Set a specific condition profile
   * @param profileIdentifier The identifier of the profile to enable
   * @throws Error if the profile identifier is not found
   * @throws Error if a condition is already active
   */
  async set(profileIdentifier: string): Promise<void> {
    await this.initialize();
    const channel = this.requireChannel();

    const groups = await this.list();

    // Find the profile in the available groups
    for (const group of groups) {
      const profiles = group.profiles || [];
      for (const profile of profiles) {
        if (profileIdentifier !== profile.identifier) {
          continue;
        }

        log.info(`Enabling condition: ${profile.description || profile.identifier}`);

        const args = new MessageAux().appendObj(group.identifier).appendObj(profile.identifier);

        const messageId = await channel.call('enableConditionWithIdentifier_profileIdentifier_')(args);

        // Response can be:
        // - true (successfully enabled condition)
        // - NSError object, when the condition cannot be enabled
        const response = await channel.receiveReply(messageId);
        if (response !== true) {
          const reason = hasNSErrorIndicators(response)
            ? describeNSError(response)
            : `unexpected response ${inspect(response)}`;
          throw new Error(`Failed to enable condition profile '${profileIdentifier}': ${reason}`);
        }

        log.info(`Successfully enabled condition profile: ${profileIdentifier}`);
        return;
      }
    }

    const availableProfiles = groups.flatMap((group) => (group.profiles || []).map((p) => p.identifier));

    throw new Error(
      `Invalid profile identifier: ${profileIdentifier}. Available profiles: ${availableProfiles.join(', ')}`,
    );
  }

  /**
   * Disable the currently active condition
   *
   * Note: This method is idempotent - calling it when no condition is active
   * will not throw an error.
   */
  async disable(): Promise<void> {
    await this.initialize();
    const channel = this.requireChannel();

    const messageId = await channel.call('disableActiveCondition')();
    const response = await channel.receiveReply(messageId);

    // Response can be:
    // - true (successfully disabled condition)
    // - NSError object, when no condition is active
    if (response === true) {
      log.info('Disabled active condition');
    } else if (hasNSErrorIndicators(response)) {
      log.debug('No active condition to disable:', formatValue(response));
    } else {
      throw new Error(`Unexpected response from disableActiveCondition: ${inspect(response)}`);
    }
  }
}

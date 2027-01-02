import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import {Notifications} from '../../../../src/services/ios/dvt/instruments/notifications.js';
import {NSKeyedArchiverEncoder} from '../../../../src/services/ios/dvt/nskeyedarchiver-encoder.js';

function createChannel(frames: Array<[string, unknown[]]>) {
  const calls: Array<{selector: string; args: unknown[]}> = [];
  const channel = {
    call: (selector: string) => async (args: unknown) => {
      calls.push({
        selector,
        args: args instanceof MessageAux ? args.getValues().map((v) => v.value) : [],
      });
      return 1;
    },
    receivePlistWithAux: async () => {
      const next = frames.shift();
      if (!next) {
        throw new Error('unexpected extra receivePlistWithAux call');
      }
      return next;
    },
  };
  return {calls, channel};
}

describe('Notifications', function () {
  it('should enable, decode NSKeyedArchiver notifications, skip invalid auxiliaries, and disable on break', async function () {
    const encoder = new NSKeyedArchiverEncoder();
    const appStateArchive = encoder.encode({
      appName: 'MobileCal',
      pid: 123,
      state_description: 'Foreground',
    });
    const memArchive = new NSKeyedArchiverEncoder().encode({
      code: 1,
      pid: -1,
    });

    const {calls, channel} = createChannel([
      ['applicationStateNotification:', undefined as unknown as unknown[]],
      ['applicationStateNotification:', []],
      ['applicationStateNotification:', [{notArchiver: true}]],
      ['applicationStateNotification:', [appStateArchive]],
      ['memoryLevelNotification:', [memArchive]],
    ]);
    const notifications = new Notifications({makeChannel: async () => channel} as any);

    const received = [];
    for await (const msg of notifications.messages()) {
      received.push(msg);
      if (received.length === 2) {
        break;
      }
    }

    assert.deepStrictEqual(received, [
      {
        selector: 'applicationStateNotification:',
        data: {appName: 'MobileCal', pid: 123, state_description: 'Foreground'},
      },
      {
        selector: 'memoryLevelNotification:',
        data: {code: 1, pid: -1},
      },
    ]);
    assert.deepStrictEqual(calls, [
      {selector: 'setApplicationStateNotificationsEnabled_', args: [true]},
      {selector: 'setMemoryNotificationsEnabled_', args: [true]},
      {selector: 'setApplicationStateNotificationsEnabled_', args: [false]},
      {selector: 'setMemoryNotificationsEnabled_', args: [false]},
    ]);
  });

  it('should stop once and exit the stream when decoding NSKeyedArchiver data fails', async function () {
    // decodeNSKeyedArchiver catches errors from decode(), while isNSKeyedArchive()
    // reads $objects outside that try/catch.
    const malformedArchive = {
      $archiver: 'NSKeyedArchiver',
      get $objects() {
        throw new Error('corrupt archive');
      },
    };
    const {calls, channel} = createChannel([['applicationStateNotification:', [malformedArchive]]]);
    const notifications = new Notifications({makeChannel: async () => channel} as any);

    const received = [];
    for await (const msg of notifications.messages()) {
      received.push(msg);
    }

    assert.deepStrictEqual(received, []);
    assert.deepStrictEqual(calls, [
      {selector: 'setApplicationStateNotificationsEnabled_', args: [true]},
      {selector: 'setMemoryNotificationsEnabled_', args: [true]},
      {selector: 'setApplicationStateNotificationsEnabled_', args: [false]},
      {selector: 'setMemoryNotificationsEnabled_', args: [false]},
    ]);
  });
});

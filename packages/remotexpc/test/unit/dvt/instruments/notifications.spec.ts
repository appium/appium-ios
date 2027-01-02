import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {createBinaryPlist} from '../../../../src/lib/plist/binary-plist-creator.js';
import {parseBinaryPlist} from '../../../../src/lib/plist/binary-plist-parser.js';
import type {PlistValue} from '../../../../src/lib/types.js';
import {MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import {Notifications} from '../../../../src/services/ios/dvt/instruments/notifications.js';
import {NSKeyedArchiverEncoder} from '../../../../src/services/ios/dvt/nskeyedarchiver-encoder.js';

function roundTripPlist(value: PlistValue): unknown {
  return parseBinaryPlist(createBinaryPlist(value));
}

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

  it('should skip serializable malformed NSKeyedArchiver payloads and continue yielding valid ones', async function () {
    const emptyObjectsArchive = roundTripPlist({$archiver: 'NSKeyedArchiver', $objects: []});
    const invalidObjectsArchive = roundTripPlist({$archiver: 'NSKeyedArchiver', $objects: 'bad'});
    const validArchive = new NSKeyedArchiverEncoder().encode({code: 1, pid: -1});

    const {calls, channel} = createChannel([
      ['applicationStateNotification:', [emptyObjectsArchive]],
      ['applicationStateNotification:', [invalidObjectsArchive]],
      ['memoryLevelNotification:', [validArchive]],
    ]);
    const notifications = new Notifications({makeChannel: async () => channel} as any);

    const received = [];
    for await (const msg of notifications.messages()) {
      received.push(msg);
      break;
    }

    assert.deepStrictEqual(received, [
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

  it('should propagate caller errors thrown into the iterator and stop subscriptions once', async function () {
    const validArchive = new NSKeyedArchiverEncoder().encode({code: 2, pid: -1});
    const {calls, channel} = createChannel([['memoryLevelNotification:', [validArchive]]]);
    const notifications = new Notifications({makeChannel: async () => channel} as any);

    const iterator = notifications.messages();
    const first = await iterator.next();
    assert.deepStrictEqual(first, {
      done: false,
      value: {selector: 'memoryLevelNotification:', data: {code: 2, pid: -1}},
    });

    const boom = new Error('consumer failed');
    await assert.rejects(iterator.throw(boom), (err) => err === boom);

    assert.deepStrictEqual(calls, [
      {selector: 'setApplicationStateNotificationsEnabled_', args: [true]},
      {selector: 'setMemoryNotificationsEnabled_', args: [true]},
      {selector: 'setApplicationStateNotificationsEnabled_', args: [false]},
      {selector: 'setMemoryNotificationsEnabled_', args: [false]},
    ]);
  });
});

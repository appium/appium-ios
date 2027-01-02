import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import {LocationSimulation} from '../../../../src/services/ios/dvt/instruments/location-simulation.js';

describe('LocationSimulation', function () {
  it('should send coordinates and wait for reply on set() and setLocation()', async function () {
    const events: string[] = [];
    let nextId = 1;
    const channel = {
      call: (selector: string) => async (args?: unknown) => {
        const values = args instanceof MessageAux ? args.getValues().map((v) => v.value) : [];
        const id = nextId++;
        events.push(`call ${selector} ${JSON.stringify(values)} id=${id}`);
        return id;
      },
      receiveReply: async (id: number) => {
        events.push(`reply id=${id}`);
      },
    };
    const location = new LocationSimulation({makeChannel: async () => channel} as any);

    await location.set({latitude: 37.7749, longitude: -122.4194});
    await location.setLocation(35.6762, 139.6503);

    assert.deepStrictEqual(events, [
      'call simulateLocationWithLatitude_longitude_ [37.7749,-122.4194] id=1',
      'reply id=1',
      'call simulateLocationWithLatitude_longitude_ [35.6762,139.6503] id=2',
      'reply id=2',
    ]);
  });

  it('should stop location simulation on clear() and stop()', async function () {
    const selectors: string[] = [];
    const channel = {
      call: (selector: string) => async () => {
        selectors.push(selector);
        return 1;
      },
    };
    const location = new LocationSimulation({makeChannel: async () => channel} as any);

    await location.clear();
    await location.stop();

    assert.deepStrictEqual(selectors, ['stopLocationSimulation', 'stopLocationSimulation']);
  });
});

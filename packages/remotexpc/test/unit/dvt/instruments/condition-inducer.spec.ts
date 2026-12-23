import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {inspect} from 'node:util';

import {Channel} from '../../../../src/services/ios/dvt/channel.js';
import type {MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import type {DVTSecureSocketProxyService} from '../../../../src/services/ios/dvt/index.js';
import {ConditionInducer} from '../../../../src/services/ios/dvt/instruments/condition-inducer.js';

const CHANNEL_CODE = 7;
const FIRST_MESSAGE_ID = 40;
const LIST = 'availableConditionInducers';
const ENABLE = 'enableConditionWithIdentifier:profileIdentifier:';
const DISABLE = 'disableActiveCondition';

const NETWORK_GROUP = {
  identifier: 'SlowNetworkCondition',
  name: 'Network Link',
  isActive: false,
  activeProfile: '',
  profiles: [
    {identifier: 'SlowNetwork100PctLoss', name: '100% packet loss', description: 'Name: 100% Loss Scenario'},
    {identifier: 'SlowNetworkEdge', name: 'Edge'},
  ],
};
const THERMAL_GROUP = {
  identifier: 'ThermalCondition',
  name: 'Thermal State',
  isActive: false,
  activeProfile: '',
  profiles: [{identifier: 'ThermalFair', name: 'Fair'}],
};
const GROUPS = [NETWORK_GROUP, THERMAL_GROUP];

/** An NSError as the NSKeyedArchiver decoder returns it. The domain and the code are made up. */
function nsError(userInfo: Record<string, unknown>): Record<string, unknown> {
  return {NSCode: 1, NSDomain: 'ConditionErrorDomain', NSUserInfo: userInfo};
}

/** Runs the inducer over a real channel, whose service answers each selector with the given reply. */
function setup(replies: Record<string, unknown>) {
  const sent: {selector: string; args: unknown[]}[] = [];
  const channelNames: string[] = [];
  const service = {
    async sendMessage(
      channel: number,
      selector: string,
      {args, expectsReply}: {args?: MessageAux; expectsReply?: boolean} = {},
    ) {
      assert.strictEqual(channel, CHANNEL_CODE);
      assert.strictEqual(expectsReply, true);
      sent.push({selector, args: (args?.getValues() ?? []).map(({value}) => value)});
      return FIRST_MESSAGE_ID + sent.length - 1;
    },
    async recvReplyPlist(channel: number, identifier: number) {
      assert.strictEqual(channel, CHANNEL_CODE);
      const {selector} = sent[identifier - FIRST_MESSAGE_ID];
      assert.ok(selector in replies, `unexpected request: ${selector}`);
      return [replies[selector], []];
    },
    async makeChannel(name: string) {
      channelNames.push(name);
      return new Channel(CHANNEL_CODE, service as any);
    },
  };
  const inducer = new ConditionInducer(service as unknown as DVTSecureSocketProxyService);
  return {inducer, sent, channelNames, selectors: () => sent.map(({selector}) => selector)};
}

describe('ConditionInducer', function () {
  describe('list', function () {
    it('should return the condition groups reported by the device', async function () {
      const {inducer, sent, channelNames} = setup({[LIST]: GROUPS});

      assert.deepStrictEqual(await inducer.list(), GROUPS);
      assert.deepStrictEqual(sent, [{selector: LIST, args: []}]);
      assert.deepStrictEqual(channelNames, ['com.apple.instruments.server.services.ConditionInducer']);
    });

    it('should return an empty list when the device sends no payload', async function () {
      const {inducer} = setup({[LIST]: null});

      assert.deepStrictEqual(await inducer.list(), []);
    });

    it('should reject a reply that is not a list and include it in the error', async function () {
      const {inducer} = setup({[LIST]: nsError({NSLocalizedDescription: 'Not supported'})});

      await assert.rejects(inducer.list(), /Not supported/);
    });

    it('should include the description of an underlying error', async function () {
      const {inducer} = setup({
        [LIST]: nsError({NSUnderlyingError: nsError({NSLocalizedDescription: 'The root cause'})}),
      });

      await assert.rejects(inducer.list(), /The root cause/);
    });

    it('should include a reply that JSON cannot represent in the error', async function () {
      const {inducer} = setup({[LIST]: {unexpected: 1n}});

      await assert.rejects(inducer.list(), /unexpected: 1n/);
    });
  });

  describe('set', function () {
    for (const [profile, group] of [
      ['SlowNetwork100PctLoss', 'SlowNetworkCondition'],
      ['SlowNetworkEdge', 'SlowNetworkCondition'],
      ['ThermalFair', 'ThermalCondition'],
    ]) {
      it(`should enable ${profile} with the identifier of its group ${group}`, async function () {
        const {inducer, sent, channelNames} = setup({[LIST]: GROUPS, [ENABLE]: true});

        await inducer.set(profile);

        assert.deepStrictEqual(sent, [
          {selector: LIST, args: []},
          {selector: ENABLE, args: [group, profile]},
        ]);
        assert.strictEqual(channelNames.length, 1);
      });
    }

    it('should skip a group without profiles', async function () {
      const {inducer, sent} = setup({[LIST]: [{identifier: 'EmptyCondition'}, THERMAL_GROUP], [ENABLE]: true});

      await inducer.set('ThermalFair');

      assert.deepStrictEqual(sent[1], {selector: ENABLE, args: ['ThermalCondition', 'ThermalFair']});
    });

    it('should reject with the device error when another condition is already active', async function () {
      const {inducer} = setup({
        [LIST]: GROUPS,
        [ENABLE]: nsError({NSLocalizedDescription: 'A condition is already active.'}),
      });

      await assert.rejects(inducer.set('ThermalFair'), /'ThermalFair': A condition is already active\./);
    });

    for (const [description, reply] of [
      ['false', false],
      ['the number 1', 1],
      ['the string true', 'true'],
      ['an empty string', ''],
      ['no payload', null],
      ['an unknown object', {unexpected: 'reply'}],
    ] as const) {
      it(`should reject when the device answers with ${description}`, async function () {
        const {inducer} = setup({[LIST]: GROUPS, [ENABLE]: reply});

        await assert.rejects(inducer.set('ThermalFair'), (err: Error) => {
          assert.ok(err.message.includes(`'ThermalFair'`));
          assert.ok(err.message.includes(inspect(reply)));
          return true;
        });
      });
    }

    it('should reject an unknown profile with the available ones and enable nothing', async function () {
      const {inducer, selectors} = setup({[LIST]: [{identifier: 'EmptyCondition'}, ...GROUPS]});

      await assert.rejects(
        inducer.set('ThermalNope'),
        /ThermalNope.*SlowNetwork100PctLoss, SlowNetworkEdge, ThermalFair/,
      );
      assert.deepStrictEqual(selectors(), [LIST]);
    });
  });

  describe('disable', function () {
    it('should disable the active condition', async function () {
      const {inducer, sent} = setup({[DISABLE]: true});

      await inducer.disable();

      assert.deepStrictEqual(sent, [{selector: DISABLE, args: []}]);
    });

    it('should not fail when the device reports that no condition is active', async function () {
      const {inducer, selectors} = setup({
        [DISABLE]: nsError({NSLocalizedDescription: 'No condition is currently active.'}),
      });

      await inducer.disable();

      assert.deepStrictEqual(selectors(), [DISABLE]);
    });

    it('should reject any other reply and include it in the error', async function () {
      const {inducer} = setup({[DISABLE]: {unexpected: 'reply'}});

      await assert.rejects(inducer.disable(), /unexpected.*reply/);
    });

    it('should reject the string true and quote it in the error', async function () {
      const {inducer} = setup({[DISABLE]: 'true'});

      await assert.rejects(inducer.disable(), /'true'/);
    });

    it('should include a reply that JSON cannot represent in the error', async function () {
      const {inducer} = setup({[DISABLE]: {unexpected: 1n}});

      await assert.rejects(inducer.disable(), /unexpected: 1n/);
    });
  });
});

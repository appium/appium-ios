import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';

describe('ui', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  const getters = [
    ['getAppearance', 'appearance', 'dark\n'],
    ['getIncreaseContrast', 'increase_contrast', 'enabled\n'],
    ['getContentSize', 'content_size', 'accessibility-extra-large\n'],
  ] as const;
  for (const [method, option, stdout] of getters) {
    describe(`#${method}`, function () {
      it(`should run 'ui <udid> ${option}' and return the trimmed value`, async function () {
        execStub.resolves({stdout, stderr: ''});
        assert.strictEqual(await simctl[method](), stdout.trim());
        assert.strictEqual(execStub.callCount, 1);
        assert.deepStrictEqual(execStub.firstCall.args, ['ui', {args: [UDID, option]}]);
      });
      it('should throw if udid is not set', async function () {
        simctl.udid = null;
        await assert.rejects(simctl[method](), /udid is required/);
        assert.ok(execStub.notCalled);
      });
    });
  }

  const setters = [
    ['setAppearance', 'appearance', 'light'],
    ['setIncreaseContrast', 'increase_contrast', 'disabled'],
    ['setContentSize', 'content_size', 'extra-extra-large'],
  ] as const;
  for (const [method, option, value] of setters) {
    describe(`#${method}`, function () {
      it(`should run 'ui <udid> ${option} <value>'`, async function () {
        await simctl[method](value);
        assert.strictEqual(execStub.callCount, 1);
        assert.deepStrictEqual(execStub.firstCall.args, ['ui', {args: [UDID, option, value]}]);
      });
      it('should throw if udid is not set', async function () {
        simctl.udid = null;
        await assert.rejects(simctl[method](value), /udid is required/);
        assert.ok(execStub.notCalled);
      });
    });
  }
});

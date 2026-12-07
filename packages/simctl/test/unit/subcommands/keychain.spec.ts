import assert from 'node:assert/strict';
import fs from 'node:fs';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';
const CERT_PEM = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUJ0x2\n-----END CERTIFICATE-----\n';

describe('keychain', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  /** Records the path and content of the certificate file simctl receives, then optionally fails. */
  function captureCertFile(error?: Error) {
    const seen: {path?: string; content?: Buffer} = {};
    execStub.callsFake(async (_subcommand: string, opts: {args: string[]}) => {
      seen.path = opts.args[2];
      seen.content = fs.readFileSync(seen.path);
      if (error) {
        throw error;
      }
      return {stdout: '', stderr: ''};
    });
    return seen;
  }

  const methods = [
    ['addRootCertificate', 'add-root-cert'],
    ['addCertificate', 'add-cert'],
  ] as const;
  for (const [method, action] of methods) {
    describe(`#${method}`, function () {
      it(`should run 'keychain <udid> ${action} <path>' with the given path`, async function () {
        await simctl[method]('/Users/tester/certs/proxy-ca.pem');
        assert.strictEqual(execStub.callCount, 1);
        assert.deepStrictEqual(execStub.firstCall.args, [
          'keychain',
          {args: [UDID, action, '/Users/tester/certs/proxy-ca.pem']},
        ]);
      });
      it('should store a raw string payload in a temporary file and remove it afterwards', async function () {
        const seen = captureCertFile();
        await simctl[method](CERT_PEM, {raw: true});
        assert.strictEqual(execStub.callCount, 1);
        assert.deepStrictEqual(execStub.firstCall.args, ['keychain', {args: [UDID, action, seen.path]}]);
        assert.strictEqual(seen.content!.toString('utf8'), CERT_PEM);
        assert.strictEqual(fs.existsSync(seen.path!), false);
      });
      it('should store a raw Buffer payload as is', async function () {
        const der = Buffer.from([0x30, 0x82, 0x01, 0xb3, 0x00, 0xff]);
        const seen = captureCertFile();
        await simctl[method](der, {raw: true});
        assert.deepStrictEqual(seen.content, der);
        assert.strictEqual(fs.existsSync(seen.path!), false);
      });
      it('should remove the temporary file if simctl fails', async function () {
        const seen = captureCertFile(new Error('Failed to add the certificate'));
        await assert.rejects(simctl[method](CERT_PEM, {raw: true}), /Failed to add/);
        assert.ok(seen.path);
        assert.strictEqual(fs.existsSync(seen.path), false);
      });
      it('should throw if udid is not set', async function () {
        simctl.udid = null;
        await assert.rejects(simctl[method]('/Users/tester/certs/proxy-ca.pem'), /udid is required/);
        assert.ok(execStub.notCalled);
      });
    });
  }

  describe('#resetKeychain', function () {
    it("should run 'keychain <udid> reset'", async function () {
      await simctl.resetKeychain();
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['keychain', {args: [UDID, 'reset']}]);
    });
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.resetKeychain(), /udid is required/);
      assert.ok(execStub.notCalled);
    });
  });
});

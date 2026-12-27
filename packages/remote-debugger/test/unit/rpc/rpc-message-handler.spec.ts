import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import RpcMessageHandler from '../../../lib/rpc/rpc-message-handler.js';
import {dataMessage, targetMessage} from '../helpers/rpc-messages.js';

describe('Web Inspector response parsing', function () {
  for (const nested of [false, true]) {
    const envelope = (message: Record<string, unknown>) =>
      nested ? targetMessage('page-1', message) : dataMessage(message);

    for (const code of [-32601, -32602, -32000]) {
      it(`preserves protocol error details (nested=${nested}, code=${code})`, async function () {
        const handler = new RpcMessageHandler();
        const error = {code, message: 'Rejected override', data: {setting: 'ImagesEnabled'}};
        let received = false;
        handler.once('0', (actual, result) => {
          received = true;
          if (nested) {
            assert.equal(actual, undefined);
            assert.deepStrictEqual(result, {id: 0, error});
            return;
          }
          assert.ok(actual instanceof Error);
          assert.equal(actual.message, error.message);
          assert.equal((actual as any).code, error.code);
          assert.deepStrictEqual((actual as any).data, error.data);
        });
        await handler.handleMessage(envelope({id: 0, error}));
        assert.ok(received);
      });
    }

    it(`preserves evaluation results and thrown exceptions (nested=${nested})`, async function () {
      const handler = new RpcMessageHandler();
      const received: unknown[] = [];
      handler.on('1', (error, result) => received.push({error, result}));
      await handler.handleMessage(envelope({id: 1, result: {result: {value: false}}}));
      await handler.handleMessage(envelope({id: 1, result: {wasThrown: true, result: {description: 'Script failed'}}}));
      assert.deepStrictEqual(received, [
        {error: undefined, result: false},
        {error: new Error('Script failed'), result: {wasThrown: true, result: {description: 'Script failed'}}},
      ]);
    });
  }

  it('continues dispatching nested events with their parameters', async function () {
    const handler = new RpcMessageHandler();
    const received: unknown[] = [];
    handler.on('Runtime.executionContextCreated', (error, context) => received.push({error, context}));
    await handler.handleMessage(
      targetMessage('page-1', {
        method: 'Runtime.executionContextCreated',
        params: {context: {id: 3}},
      }),
    );
    assert.deepStrictEqual(received, [{error: undefined, context: {id: 3}}]);
  });

  it('joins chunked messages of each destination, even when a chunk splits a character', async function () {
    const handler = new RpcMessageHandler();
    const received: unknown[] = [];
    handler.on('1', (_error, result) => received.push(result));
    handler.on('2', (_error, result) => received.push(result));

    const split = (id: number, value: string, destination: string) => {
      const message = dataMessage({id, result: {result: {value}}});
      const data = Buffer.from(message.__argument.WIRMessageDataKey);
      // the middle of the first 'é'
      const at = data.indexOf('é') + 1;
      return [
        ['WIRMessageDataTypeChunk', data.subarray(0, at)],
        ['WIRMessageDataTypeFinalChunk', data.subarray(at)],
      ].map(([type, chunk]) => ({
        ...message,
        __argument: {WIRMessageDataTypeKey: type, WIRMessageDataKey: chunk, WIRDestinationKey: destination},
      }));
    };
    const [firstHead, firstTail] = split(1, 'één', 'a');
    const [secondHead, secondTail] = split(2, 'twée', 'b');
    for (const message of [firstHead, secondHead, secondTail, firstTail]) {
      await handler.handleMessage(message);
    }

    assert.deepStrictEqual(received, ['twée', 'één']);
  });

  const chunk = (data: string, appIdKey = 'app', type = 'WIRMessageDataTypeChunk') => ({
    __selector: '_rpc_applicationSentData:',
    __argument: {
      WIRApplicationIdentifierKey: appIdKey,
      WIRMessageDataTypeKey: type,
      WIRMessageDataKey: Buffer.from(data),
    },
  });

  for (const data of ['{broken', Buffer.from('{broken'), undefined]) {
    it(`reports unparseable message data of type ${data?.constructor.name}`, async function () {
      const message = chunk('');
      (message.__argument as any).WIRMessageDataKey = data;
      (message.__argument as any).WIRMessageDataTypeKey = 'WIRMessageDataTypeFull';
      await assert.rejects(new RpcMessageHandler().handleMessage(message), /Unable to parse message data/);
    });
  }

  it('reports a chunked message which exceeds the size limit', async function () {
    const errors: Error[] = [];
    const handler = new RpcMessageHandler(10, (err) => errors.push(err));
    await handler.handleMessage(chunk('123456'));
    await handler.handleMessage(chunk('1234', 'other'));
    assert.equal(errors.length, 0);
    await handler.handleMessage(chunk('12345'));
    assert.equal(errors.length, 1);
  });

  it('discards incomplete messages of a disconnected application', async function () {
    const handler = new RpcMessageHandler();
    const received: unknown[] = [];
    handler.on('1', (_error, result) => received.push(result));
    await handler.handleMessage(chunk('garbage'));
    await handler.handleMessage({
      __selector: '_rpc_applicationDisconnected:',
      __argument: {WIRApplicationIdentifierKey: 'app'},
    });
    const message = JSON.stringify({id: 1, result: {result: {value: 'ok'}}});
    await handler.handleMessage(chunk(message, 'app', 'WIRMessageDataTypeFinalChunk'));
    assert.deepStrictEqual(received, ['ok']);
  });
});

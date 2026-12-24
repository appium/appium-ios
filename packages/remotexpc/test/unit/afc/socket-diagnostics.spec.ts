import assert from 'node:assert/strict';
import {Socket} from 'node:net';
import {describe, it} from 'node:test';

import {AfcService} from '../../../src/services/ios/afc/index.js';
import {attachAfcSocketDiagnostics} from '../../helpers/afc-socket-diagnostics.js';

describe('AFC stability diagnostics', function () {
  it('reports an event once per socket across rounds without intercepting the data path', function (t) {
    const messages: string[] = [];
    const logger = {warn: (message: string) => messages.push(message)};
    for (const socket of [new Socket(), new Socket()]) {
      const afc = AfcService.fromSocket(socket);
      t.after(() => afc.close());
      const write = socket.write;
      for (let round = 0; round < 20; round++) {
        attachAfcSocketDiagnostics(afc, logger);
      }

      assert.equal(socket.write, write);
      assert.equal(socket.listenerCount('data'), 0);
      socket.emit('timeout');
    }

    assert.equal(messages.length, 2);
    assert.ok(messages.every((message) => message.includes('timeout')));
  });
});

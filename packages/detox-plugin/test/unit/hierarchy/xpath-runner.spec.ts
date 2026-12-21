import assert from 'node:assert/strict';
import {fork, spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {after, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {errors} from 'appium/driver.js';
import {waitForCondition} from 'asyncbox';

import {Hierarchy, XPathRunner} from '../../../lib/hierarchy/index.js';

const hierarchy = Hierarchy.parse(
  '<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>\n <UIView alpha="1.0" class="UIView" height="5" width="5" x="0" y="0" />\n</ViewHierarchy>',
);

describe('XPathRunner', () => {
  const runners: XPathRunner[] = [];
  const runner = (limits: {timeoutMs: number; heapMb: number}) => {
    const created = new XPathRunner(limits);
    runners.push(created);
    return created;
  };
  after(() => runners.forEach((created) => created.close()));

  it('stops an expression that takes too long and goes on with the next one', async () => {
    const xpath = runner({timeoutMs: 500, heapMb: 256});
    await assert.rejects(
      xpath.select(hierarchy, "//*[replace('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!', '^(a+)+$', 'b') = 'q']"),
      /takes longer than 500 ms/,
    );
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('stops an expression that needs too much memory without harm to the process', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 64});
    await assert.rejects(xpath.select(hierarchy, '//*[reverse(1 to 200000000)[1] = 0]'), errors.InvalidSelectorError);
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('reports an expression that is too deeply nested to be read', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const nested = `//*[${'false() or '.repeat(20000)}true()]`;
    await assert.rejects(xpath.select(hierarchy, nested), errors.InvalidSelectorError);
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('runs expressions one after the other', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const counts = await Promise.all(
      ['//UIView', '//*', '//UILabel'].map(async (e) => (await xpath.select(hierarchy, e)).length),
    );
    assert.deepEqual(counts, [1, 1, 0]);
  });

  it('refuses the expressions that wait and the ones that follow when it is closed', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const pending = [xpath.select(hierarchy, '//UIView'), xpath.select(hierarchy, '//UIView')];
    xpath.close();
    for (const result of await Promise.allSettled(pending)) {
      assert.equal(result.status, 'rejected');
    }
    await assert.rejects(xpath.select(hierarchy, '//UIView'), /stopped/);
  });

  it('keeps its memory limit when the server has a heap flag of its own', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 64});
    const before = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = '--max-old-space-size-percentage=90';
    try {
      await assert.rejects(xpath.select(hierarchy, '//*[reverse(1 to 200000000)[1] = 0]'), /MB of memory/);
    } finally {
      process.env.NODE_OPTIONS = before;
      if (before === undefined) {
        delete process.env.NODE_OPTIONS;
      }
    }
  });

  it('runs an expression again on a new process when the one it was given to was killed from outside', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    await xpath.select(hierarchy, '//UIView');
    (xpath as unknown as {child: ChildProcess}).child.kill('SIGKILL');
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('does not let a message grow with what the expression builds', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const big = "string-join((1 to 3000000) ! 'xxxxxxxxxx')";
    const error = await xpath.select(hierarchy, `//*[xs:integer(${big}) = 1]`).catch((e) => e);
    assert.ok(error instanceof errors.InvalidSelectorError);
    assert.ok(error.message.length < 3000, `${error.message.length} characters`);
  });

  describe('the process', () => {
    const script = new URL('../../../lib/hierarchy/xpath-process.js', import.meta.url);
    const slow =
      "//*[replace('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!', '^(a+)+$', 'b') = 'q']";

    it('ends itself when an evaluation runs past its time, although nobody stops it', async () => {
      const child = fork(script, ['300'], {stdio: ['ignore', 'ignore', 'ignore', 'ipc']});
      await once(child, 'message');
      child.send({xml: hierarchy.toXml(), expression: slow});
      const [, signal] = await once(child, 'exit');
      assert.equal(signal, 'SIGKILL');
    });

    it('ends itself when the server is gone in the middle of an evaluation', async () => {
      const server = spawn(
        process.execPath,
        [
          '-e',
          `const c = require('node:child_process').fork(process.argv[1], ['60000']);
           c.once('message', () => { c.send(JSON.parse(process.argv[2])); console.log(c.pid); });`,
          fileURLToPath(script),
          JSON.stringify({xml: hierarchy.toXml(), expression: slow}),
        ],
        {stdio: ['ignore', 'pipe', 'ignore']},
      );
      const [chunk] = await once(server.stdout, 'data');
      const pid = Number(String(chunk).trim());
      server.kill('SIGKILL');
      await waitForCondition(async () => !isAlive(pid), {waitMs: 5000, intervalMs: 100});
    });
  });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

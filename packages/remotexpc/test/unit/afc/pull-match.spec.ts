import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {AfcService} from '../../../src/services/ios/afc/index.js';

/** Remote tree: directory path -> entries ('/' suffix marks a subdirectory). */
const TREE: Record<string, string[]> = {
  '/logs': ['a.ips', 'b.crash', '.hidden.ips', 'sub/'],
  '/logs/sub': ['c.ips', 'd.txt'],
};

function createService(): {service: AfcService; pulled: string[]} {
  const service = AfcService.fromSocket({} as net.Socket, true);
  const pulled: string[] = [];
  const isDir = (p: string) => p in TREE;
  Object.assign(service, {
    exists: async (p: string) => isDir(p) || Object.values(TREE).some((e) => e.some((n) => p.endsWith(`/${n}`))),
    isdir: async (p: string) => isDir(p),
    listdir: async (p: string) => (TREE[p] ?? []).map((n) => n.replace(/\/$/, '')),
    _pullFile: async (remote: string) => {
      pulled.push(remote);
    },
  });
  return {service, pulled};
}

describe('AfcService.pull match filter', function () {
  let tmpDir: string;

  beforeEach(async function () {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'afc-pull-match-'));
  });

  afterEach(async function () {
    await fsp.rm(tmpDir, {recursive: true, force: true});
  });

  it('should pull only files whose relative path matches a recursive glob', async function () {
    const {service, pulled} = createService();
    await service.pull('/logs', tmpDir, {recursive: true, match: '**/*.ips'});
    // dotfiles are excluded by default; '**' also matches zero directories
    assert.deepStrictEqual(pulled.sort(), ['/logs/a.ips', '/logs/sub/c.ips']);
  });

  it('should not match nested files with a slash-less glob', async function () {
    const {service, pulled} = createService();
    await service.pull('/logs', tmpDir, {recursive: true, match: '*.ips'});
    assert.deepStrictEqual(pulled, ['/logs/a.ips']);
  });

  it('should support brace expansion', async function () {
    const {service, pulled} = createService();
    await service.pull('/logs', tmpDir, {recursive: true, match: '*.{ips,crash}'});
    assert.deepStrictEqual(pulled.sort(), ['/logs/a.ips', '/logs/b.crash']);
  });

  it('should filter a single remote file by its base name', async function () {
    const {service, pulled} = createService();
    await service.pull('/logs/a.ips', tmpDir, {match: '*.crash'});
    assert.deepStrictEqual(pulled, []);
    await service.pull('/logs/a.ips', tmpDir, {match: '*.ips'});
    assert.deepStrictEqual(pulled, ['/logs/a.ips']);
  });
});

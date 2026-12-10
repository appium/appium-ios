import {mock} from 'node:test';

import * as teenProcess from 'teen_process';

export type ExecResult = {stdout: string; stderr: string; code: number};

export const exec = mock.fn(async (_cmd: string, _args: string[], _opts?: object): Promise<ExecResult> => ({
  stdout: '',
  stderr: '',
  code: 0,
}));

// Specs must import this module before the module under test, so its `exec` import resolves to this mock.
mock.module('teen_process', {namedExports: {...teenProcess, exec}});

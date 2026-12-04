import {spawnSync} from 'node:child_process';

const HAS_FFMPEG = ['ffmpeg', 'ffprobe'].every((tool) => spawnSync(tool, ['-version']).status === 0);

/**
 * `skip` option for checks that decode or probe the output with the ffmpeg CLI (`ffmpeg`, `ffprobe`). They skip without
 * it, unless `MEDIA_PROXY_TEST_REQUIRE_FFMPEG=1` (CI sets it where it installs the CLI), so they cannot pass by being
 * skipped there.
 */
export const SKIP_WITHOUT_FFMPEG: false | string =
  HAS_FFMPEG || process.env.MEDIA_PROXY_TEST_REQUIRE_FFMPEG === '1' ? false : 'the ffmpeg CLI is not installed';

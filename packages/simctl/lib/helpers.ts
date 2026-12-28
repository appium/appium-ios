import * as semver from 'semver';
import {exec} from 'teen_process';

export const DEFAULT_EXEC_TIMEOUT = 10 * 60 * 1000; // ms
export const SIM_RUNTIME_NAME = 'com.apple.CoreSimulator.SimRuntime.';

/**
 * "Normalize" the version, since iOS uses 'major.minor' but the runtimes can
 * be 'major.minor.patch'
 *
 * @param version - the string version
 * @return The version in 'major.minor' form
 * @throws {Error} If the version not parseable by the `semver` package
 */
export function normalizeVersion(version: string): string {
  const semverVersion = semver.coerce(version);
  if (!semverVersion) {
    throw new Error(`Unable to parse version '${version}'`);
  }
  return `${semverVersion.major}.${semverVersion.minor}`;
}

/**
 * @returns The xcrun binary name
 */
export function getXcrunBinary(): string {
  return process.env.XCRUN_BINARY || 'xcrun';
}

/**
 * Convert plist-style output to JSON using plutil
 *
 * @param plistInput - The plist-style string to convert
 * @return Promise resolving to parsed JSON object
 * @throws {Error} If plutil fails to convert the input
 */
export async function convertPlistToJson(plistInput: string): Promise<any> {
  let stdout: string;
  try {
    ({stdout} = await exec('plutil', ['-convert', 'json', '-o', '-', '-'], {input: plistInput}));
  } catch (err) {
    throw new Error(`Failed to convert plist to JSON: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  return JSON.parse(stdout);
}

import path from 'node:path';

import {fs, tempDir, util} from '@appium/support';
import {exec} from 'teen_process';

import {LAUNCHCTL_PATH, spawnAndWait} from '../native/spawn.js';
import type {HasNativeSimctl} from '../native/types.js';
import type {CoreSimulator, InteractsWithKeychain} from '../types.js';

declare module '../simulator-xcode-15.js' {
  interface SimulatorXcode15 extends InteractsWithKeychain {}
}

type CoreSimulatorWithKeychain = CoreSimulator & InteractsWithKeychain & HasNativeSimctl;

/**
 * Create the backup of keychains folder.
 * The previously created backup will be automatically
 * deleted if this method was called twice in a row without
 * `restoreKeychains` being invoked.
 *
 * @returns True if the backup operation was successful.
 */
export async function backupKeychains(this: CoreSimulatorWithKeychain): Promise<boolean> {
  const resetBackupPath = async (newPath: string | null | undefined) => {
    if (typeof this._keychainsBackupPath === 'string' && (await fs.exists(this._keychainsBackupPath))) {
      await fs.unlink(this._keychainsBackupPath);
    }
    this._keychainsBackupPath = newPath;
  };

  if (!(await fs.exists(this.keychainPath)) || (await fs.readdir(this.keychainPath)).length === 0) {
    this.log.info(`There is nothing to backup from '${this.keychainPath}'`);
    await resetBackupPath(null);
    return false;
  }

  const dstPath = await tempDir.path({
    prefix: `keychains_backup_${Math.floor((1 + Math.random()) * 0x10000)
      .toString(16)
      .substring(1)}`,
    suffix: '.zip',
  });
  const zipArgs = ['-r', dstPath, `${path.basename(this.keychainPath)}${path.sep}`];
  this.log.debug(`Creating keychains backup with '${util.quote(['zip', ...zipArgs])}' command`);
  try {
    await exec('zip', zipArgs, {cwd: path.dirname(this.keychainPath)});
  } catch (err: any) {
    throw new Error(
      `Cannot create keychains backup from '${this.keychainPath}'. ` +
        `Original error: ${err.stderr || err.stdout || err.message}`,
      {cause: err},
    );
  }
  await resetBackupPath(dstPath);
  return true;
}

/**
 * Restore the previously created keychains backup.
 *
 * @param excludePatterns The list
 * of file name patterns to be excluded from restore. The format
 * of each item should be the same as '-x' option format for
 * 'unzip' utility. This can also be a comma-separated string,
 * which is going be transformed into a list automatically,
 * for example: '*.db*,blabla.sqlite'
 * @returns If the restore operation was successful.
 * @throws {Error} If there is no keychains backup available for restore.
 */
export async function restoreKeychains(
  this: CoreSimulatorWithKeychain,
  excludePatterns: string[] | string = [],
): Promise<boolean> {
  if (typeof this._keychainsBackupPath !== 'string' || !(await fs.exists(this._keychainsBackupPath))) {
    throw new Error(`The keychains backup archive does not exist. Are you sure it was created before?`);
  }

  const patterns =
    typeof excludePatterns === 'string' ? excludePatterns.split(',').map((x) => x.trim()) : excludePatterns;
  const isServerRunning = await this.isRunning();
  let plistPath: string | undefined;
  if (isServerRunning) {
    plistPath = path.resolve(await this.getLaunchDaemonsRoot(), 'com.apple.securityd.plist');
    if (!(await fs.exists(plistPath))) {
      throw new Error(`Cannot clear keychains because '${plistPath}' does not exist`);
    }
  }
  await withSecuritydStopped(this, plistPath, 'restored', async () => {
    await fs.rimraf(this.keychainPath);
    await fs.mkdirp(this.keychainPath);
    const backupPath = this._keychainsBackupPath;
    if (!backupPath) {
      throw new Error('Backup path is not set');
    }
    const unzipArgs = ['-o', backupPath, ...patterns.flatMap((x) => ['-x', x]), '-d', path.dirname(this.keychainPath)];
    this.log.debug(`Restoring keychains with '${util.quote(['unzip', ...unzipArgs])}' command`);
    try {
      await exec('unzip', unzipArgs);
    } catch (err: any) {
      throw new Error(
        `Cannot restore keychains from '${backupPath}'. ` +
          `Original error: ${err.stderr || err.stdout || err.message}`,
        {cause: err},
      );
    }
    await fs.unlink(backupPath);
    this._keychainsBackupPath = null;
  });
  return true;
}

/**
 * Clears Keychains for the particular simulator in runtime (there is no need to stop it).
 *
 * @returns Promise that resolves when keychains are cleared
 * @throws {Error} If keychain cleanup has failed.
 */
export async function clearKeychains(this: CoreSimulatorWithKeychain): Promise<void> {
  const plistPath = path.resolve(await this.getLaunchDaemonsRoot(), 'com.apple.securityd.plist');
  if (!(await fs.exists(plistPath))) {
    throw new Error(`Cannot clear keychains because '${plistPath}' does not exist`);
  }
  await withSecuritydStopped(this, plistPath, 'cleared', async () => {
    if (await fs.exists(this.keychainPath)) {
      await fs.rimraf(this.keychainPath);
      await fs.mkdirp(this.keychainPath);
    }
  });
}

async function withSecuritydStopped(
  sim: CoreSimulatorWithKeychain,
  plistPath: string | undefined,
  completedAction: 'restored' | 'cleared',
  operation: () => Promise<void>,
): Promise<void> {
  if (!plistPath) {
    return await operation();
  }
  const runLaunchctl = (action: 'load' | 'unload') =>
    spawnAndWait(sim._native, sim.udid, LAUNCHCTL_PATH, [action, plistPath], {
      checkStderr(stderr) {
        // launchctl can exit zero on failure. An already loaded (37) or absent (113)
        // service is fine only when it matches the requested state.
        const alreadyDone = action === 'load' ? /^\s*load failed:\s*37:/i : /^\s*unload failed:\s*113:/i;
        for (const line of stderr.split('\n')) {
          if (/^\s*(?:un)?load failed:/i.test(line) && !alreadyDone.test(line)) {
            throw new Error(`'${LAUNCHCTL_PATH} ${action}' failed: ${stderr.trim()}`);
          }
        }
      },
    });
  try {
    await runLaunchctl('unload');
    await operation();
  } catch (err) {
    // Killing launchctl cannot cancel a request already sent to launchd. Attempt one
    // bounded reload immediately, even if unload timed out, and keep the original error.
    try {
      await runLaunchctl('load');
    } catch (reloadError) {
      sim.log.warn(`Failed to reload securityd: ${String(reloadError)}`);
    }
    throw err;
  }
  try {
    await runLaunchctl('load');
  } catch (cause) {
    const error = new Error(`Keychains were ${completedAction}, but reloading securityd failed: ${String(cause)}`, {
      cause,
    });
    if (cause instanceof Error) {
      error.name = cause.name;
    }
    throw error;
  }
}

import {DetoxXcuitestPlugin} from '../../lib/plugin.js';

export const FRAMEWORK = '/fake/Detox.framework/Detox';

/** Plugin with the host-dependent lookups stubbed out. */
export class TestPlugin extends DetoxXcuitestPlugin {
  simulator: boolean | ((udid: string) => boolean) = true;
  protected override async resolveFrameworkBinary(): Promise<string> {
    return FRAMEWORK;
  }
  protected override async isSimulator(udid: string): Promise<boolean> {
    return typeof this.simulator === 'function' ? this.simulator(udid) : this.simulator;
  }
}

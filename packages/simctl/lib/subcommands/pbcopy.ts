import type {Simctl} from '../simctl.js';

/**
 * Set the content of Simulator pasteboard.
 * It is required that Simulator is in _booted_ state.
 *
 * @since Xcode SDK 8.1
 * @param content - The actual string content to be set.
 * @param encoding - The encoding of the given pasteboard content.
 * utf8 by default.
 * @throws {Error} If the corresponding simctl subcommand command
 *                 returns non-zero return code.
 * @throws {Error} If the `udid` instance property is unset
 */
export async function setPasteboard(this: Simctl, content: string, encoding: BufferEncoding = 'utf8'): Promise<void> {
  await this.exec('pbcopy', {
    args: [this.requireUdid('pbcopy')],
    input: Buffer.from(content, encoding),
  });
}

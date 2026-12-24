import {WebSocket} from 'ws';

/** Minimal stand-in for the Detox in-app client. */
export class FakeApp {
  readonly received: any[] = [];
  private socket?: WebSocket;

  constructor(
    private readonly url: string,
    private readonly sessionId: string,
    private readonly reply: (msg: any) => any = defaultReply,
  ) {}

  /** Parses `-detoxServer` / `-detoxSessionId` from launch arguments. */
  static fromArgs(args: string[], reply?: (msg: any) => any): FakeApp {
    const at = (flag: string) => args[args.indexOf(flag) + 1];
    return new FakeApp(at('-detoxServer'), at('-detoxSessionId'), reply);
  }

  async connect(role = 'app'): Promise<void> {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    socket.on('message', async (raw) => {
      const msg = JSON.parse(raw.toString());
      this.received.push(msg);
      if (msg.type === 'loginSuccess') {
        return;
      }
      const answer = await this.reply(msg);
      if (answer) {
        socket.send(JSON.stringify({messageId: msg.messageId, ...answer}));
      }
    });
    socket.send(JSON.stringify({type: 'login', params: {sessionId: this.sessionId, role}, messageId: 0}));
  }

  disconnect(): void {
    this.socket?.terminate();
  }
}

/** What the fake app answers to a hierarchy request when no elements are set. */
export const DEFAULT_HIERARCHY =
  '<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>\n <UIWindow alpha="1.0" class="UIWindow" height="2" width="1" />\n</ViewHierarchy>';

export function defaultReply(msg: any): any {
  switch (msg.type) {
    case 'isReady':
      return {type: 'ready', params: {}};
    case 'currentStatus':
      return {type: 'currentStatusResult', params: {status: {app_status: 'idle'}}};
    case 'generateViewHierarchyXml':
      return {type: 'generateViewHierarchyXmlResult', params: {viewHierarchy: DEFAULT_HIERARCHY}};
    case 'setSyncSettings':
      return {type: 'setSyncSettingsDone', params: {}};
    case 'reactNativeReload':
      return {type: 'ready', params: {}};
    case 'cleanup':
      return {type: 'cleanupDone', params: {}};
    case 'invoke':
      return {type: 'invokeResult', params: {ok: true}};
    default:
      return undefined;
  }
}

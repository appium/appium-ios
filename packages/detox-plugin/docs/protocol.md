# How the plugin talks to Detox

This page describes the Detox wire protocol as the plugin uses it, and how the plugin bridges it to the XCUITest driver.
Verified against Detox 20.51.4 (the pinned version) and a live simulator.

## Detox in one paragraph

[Detox](https://github.com/wix/Detox) is a gray-box test framework: a small framework (`Detox.framework`) runs *inside* the
app, and a test runner drives it over a WebSocket. Because it lives in the app's process, it can see the view hierarchy
and the app's idle state, and it waits for the app to become idle before every action ("synchronization").
Normally a Node test runner (the "tester") and the app both connect to a Detox server that relays between them.
This plugin replaces both the server and the tester: it is the WebSocket server, and it accepts only the app.

## Bridging to the XCUITest driver

Appium plugins wrap commands: for every command a plugin implements, Appium calls it with `next`, which continues to the
next plugin and finally to the driver. The plugin uses that in three places.

```mermaid
sequenceDiagram
    participant C as Client
    participant P as detox-xcuitest plugin
    participant X as XCUITest driver / WDA
    participant A as App (Detox.framework)

    C->>P: createSession (appium:detox)
    P->>P: start ws server on 127.0.0.1
    P->>X: next() with patched appium:processArguments
    X->>A: launch with DYLD_INSERT_LIBRARIES, -detoxServer, -detoxSessionId
    A->>P: login (role: app)
    P->>A: loginSuccess
    C->>P: setContext DETOX
    P->>A: isReady
    A->>P: ready
    C->>P: findElement / click / ...
    P->>A: invoke {action, predicate, atIndex}
    A->>P: invokeResult | testFailed | error
    C->>P: setContext NATIVE_APP
    P->>X: next()
```

1. **`createSession`**: the plugin reads `appium:detox` (also from `appium:options`, `alwaysMatch` and `firstMatch`), validates it
   and strips it so the driver does not warn about an unknown capability. It refuses real devices. It then starts the
   WebSocket server and merges these into `appium:processArguments` (an object or a JSON string; existing values are kept):
   - args `-detoxServer ws://127.0.0.1:<port>` and `-detoxSessionId <random uuid>`, plus `-detoxDisableHierarchyDump YES` unless
     your `args` already contain that flag (otherwise every failed poll of an implicit wait writes a `.viewhierarchy` file to
     the app's temp directory);
   - env `DYLD_INSERT_LIBRARIES=<Detox.framework binary>` and `GULGeneratedClassDisposeDisabled=YES`.

   The caps object is patched in place and `next()` is called, so later plugins in the chain still run. XCUITest launches the
   app as usual (through WebDriverAgent); dyld loads Detox into it, and Detox dials the server. If session creation fails,
   the server is stopped again.
2. **Context commands**: `getContexts` appends `DETOX`, `getCurrentContext` reports it, and `setContext('DETOX')` waits for the
   app to log in and become ready (`connectTimeout`). Only then do element, page source and `mobile:` commands go to Detox.
3. **Everything else** passes to the driver with `next()`. In `NATIVE_APP` the plugin does nothing; see
   [W3C support](w3c-support.md) for what is routed in `DETOX`.

WebDriverAgent keeps running next to Detox, so commands the plugin does not map (screenshots, alerts, W3C actions, ...) still work
in either context. `deleteSession` (and an unexpected driver shutdown) first asks the app to `cleanup`, then closes the server.

## Transport and envelope

Text frames carrying JSON, one message per frame:

```json
{"type": "invoke", "params": {"...": "..."}, "messageId": 3}
```

`messageId` correlates an answer with its request (the app echoes it). The plugin numbers requests from 0; Detox's own
well-known ids are fixed: `-1000` for `isReady` and `reactNativeReload`. Only one request per id can be in flight.
Each request has a timeout (60 s by default); the answer to a request that is still pending when the app disconnects is an error.

## Messages

| Direction | `type` | `params` | Answer `type` |
|---|---|---|---|
| app to plugin | `login` | `{sessionId, role: "app"}` | plugin sends `loginSuccess` `{testerConnected, appConnected}` |
| plugin to app | `isReady` | none | `ready` |
| plugin to app | `setSyncSettings` | `{maxTimerWait?, blacklistURLs?, disabled?}` | `setSyncSettingsDone` |
| plugin to app | `currentStatus` | none | `currentStatusResult` `{status}` |
| plugin to app | `generateViewHierarchyXml` | `{shouldInjectTestIds}` | `generateViewHierarchyXmlResult` `{viewHierarchy}` |
| plugin to app | `reactNativeReload` | none | `ready` |
| plugin to app | `invoke` | an invocation, see below | `invokeResult`, `testFailed` or `error` |
| plugin to app | `cleanup` | `{stopRunner: true}` | `cleanupDone` |

A login with a foreign `sessionId` or a role other than `app` is closed. A second login (the app was relaunched) replaces the
first: requests pending on the old socket fail, and the plugin applies the sync settings again before the next command.
Messages that are not JSON objects are ignored.

## Invocations

`invoke` carries what Detox's JS API would build for `element(by...).tap()` or `expect(...)`.

```json
{"type": "action", "action": "tap", "predicate": {"type": "id", "value": "login", "isRegex": false}, "atIndex": 0}
{"type": "action", "action": "typeText", "predicate": {"type": "label", "value": "Name", "isRegex": false}, "atIndex": 0, "params": ["hello"]}
{"type": "expectation", "expectation": "toBeVisible", "predicate": {"type": "type", "value": "UIButton"}, "atIndex": 0}
{"type": "action", "action": "getAttributes", "predicate": {"type": "id", "value": "row", "isRegex": false}}
```

- **Predicates** are matcher trees: `id` (`accessibilityIdentifier`, i.e. `testID`), `label`, `text`, `value`, `type` (native class),
  `traits`, and the combinators `and`, `or`, `not`, `ancestor`, `descendant`. The plugin builds `id`, `label` and `type`.
- **`atIndex`** picks one of several matches. Without it, an action on a matcher that finds several elements fails.
- **Results.** `getAttributes` returns the element's attributes (seen in practice: `identifier`, `label`, `text`, `value`,
  `enabled`, `hittable`, `frame`). A matcher that finds several elements and no `atIndex` returns `{elements: [...]}`
  instead; the plugin uses that to count matches.
- **Failures** arrive as `testFailed` `{details, viewHierarchy?}`, or `error` `{error}`. The wording the plugin relies on:
  `No elements found for “MATCHER(...) AT INDEX(0)”`, `Index 17 beyond bounds [0 .. 6] for “MATCHER(...) AT INDEX(17)”` (the
  match an id pointed at is gone, but other matches remain) and
  `Failed expectation: TOBEVISIBLE ..., View “...” is not visible: ...`. Every message repeats the matcher, whose labels come from
  the app, so the plugin matches the start of each message instead of searching it.
  See [Elements](elements.md) for how these become W3C errors.

## Synchronization

Detox answers an `invoke` only once the app is idle (no pending animations, network calls, timers, ...), so a command can
take long, or time out, while the app is busy. `mobile: detoxStatus` returns what Detox is waiting on, and the
`syncSettings` option (`maxTimerWait`, `blacklistURLs`, `disabled`) tunes or turns that off.

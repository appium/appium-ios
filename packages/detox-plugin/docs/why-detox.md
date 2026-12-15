# When and why to use Detox

The `DETOX` context is an addition to an XCUITest session, not a replacement: you keep WebDriverAgent for everything it does
well and switch to Detox where the app runs inside its own process and XCTest gets in the way.

## What Detox gives you

- **A view hierarchy that is not an XCTest snapshot.** XCUITest builds the element tree from the accessibility snapshot, and
  XCTest limits how deep it goes: the driver defaults to 50 levels and can raise that to 62 at most
  ([`snapshotMaxDepth`](https://github.com/appium/appium-xcuitest-driver/blob/master/docs/troubleshooting/element-lookup.md#adjust-the-tree-depth)).
  React Native apps often nest deeper, and React Navigation stacks can make
  content disappear or collapse into a single `XCUIElementTypeOther`
  ([appium/appium#14825](https://github.com/appium/appium/issues/14825)). Detox matches against the app's own views from inside
  the process, so the snapshot depth limit and the `accessible` / `accessibilityElement` workarounds for nested containers do not
  apply. (This is by design of Detox; the plugin has not been run against the issue's reproduction project.)
- **React Native awareness.** Elements are matched by the `testID` you already put on components (`accessibilityIdentifier`
  on iOS) and by accessibility label or native class. Detox knows about the React Native bridge, so
  `mobile: detoxReloadReactNative` reloads the JS bundle and waits until the app is ready again.
- **Automatic synchronization.** Detox answers an action only once the app is idle: animations, timers, network requests and
  the React Native bridge have settled. That removes most explicit waits and the flakiness of interacting with a screen that is
  still moving. `mobile: detoxStatus` shows what Detox is waiting for, and `syncSettings` tunes or disables it (for example
  `blacklistURLs` for a long-polling endpoint).
- **No snapshot round trip per lookup.** Finding an element is one request to the app, answered from the live view hierarchy,
  instead of XCTest resolving and serializing a snapshot first. This is expected to help most on large React Native screens,
  where snapshots are slow; it has not been benchmarked here, so measure it on your app.
- **Mixed use.** Switch back to `NATIVE_APP` whenever you need XCUITest: system alerts and permission dialogs, the keyboard,
  Springboard, other apps, screenshots and W3C actions all keep working through WebDriverAgent.

## When it fits

- A React Native (or deeply nested native) app whose elements XCUITest cannot see, or sees only after tuning
  `snapshotMaxDepth` or `accessible` props.
- Flaky tests caused by animations, timers or pending network calls, where you would otherwise add sleeps.
- Slow element lookups on big screens, where page source and `find` dominate the test time.

## When it does not

- **Real devices.** Detox has no iOS real-device support, so a session with `appium:detox` on a real device fails to start.
- **Apps you cannot launch with an injected framework.** The plugin injects `Detox.framework` (`DYLD_INSERT_LIBRARIES`) at
  launch, which works for simulator builds. The app must be started by the session (`appium:app` or `appium:bundleId`), not
  attached to afterwards.
- **UI outside the app.** Detox sees only the app's own views. System dialogs, Springboard and other apps need `NATIVE_APP`.
- **Apps Detox cannot synchronize with.** An endless animation or a timer that never stops keeps the app "busy", so commands
  time out. Disable or tune it with `syncSettings`.
- **Commands that are not implemented yet.** XPath, searching inside an element, element rects and some gestures (drag-and-drop, pickers) are not available in
  `DETOX`; see [W3C support](w3c-support.md).
- **Stable element identity.** Detox has no element handles, so an element id is re-matched by its locator on every command;
  see [Elements](elements.md).

## A typical flow

1. Create the session with `appium:detox` and wait for the app (`setContext('DETOX')`).
2. Drive the app-specific screens in `DETOX`: find by `testID`, tap, type, read text.
3. Switch to `NATIVE_APP` for anything outside the app (an alert, the keyboard, a system settings screen), then switch back.

See [Client examples](clients.md) for the code and [Protocol and bridging](protocol.md) for how it works.

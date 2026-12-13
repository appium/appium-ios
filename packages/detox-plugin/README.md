# @appium/detox-xcuitest-plugin

An Appium plugin (`detox-xcuitest`) that adds a `DETOX` context to XCUITest **simulator** sessions. In that context, commands are
served by [Detox](https://github.com/wix/Detox)'s in-app client (the app is driven from inside its own process) instead of
WebDriverAgent. The `NATIVE_APP` context keeps using XCUITest as usual. See [When and why to use Detox](docs/why-detox.md) for what it
adds (React Native, synchronization, no XCTest snapshot depth limit) and when it does not fit.

> Work in progress. The package is `private` for now and is not published; install it from a local checkout (`appium plugin install --source=local <path>`). Implemented: session wiring, `DETOX` context switching, page source, `mobile: detoxStatus`,
> `mobile: detoxReloadReactNative`, and basic element commands (see [Elements](docs/elements.md)). Element gestures are in [Gestures](docs/gestures.md). XPath and nested element search are not implemented yet.

## Usage

```
appium plugin install --source=local /path/to/appium-ios/packages/detox-plugin
appium --use-plugins=detox-xcuitest
```

Opt in per session with the `appium:detox` capability (`true` or an object):

```json
{
  "platformName": "iOS",
  "appium:automationName": "XCUITest",
  "appium:udid": "<simulator udid>",
  "appium:app": "/path/to/MyApp.app",
  "appium:detox": {"connectTimeout": 30000}
}
```

| Option | Default | |
|---|---|---|
| `connectTimeout` | `30000` | ms to wait for the app to log in when switching to `DETOX` |
| `port` | `0` (free port) | port of the local ws server the app dials |
| `syncSettings` | none | `{maxTimerWait, blacklistURLs, disabled}`, sent to Detox after connecting |

The plugin starts a local WebSocket server, extends `appium:processArguments` so the app is launched with the Detox
framework injected (`DYLD_INSERT_LIBRARIES`) and pointed at that server, and strips `appium:detox` before the driver sees it.
The session fails to start if the target is not a simulator (Detox has no iOS real-device support). A connection problem
fails only the `setContext('DETOX')` call, and the switch can be retried.

## Documentation

- [When and why to use Detox](docs/why-detox.md): what it gives you over plain XCUITest, and when it does not fit.
- [Client examples](docs/clients.md): Python and Java usage.
- [W3C support](docs/w3c-support.md): which commands the `DETOX` context handles, refuses or passes through.
- [Protocol and bridging](docs/protocol.md): the Detox wire protocol and how the plugin connects it to the XCUITest driver.
- [Elements](docs/elements.md): element commands, locator strategies, element ids and error mapping.
- [Gestures](docs/gestures.md): `mobile: detoxSwipe`, `detoxScroll`, `detoxLongPress` and the other element gestures.
- [Detox framework](docs/detox-framework.md): where the injected `Detox.framework` comes from and how it is pinned.
- [Development](docs/development.md): how the plugin is organised and how to add a command.

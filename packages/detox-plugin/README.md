# @appium/detox-xcuitest-plugin

An Appium plugin (`detox-xcuitest`) that adds a `DETOX` context to XCUITest **simulator** sessions. In that context, commands are
served by [Detox](https://github.com/wix/Detox)'s in-app client (the app is driven from inside its own process) instead of
WebDriverAgent. The `NATIVE_APP` context keeps using XCUITest as usual.

> Work in progress. The package is `private` for now and is not published; install it from a local checkout (`appium plugin install --source=local <path>`). Implemented: session wiring, `DETOX` context switching, page source, `mobile: detoxStatus`,
> `mobile: detoxReloadReactNative`. Element finding and interactions are not implemented yet.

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

## Detox framework

The prebuilt `Detox.framework` (MIT, see `vendor/LICENSE.detox`) is fetched from the pinned `detox` npm package (`config.detoxVersion`)
when the package is packed (repacked as a zip; extracting needs no external tools). The downloaded tarball must match `config.detoxIntegrity` (an npm `sha512-…` string; get it with `npm view detox@<version> dist.integrity`), so a version bump changes both values. In a source checkout, run `npm run fetch-framework`. It is extracted once into
the strongbox container of `appium-detox-xcuitest` (on macOS `~/Library/Application Support/appium-detox-xcuitest-nodejs/strongbox/framework/<version>`). Only the bundled framework can be used: a client-supplied path would let a session load arbitrary code into the app.

## Adding a command

Commands live in `lib/commands/*.ts` as functions with `this: DetoxXcuitestPlugin`, plus a `declare module '../plugin.js'`
entry that types them on the class. List each one in `lib/commands/index.ts`; `plugin.ts` assigns that list to the
plugin prototype. Session lifecycle (`createSession`, `deleteSession`) and the overridable hooks stay in the class.
`mobile:` commands also need an entry in `executeMethodMap`.

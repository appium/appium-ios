# appium-ios

> Monorepo containing iOS-specific packages for [Appium](https://appium.io)

## Packages

- [`appium-xcode`][]: Interact with Xcode
- [`ios-uicatalog`][]: Apple iOS UIKitCatalog test app
- [`appium-ios-tuntap`][]: Native TUN/TAP interface module for Node.js
- [`@appium/media-proxy`][]: Native media transcoder unifying device screen streams into H.264 / MJPEG
- [`@appium/coresim`][]: Native bindings to CoreSimulator.framework for Apple platform simulator control
- [`appium-ios-simulator`][]: iOS Simulator interface for Appium
- [`appium-ios-remotexpc`][]: Remote XPC, lockdown, usbmux and tunneling services for communicating with iOS devices
- [`appium-remote-debugger`][]: Node.js frontend for the Remote Debugger protocol used to connect to iOS webviews and Safari
- [`node-devicectl`][]: Node.js wrapper around Apple's `devicectl` tool
- [`node-simctl`][]: Node.js wrapper around Apple's `simctl` tool
- [`appium-webdriveragent`][]: WebDriverAgent, the iOS/tvOS/watchOS WebDriver server used by the XCUITest driver
- [`@appium/detox-xcuitest-plugin`][]: Appium plugin that adds a `DETOX` context (in-app automation via Detox) to XCUITest simulator sessions

## Optional: CodeGraph for local code navigation

If you want a local semantic index for this repository, you can install [CodeGraph](https://github.com/colbymchenry/codegraph) locally and initialize it in the repo:

```bash
curl -fsSL https://raw.githubusercontent.com/colbymchenry/codegraph/1dd70eb2f9987e2110f8962557f467f6107a94ae/install.sh | CODEGRAPH_VERSION=v1.6.7 sh
export PATH="$HOME/.local/bin:$PATH" # add this to your shell profile too
cd "<project folder>"
codegraph init
codegraph --version # expected: 1.6.7
```

CodeGraph builds a local knowledge graph of symbols and call paths so AI coding agents can answer questions and navigate the codebase faster with fewer file reads and reduced token consumption.

The repository already ships the agent configuration, so `codegraph install` is not needed. If your agent does not pick it up, run `codegraph install --print-config <agent-id>` and add the printed snippet to your user config. This writes no files, and an unknown ID lists the supported ones.

## More Info

See the main [Appium site](https://appium.io) or [Appium GitHub repository](https://github.com/appium/appium).

[`appium-xcode`]: https://github.com/appium/appium-ios/tree/main/packages/xcode
[`ios-uicatalog`]: https://github.com/appium/appium-ios/tree/main/packages/uicatalog
[`appium-ios-tuntap`]: https://github.com/appium/appium-ios/tree/main/packages/tuntap
[`@appium/coresim`]: https://github.com/appium/appium-ios/tree/main/packages/coresim
[`@appium/media-proxy`]: https://github.com/appium/appium-ios/tree/main/packages/media-proxy
[`appium-ios-simulator`]: https://github.com/appium/appium-ios/tree/main/packages/simulator
[`appium-ios-remotexpc`]: https://github.com/appium/appium-ios/tree/main/packages/remotexpc
[`appium-remote-debugger`]: https://github.com/appium/appium-ios/tree/main/packages/remote-debugger
[`node-devicectl`]: https://github.com/appium/appium-ios/tree/main/packages/devicectl
[`node-simctl`]: https://github.com/appium/appium-ios/tree/main/packages/simctl
[`appium-webdriveragent`]: https://github.com/appium/appium-ios/tree/main/packages/webdriveragent
[`@appium/detox-xcuitest-plugin`]: https://github.com/appium/appium-ios/tree/main/packages/detox-plugin

## License

Apache-2.0

# WebDriverAgent

[![NPM version](http://img.shields.io/npm/v/appium-webdriveragent.svg)](https://npmjs.org/package/appium-webdriveragent)
[![Downloads](http://img.shields.io/npm/dm/appium-webdriveragent.svg)](https://npmjs.org/package/appium-webdriveragent)

[![Release](https://github.com/appium/appium-ios/actions/workflows/release.yml/badge.svg)](https://github.com/appium/appium-ios/actions/workflows/release.yml)

[![GitHub license](https://img.shields.io/badge/license-BSD-lightgrey.svg)](LICENSE)

WebDriverAgent is a [WebDriver server](https://w3c.github.io/webdriver/webdriver-spec.html) implementation for iOS that can be used to remote control iOS devices. It allows you to launch & kill applications, tap & scroll views or confirm view presence on a screen. This makes it a perfect tool for application end-to-end testing or general purpose device automation. It works by linking `XCTest.framework` and calling Apple's API to execute commands directly on a device. WebDriverAgent is developed for end-to-end testing and is successfully adopted by [Appium](http://appium.io) via [XCUITest driver](https://github.com/appium/appium-xcuitest-driver).

## Features
* Both iOS and tvOS platforms are supported with devices & simulators
* Implements most of [WebDriver Spec](https://w3c.github.io/webdriver/webdriver-spec.html)
* Implements part of [Mobile JSON Wire Protocol Spec](https://github.com/SeleniumHQ/mobile-spec/blob/master/spec-draft.md)
* USB support for devices is implemented via the [appium-ios-remotexpc](https://github.com/appium/appium-ios/tree/main/packages/remotexpc) library and has zero dependencies on third-party tools.
* Easy development cycle as it can be launched & debugged directly via Xcode
* Use [Mac2Driver](https://github.com/appium/appium-mac2-driver) to automate macOS apps

## Getting Started On This Repository

You need to have Node.js installed for this project.

After it is finished you can simply open `WebDriverAgent.xcodeproj` and start `WebDriverAgentRunner` test
and start sending [requests](https://github.com/facebook/WebDriverAgent/wiki/Queries).

More about how to start WebDriverAgent [here](https://github.com/facebook/WebDriverAgent/wiki/Starting-WebDriverAgent).

## Releasing proxy connections

When keeping WDA running for another session, call `wda.releaseProxies()` after
the last command (normally the session DELETE). This synchronous method closes
idle HTTP and HTTPS connections and lets active and queued requests finish.
It leaves the WDA process and session state intact. Repeated calls are safe.
The next `launch()` creates fresh connection pools. `quit()` already releases
the proxies as part of shutdown.

## W3C actions on iOS

When `GET /status` reports `supportsW3CActionTicks: true`, preserve zero-duration
pauses in `POST /session/:sessionId/actions`. Actions at the same index share a
[tick](https://www.w3.org/TR/webdriver2/#dispatching-actions). The longest pause
or pointer move determines when the next tick starts. A `none` source can
supply pauses without creating a touch.

For stationary taps and holds on the main display of an iPhone, iPhone Duo
or iPad running iOS or iPadOS 17 or later, WDA first tries to compose a
Recap event stream. XCTest plays that stream. If WDA cannot prepare it,
WDA uses ordinary XCTest pointer paths. WDA never replays a failed dispatch.

A zero-duration pause preserves its tick. The smallest positive pause is
1 ms. These values describe the requested timeline. UIKit delivery and
the delay between separate XCTest records can affect the observed timing.

See [W3C actions on iOS](docs/w3c-actions.md) for examples, timing limits,
multi-finger gestures, rotation, private APIs and fallback behavior.

## Multiple displays

See [Multiple displays](docs/multiple-displays.md) for display selection, capture,
and active-app detection.

See [Hinge angle](docs/hinge-angle.md) for reading angles, sending simulated hinge
events, runtime requirements, and physical-device testing feedback.

## Known Issues

If you are having some issues please checkout [wiki](https://github.com/facebook/WebDriverAgent/wiki/Common-Issues) first.

## For Contributors

If you want to help us out, you are more than welcome to. However please make sure you have followed the guidelines in [CONTRIBUTING](CONTRIBUTING.md).

## Creating Bundles

`npm run bundle`

Then, you find `WebDriverAgentRunner-Runner-sim-<version>.zip` for iOS and `WebDriverAgentRunner-Runner-tv_sim-<version>.zip` for tvOS files in the current directory.

## License

[`WebDriverAgent` is BSD-licensed](LICENSE).

Have fun!

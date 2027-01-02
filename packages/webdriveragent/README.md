# WebDriverAgent

[![NPM version](http://img.shields.io/npm/v/appium-webdriveragent.svg)](https://npmjs.org/package/appium-webdriveragent)
[![Downloads](http://img.shields.io/npm/dm/appium-webdriveragent.svg)](https://npmjs.org/package/appium-webdriveragent)

[![Release](https://github.com/appium/appium-ios/actions/workflows/release.yml/badge.svg)](https://github.com/appium/appium-ios/actions/workflows/release.yml)

[![GitHub license](https://img.shields.io/badge/license-BSD-lightgrey.svg)](LICENSE)

WebDriverAgent is a [WebDriver server](https://w3c.github.io/webdriver/webdriver-spec.html) implementation for iOS that can be used to remote control iOS devices. It allows you to launch & kill applications, tap & scroll views or confirm view presence on a screen. This makes it a perfect tool for application end-to-end testing or general purpose device automation. It works by linking `XCTest.framework` and calling Apple's API to execute commands directly on a device. WebDriverAgent is developed for end-to-end testing and is successfully adopted by [Appium](http://appium.io) via [XCUITest driver](https://github.com/appium/appium-xcuitest-driver).

## Features
* Both iOS and tvOS platforms are supported with devices & simulators
* Implements most of [WebDriver Spec](https://w3c.github.io/webdriver/webdriver-spec.html)
* [W3C actions on iOS](docs/w3c-actions.md)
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

## Reading multiple attributes of a cached element

Send a single WDA request with an element ID from the current session.

```http
POST /session/:sessionId/wda/element/:uuid/attributes
Content-Type: application/json

{"attributes":["rect","name","nativeAccessibilityElement"]}
```

An example response body is

```json
{"value":{"rect":{"x":10,"y":20,"width":100,"height":44},"name":"Continue","nativeAccessibilityElement":true}}
```

Use a nonempty array of names from the WebDriverAgent element attribute API.
Aliases such as `name` and `wdName` retain their requested keys. Duplicate keys
appear once. Invalid names or an invalid array return HTTP 400. An expired
element ID returns the usual stale element error.

Absent values are JSON `null`, including an unavailable native accessibility flag.
Use `rect` for numeric coordinates. The `frame` and `nativeFrame` attributes
are CGRect strings. The native flag describes accessibility. It does not guarantee window focus.

WDA reuses compatible snapshots within the request. For an element bound by
accessibility, a subset of the three attributes above can use one shallow AX
snapshot when its identity and fields are available and display correction
and forced custom snapshots are off. Other requests use the same snapshot
selection as individual reads. Mixing attributes such as `rect`, `value` and
`hittable` can require multiple snapshots, so the result is not atomic.

### Reading multiple cached elements

```http
POST /session/:sessionId/wda/elements/attributes
Content-Type: application/json

{"elements":[{"id":"a","attributes":["rect"]},{"id":"b","attributes":["name","enabled"]}]}
```

```json
{"value":{"a":{"rect":{"x":10,"y":20,"width":100,"height":44}},"b":{"name":"Continue","enabled":true}}}
```

Supply a nonempty array with unique cached element IDs. Each entry follows the
single-element attribute rules above. WDA validates all entries before lookup
and returns HTTP 400 for invalid input. A stale ID fails the entire request.
WDA reads elements sequentially in request order, so they can reflect different
points in time even though they share one HTTP response.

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

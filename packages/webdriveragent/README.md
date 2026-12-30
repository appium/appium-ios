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

For example, if one finger pauses for 50 ms and another pauses for 400 ms in
the same tick, both wait 400 ms before their next action. A `pointerMove`
without a duration uses the full tick. An explicit `duration: 0` requests an
immediate move. XCTest can round event times.

For repeated taps, send a move to the first position followed by a
`pointerDown` and `pointerUp` for each tap. Between taps, another move can
select a new element or apply an offset from the previous touch position.
WDA validates the sequence before sending the first tap and looks up the
position of later element moves again when dispatching the next group.

WDA can send up to ten consecutive one-finger or two-finger taps in one
XCTest record when the finger count stays the same and all presses and
releases have the same timestamp on the shared clock. For two fingers,
both must press together and release together. WDA spaces successive
presses and releases 1 ms apart in the record to keep them in order.
UIKit may report the same timestamp for all of them.

A positive pause between taps, including one from a `none` source, starts
a new record. So does a new element lookup, even with no pause.
Dispatching a new record takes time, so short gaps can be longer than
requested. The combined waits outside XCTest are limited to 300 seconds.
WDA keeps overlapping touches together. Drags, force presses, implicit
touches and mixed keyboard and touch sequences use a single record.

For two or three stationary fingers pressed on the same tick, WDA orders
the XCTest paths by release time to keep each held finger in place.

While one finger stays down at a fixed position, a second finger can
tap up to ten times. Schedule each tap at a distinct time strictly
after the first finger presses and before it lifts.
Each tap must have zero elapsed time from `pointerDown` to `pointerUp`
on the shared clock. A pause on another source can extend that interval.
WDA samples the held position just before and after each tap so XCTest
does not add a contact at the start of the hold.

XCTest can still produce extra contacts or move a finger for longer
presses, more taps or overlapping drags. Held touches do not persist
across requests.

For repeated taps, the XCTest completion callback wakes WDA directly.
The next record still has to wait for the previous one to finish. On an
iPhone SE (2nd generation) running iOS 27.2, XCTest reported completion
about 200 ms after lift. A 100 ms pause between taps can therefore take
more than 200 ms. Resolving an element again can add more time. This
limit applies to separate records. A pause while a finger is down stays
inside its touch path.

Use non-negative safe integers in milliseconds for pause and move durations.
Pointer down, move and up accept numeric `pressure` from 0 through 1. For
compatibility, `null` pressure is treated as omitted. WDA checks supplied
coordinates, button numbers, contact dimensions, tangential pressure, tilt,
twist and angles against the [pointer action ranges](https://www.w3.org/TR/webdriver2/#processing-actions).
Validation does not emulate pen hardware or enable pressure interaction on
devices that lack it.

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

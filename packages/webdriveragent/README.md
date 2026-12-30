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
position of later element moves again at their move tick.

WDA checks the interface orientation before sending each XCTest record.
For a pointer positioned from the viewport, it keeps the requested
x and y in viewport points and adds pointer-relative offsets in that
space. After rotation, the next record uses the new window geometry on
the selected display. If the interface rotates during the viewport lookup,
WDA rebuilds the unsent record once. A second change during the retry
stops the command.

An element move uses the element's position at lookup time. Once a
record is sent, WDA cannot retarget any touch in it, including taps
scheduled after a pause. Rotation during playback can change the
coordinates the app reports or cause UIKit to cancel a touch.

WDA can send up to ten consecutive one-finger or two-finger taps in one
XCTest record when the finger count stays the same and all presses and
releases have the same timestamp on the shared clock. For two fingers,
both must press together and release together. WDA spaces successive
presses and releases 1 ms apart in the record to keep them in order.
UIKit may report the same timestamp for all of them.

On iOS and iPadOS 17 or later, WDA can schedule stationary touches on
one XCTest event stream. The stream uses the shared tick clock, including
pauses from a `none` source. It avoids waiting for XCTest to complete a
separate record between taps. It requires the main display and private
XCTest and Recap APIs at runtime.

- **Repeated taps and long presses.** A stream can include up to ten
  groups of one to five fingers. The finger count can change between
  groups. Within each group, all fingers must press before the first
  lift. WDA batches synchronized groups separately from groups with
  staggered presses or lifts. Each group can last up to 2 seconds.
  The gap from the last lift to the next press can be up to 1 second,
  and the entire stream can last up to 5 seconds.
  A later element lookup starts a new record so WDA can find a target
  that moved. Longer waits also start a new record.
- **Overlapping touches.** With three to five fingers, WDA can schedule
  up to ten contacts in 5 seconds if later fingers lift first. WDA
  registers simultaneous presses in reverse release order. Each active
  finger needs a distinct position. A tick containing both a press and
  a lift uses ordinary XCTest paths.
- **Lifting an earlier finger first.** With two to five fingers, a
  finger can stay down after an earlier finger lifts if all fingers
  press before the first lift. Each finger presses once per group at
  a distinct position and the record lasts at most 5 seconds. Recap can
  renumber the remaining fingers after a lift. WDA preserves their IDs
  in the local recording using private IOKit functions. If these functions
  are missing or the event layout differs, WDA uses ordinary paths.
- **One finger holding while another taps.** WDA can send one to ten
  taps strictly inside one stationary hold ending within 300 seconds
  of the record start. Leave a positive gap between taps. The taps
  themselves can have zero duration.

WDA checks the required Recap and XCTest methods at runtime. If a
required method is missing or WDA cannot build the stream, it uses
ordinary XCTest paths. WDA returns playback errors without retrying
to avoid duplicate touches. If streaming is unavailable, positive gaps use
separate records. For two or three stationary fingers pressed together,
WDA orders the fallback paths by release time to keep held fingers in
place. Separate paths can still produce an extra contact, change a
finger’s position or send an instant tap toward a screen corner.

The combined idle time before, between and after tap groups is limited
to 300 seconds. Drags, force presses, implicit touches and mixed keyboard
and touch sequences use the ordinary XCTest record. Held touches do not
persist across requests. Event timing and gesture recognition depend on
XCTest and UIKit, especially near a long-press threshold.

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

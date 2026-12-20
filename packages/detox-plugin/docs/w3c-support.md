# W3C and Appium API support

Which WebDriver commands the `DETOX` context handles. In `NATIVE_APP` the plugin handles nothing: every command goes to the
XCUITest driver. Element ids from one context are not valid in the other.

## Handled by Detox in the `DETOX` context

| Command | Notes |
|---|---|
| Get Contexts / Get Current Context / Set Context | `DETOX` is added to the driver's contexts. Switching to it waits for the app. |
| Find Element / Find Elements | Strategies `id`, `accessibility id`, `name`, `class name`; honours the implicit wait. |
| Find Element(s) From Element | The same strategies, among the descendants of an element whose locator matches one view (otherwise `unsupported operation`). |
| Element Click | `tap` |
| Perform Actions | only a tap or long press from an element origin: `tap` or `longPress` ([Gestures](gestures.md#w3c-actions-on-an-element)); the rest as below |
| Element Send Keys | `typeText` |
| Element Clear | `clearText` |
| Get Element Text | `text`, else `label`, else `value` |
| Get Element Attribute | any attribute Detox reports; `name` is the `identifier` |
| Is Element Displayed | `toBeVisible` expectation (Detox's 75 % visibility threshold) |
| Is Element Enabled | `enabled` attribute |
| Get Element Rect | `frame` attribute, in screen points |
| Get Element Tag Name | native class, such as `UIButton` |
| Get Element Property | same as Get Element Attribute |
| Take Element Screenshot | `takeScreenshot` action; the PNG the app saves on the simulator's disk, returned as base64 |
| Is Element Selected | on/off state of a `UISwitch`; `unsupported operation` for other elements |
| Get Page Source | Detox's view hierarchy XML |
| Execute Script | `mobile: detoxStatus`, `mobile: detoxReloadReactNative`, and the element gestures `mobile: detoxSwipe`, `detoxScroll`, `detoxScrollTo`, `detoxLongPress`, `detoxMultiTap`, `detoxPinch`, `detoxTap`, `detoxLongPressAndDrag`, `detoxAdjustSlider`, `detoxSetPickerColumn`, `detoxSetDatePicker`, `detoxPinchWithAngle`, `detoxReplaceText`, `detoxTapKey` ([Gestures](gestures.md)) |

Details and error mapping: [Elements](elements.md).

## Refused in the `DETOX` context

These fail instead of passing a Detox element id on to XCUITest, which would report it as unknown or stale.

| Command | Error |
|---|---|
| Find with `xpath`, `css selector`, `link text`, `partial link text`, `tag name`, `-ios predicate string`, `-ios class chain` | `invalid selector` |

## Passed through to XCUITest in any context

The plugin does not implement these, so they run against WebDriverAgent even when the context is `DETOX`: Take Screenshot,
W3C Actions without an element origin and the `mobile:` gestures of the XCUITest driver, alerts, window and orientation commands, timeouts and settings,
app management, device-level `mobile:` commands, and session commands.
They act on the same app, but Detox does not know about them and does not synchronize with them.

W3C Actions whose pointer origin is an element (`pointerMove` with `origin` set to a `DETOX` element) are the exception: the
plugin's element id means nothing to WebDriverAgent. A tap or long press is translated to Detox ([Gestures](gestures.md#w3c-actions-on-an-element));
any other such action fails with `unsupported operation`.

## Not implemented yet

XPath over the Detox hierarchy, and W3C Actions on an element other than a tap or long press ([Gestures](gestures.md#not-covered)).

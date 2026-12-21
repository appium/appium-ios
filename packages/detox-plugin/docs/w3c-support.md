# W3C and Appium API support

Which WebDriver commands the `DETOX` context handles. In `NATIVE_APP` the plugin handles nothing: every command goes to the
XCUITest driver. Element ids from one context are not valid in the other.

## Handled by Detox in the `DETOX` context

| Command | Notes |
|---|---|
| Get Contexts / Get Current Context / Set Context | `DETOX` is added to the driver's contexts. Switching to it waits for the app, and is refused (`invalid context`) unless XCUITest is in `NATIVE_APP`, for example in a web view. |
| Find Element / Find Elements | Strategies `id`, `accessibility id`, `name`, `class name`, `-detox predicate` ([Predicate](elements.md#predicate)) and `xpath` ([XPath](elements.md#xpath)); honours the implicit wait. |
| Find Element(s) From Element | The same strategies, among the descendants of an element. For the locator strategies other than `xpath` the element's locator must match one view (otherwise `unsupported operation`). |
| Element Click | `tap` |
| Perform Actions | an element origin becomes the center of the visible part of the element, in viewport coordinates, and WebDriverAgent performs the actions ([Gestures](gestures.md#w3c-actions-on-an-element)); the plugin hands them to the driver itself, so the `performActions` hooks of plugins after it do not see these calls |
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
| Get Page Source | Detox's view hierarchy XML, the document that XPath runs on ([XPath](elements.md#xpath)) |
| Execute Script | `mobile: detoxStatus`, `mobile: detoxReloadReactNative`, and the element gestures `mobile: detoxSwipe`, `detoxScroll`, `detoxScrollTo`, `detoxLongPress`, `detoxMultiTap`, `detoxPinch`, `detoxTap`, `detoxLongPressAndDrag`, `detoxAdjustSlider`, `detoxSetPickerColumn`, `detoxSetDatePicker`, `detoxPinchWithAngle`, `detoxReplaceText`, `detoxTapKey` ([Gestures](gestures.md)) |

Details and error mapping: [Elements](elements.md).

## Refused in the `DETOX` context

These fail instead of passing a Detox element id on to XCUITest, which would report it as unknown or stale.

| Command | Error |
|---|---|
| Find with `css selector`, `link text`, `partial link text`, `tag name`, `-ios predicate string`, `-ios class chain` | `invalid selector` |

## Passed through to XCUITest in any context

The plugin does not implement these, so they run against WebDriverAgent even when the context is `DETOX`: Take Screenshot,
W3C Actions (an element origin is resolved first, see above) and the `mobile:` gestures of the XCUITest driver, alerts, window and orientation commands, timeouts and settings,
app management, device-level `mobile:` commands, and session commands.
They act on the same app, but Detox does not know about them and does not synchronize with them.

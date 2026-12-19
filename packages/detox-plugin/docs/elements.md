# Elements

Element commands of the [`DETOX` context](../README.md#usage).

In the `DETOX` context these commands go to Detox; in `NATIVE_APP` they pass through to XCUITest.

| Command | Detox |
|---|---|
| Find element(s) | `getAttributes` on a matcher built from the locator (`findElement` asks for the first match only) |
| Click | `tap` |
| Send keys | `typeText` (Detox focuses the element first); `Backspace`/`Delete` keys are typed as backspace and `Return`/`Enter` as a newline, as XCUITest does |
| Clear | `clearText` |
| Get text | `text` when Detox reports one (even an empty one), else `label`, else `value` |
| Get attribute | any attribute Detox reports (`label`, `text`, `value`, `enabled`, `frame`, ...); `name` is the `identifier` |
| Is displayed / enabled | `toBeVisible` expectation / `enabled` attribute |
| Get rect | the `frame` attribute: `x`, `y`, `width` and `height` in screen points, not rounded as XCUITest does |
| Get tag name | the native class (`className`), such as `UIButton`, where XCUITest reports `XCUIElementTypeButton` |
| Get property | the same as Get attribute |
| Is selected | the on/off state of a `UISwitch` (or a subclass such as React Native's switch); any other element fails with `unsupported operation`, because Detox reports no selection state (a custom accessibility value on the switch fails with `unknown error`) |

Send keys and clear first check that the element is a `UITextField` or `UITextView` (or a subclass of one), because Detox
taps the element before it finds out and that tap could trigger a button. Any other element fails with `invalid element state`
and is not tapped. The check costs two extra requests to the app.

Locator strategies: `id` and `accessibility id` (Detox `id`, i.e. `testID`), `name` (accessibility label) and `class name`
(native class, such as `UIButton`). Other strategies fail with `invalid selector`.

Finding inside another element returns its descendants at any depth (not the element itself). Detox matches a parent by its
locator, not by handle, so this works only when the parent's locator matches a single view; otherwise it fails with
`unsupported operation` rather than return the children of its look-alikes. A parent that is gone is `stale element reference`. As for every element, the check is made when the element is found: a look-alike
of the parent that appears later is not noticed.

Detox has no element handles, so an element id stands for "the Nth match of this matcher" and is re-matched on every command.
Consequently an element that disappears is reported as `stale element reference`, but another element that matches the
same locator can silently take its place, and the index shifts when the matches change. The implicit wait applies to
finding (polled every 200 ms). Detox failures map to W3C errors: no match, an index past the remaining matches, or a class the app does not have (so an implicit wait applies and `findElements` returns an empty list), to `no such element` / `stale element reference`,
a view that is not hittable to `element not interactable`, anything else to `unknown error`.

Take Element Screenshot returns a PNG of the element as base64, in pixels (the point size times the screen scale, as XCUITest does).
The app saves the file on the simulator, which shares the host's disk; the plugin reads and deletes it, but only if it is in the
app's data container (links are resolved first); any other path is refused and left alone. A refused or unreadable file, or one
Detox did not report, is an `unknown error`.

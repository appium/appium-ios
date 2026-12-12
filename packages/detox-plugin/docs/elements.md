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

Send keys and clear first check that the element takes text (it reports a `placeholder`, or its class name ends in `TextField`,
`TextView` or `TextInput`), because Detox taps the element before it finds out and that tap could trigger a button. Any other element fails
with `invalid element state` and is not tapped.

Locator strategies: `id` and `accessibility id` (Detox `id`, i.e. `testID`), `name` (accessibility label) and `class name`
(native class, such as `UIButton`). Other strategies fail with `invalid selector`. Finding inside another element fails with `unsupported operation`
(Detox can match a parent but not pin one).

Detox has no element handles, so an element id stands for "the Nth match of this matcher" and is re-matched on every command.
Consequently an element that disappears is reported as `stale element reference`, but another element that matches the
same locator can silently take its place, and the index shifts when the matches change. The implicit wait applies to
finding (polled every 200 ms). Detox failures map to W3C errors: no match, an index past the remaining matches, or a class the app does not have (so an implicit wait applies and `findElements` returns an empty list), to `no such element` / `stale element reference`,
a view that is not hittable to `element not interactable`, anything else to `unknown error`.

Element commands that are not mapped yet (`getElementRect`, `elementSelected`, `getName`, `getProperty`,
`getElementScreenshot`) fail with `unsupported operation` in `DETOX` instead of reaching XCUITest with a Detox element id.

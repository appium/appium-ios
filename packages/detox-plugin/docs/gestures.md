# Gestures

Element gestures of the [`DETOX` context](../README.md#usage), run by Detox through `mobile:` commands. They are named
`mobile: detox*` so they do not clash with the XCUITest driver's own `mobile: swipe`, `mobile: scroll` and so on, which keep
going to WebDriverAgent (see [W3C support](w3c-support.md)).

Every command takes the required `elementId` of an element found in the `DETOX` context (the element object or its id), and fails with
`invalid context` outside it. Invalid arguments fail with `invalid argument` before anything reaches the app. Detox failures
map to W3C errors as for other element commands: see [Elements](elements.md).

| Command | Arguments (**bold** ones are required) | Detox action |
|---|---|---|
| `mobile: detoxSwipe` | **`direction`** (`left`, `right`, `up`, `down`), `speed` (`fast` default, `slow`), `offset` (0-1, default `0.75`), `startX`, `startY` (0-1) | `swipe` |
| `mobile: detoxScroll` | **`pixels`**, `direction` (default `down`), `startX`, `startY` (0-1) | `scroll` |
| `mobile: detoxScrollTo` | **`edge`** (`left`, `right`, `top`, `bottom`), `startX`, `startY` (0-1) | `scrollTo` |
| `mobile: detoxLongPress` | `duration` (ms), `x` and `y` (a point in the element, given together) | `longPress` |
| `mobile: detoxMultiTap` | **`times`** (a positive integer; `2` is a double tap) | `multiTap` |
| `mobile: detoxPinch` | **`scale`** (above 0; below 1 zooms out), `speed` (`fast` default, `slow`), `angle` (radians, default `0`) | `pinch` |
| `mobile: detoxPinchWithAngle` | **`direction`** (`inward`, `outward`), `speed` (`slow` default, `fast`), `angle` (radians, default `0`) | `pinchWithAngle` |
| `mobile: detoxReplaceText` | **`text`** (may be empty) | `replaceText` |
| `mobile: detoxTapKey` | **`key`** (`return` or `backspace`) | `tapReturnKey`, `tapBackspaceKey` |
| `mobile: detoxTap` | **`x`**, **`y`** (a point in the element) | `tap` |
| `mobile: detoxLongPressAndDrag` | **`targetElementId`**, **`duration`** (ms), `startX`, `startY`, `endX`, `endY` (0-1, default the center), `speed` (`fast` default, `slow`), `holdDuration` (ms, default `1000`) | `longPress` with a target |
| `mobile: detoxAdjustSlider` | **`position`** (0-1) | `adjustSliderToPosition` |
| `mobile: detoxSetPickerColumn` | **`column`** (from 0), **`value`** (the title shown in the wheel) | `setColumnToValue` |
| `mobile: detoxSetDatePicker` | **`date`** (a real calendar date in ISO 8601 with seconds and a zone, such as `2026-12-24T09:30:00Z` or `…+02:00`) | `setDatePickerDate` |

Plain taps are Element Click. `detoxReplaceText` replaces the whole text directly instead of typing it (Detox may tap an unfocused field to focus it). `detoxTap`'s `x` and `y` are a point in the element's own coordinates, not fractions. In
`detoxLongPressAndDrag`, `startX`, `startY`, `endX` and `endY` are fractions (0-1) of the dragged and the target element.
`detoxLongPressAndDrag` accepts any element returned by `find_elements` as the target, including the second match of a locator. `detoxAdjustSlider` needs a `UISlider`, `detoxSetPickerColumn` a `UIPickerView` and
`detoxSetDatePicker` a `UIDatePicker` and `detoxReplaceText` and `detoxTapKey` a text input (Detox may tap it to focus it first); another view fails with `invalid element state`, and a column, value or date the picker rejects
with `invalid argument`.

`pixels` may be 0 (a no-op) or negative (Detox then scrolls the opposite way). `offset` and the start points are fractions of the element's size, as in Detox. `scroll` and `scrollTo` are meant for scroll
views (tables, collection views, `ScrollView`); the examples here were run against a `UITableView`.

## Example

```python
table = driver.find_element(AppiumBy.CLASS_NAME, 'UITableView')
driver.execute_script('mobile: detoxScroll', {'elementId': table, 'pixels': 300, 'direction': 'down'})
driver.execute_script('mobile: detoxScrollTo', {'elementId': table, 'edge': 'top'})
driver.execute_script('mobile: detoxSwipe', {'elementId': table, 'direction': 'left', 'speed': 'slow', 'offset': 0.5})
driver.execute_script('mobile: detoxMultiTap', {'elementId': table, 'times': 2})

slider = driver.find_element(AppiumBy.CLASS_NAME, 'UISlider')
driver.execute_script('mobile: detoxAdjustSlider', {'elementId': slider, 'position': 0.25})

picker = driver.find_element(AppiumBy.CLASS_NAME, 'UIPickerView')
driver.execute_script('mobile: detoxSetPickerColumn', {'elementId': picker, 'column': 0, 'value': '100'})

date = driver.find_element(AppiumBy.CLASS_NAME, 'UIDatePicker')
driver.execute_script('mobile: detoxSetDatePicker', {'elementId': date, 'date': '2026-12-24T09:30:00Z'})
```

Detox synchronizes with the app around each action, so a sleep between gestures should not be needed.

## W3C Actions on an element

A tap or long press that starts on an element is translated to Detox: one touch (or mouse) pointer, `pointerMove` with `origin`
set to the element, `pointerDown`, an optional `pause`, `pointerUp`. A source that only pauses, such as the key source that
Selenium's `ActionChains` sends along, is ignored. The `x` and `y` of the move are offsets from the element's center, as in W3C
(the plugin reads the element's size first, so the point is computed from its size at that moment, and costs one more request).

A press of 500 ms (iOS's long-press time) or more is a long press for the length of the pause, a shorter one is a tap: Detox cannot hold
a tap. Pauses before the press, the move's `duration` and pauses after the release are waited for. No press or wait may
add up to more than 30 s; `mobile: detoxLongPress` and `mobile: detoxLongPressAndDrag` take at most 30 s too.

```python
from selenium.webdriver import ActionChains

ActionChains(driver).click(button).perform()
ActionChains(driver).click_and_hold(button).pause(1).release().perform()
```

### Coordinates

Actions with `origin: 'viewport'` are not translated: they go to WebDriverAgent, which Detox does not synchronize with. Get Element
Rect in `DETOX` is in the same screen points as the viewport (checked in portrait), so the coordinates of an element are its rect:

```python
rect = button.rect
x, y = rect['x'] + rect['width'] / 2, rect['y'] + rect['height'] / 2
# pointerMove with origin 'viewport' to (x, y), then pointerDown and pointerUp
```

## Not covered

Other W3C Actions that start on an element (a drag, several pointers, a key source or a double tap) fail with `unsupported operation`;
use the gestures above. Actions without an element origin keep going to WebDriverAgent.

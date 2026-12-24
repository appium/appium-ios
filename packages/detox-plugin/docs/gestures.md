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

In `DETOX`, a `pointerMove` whose `origin` is an element is rewritten to viewport coordinates: the center of the part of the element that is
on the screen, rounded down as in the W3C in-view center point (from Get Element Rect and the window size, read once per call), plus the `x` and `y` offset.
An element entirely off the screen fails with `move target out of bounds`; another view that covers the element, such as a tab bar,
is not taken into account. WebDriverAgent then performs the actions
as usual, so everything it supports works: taps, long presses, drags, several pointers, pauses. Actions without an element origin
are not touched.

```python
from selenium.webdriver import ActionChains

ActionChains(driver).click_and_hold(button).pause(0.1).release().perform()
```

These actions run in WebDriverAgent, which Detox does not synchronize with, and the position is read before they start, so an
element that moves meanwhile is missed. For a gesture that Detox waits for, use the commands above. WebDriverAgent can miss an
instantaneous tap on some controls (a `UISwitch`): add a short pause (100 ms) between `pointerDown` and `pointerUp`, or use Element
Click or `mobile: detoxTap`.

Get Element Rect in `DETOX` is in the same screen points as the viewport (checked in portrait and landscape), so you can also compute viewport
coordinates yourself:

```python
rect = button.rect
x, y = rect['x'] + rect['width'] / 2, rect['y'] + rect['height'] / 2
```

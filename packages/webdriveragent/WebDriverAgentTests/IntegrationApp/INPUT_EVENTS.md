# Inspect W3C touch actions

Open **Touch Event Recorder** (`input-events`) or **Gesture Timing**
(`gesture-timing`) below Coordinate Probe in the iOS IntegrationApp.
Both use the same accessibility identifiers and report structure as
[Android ApiDemos](https://github.com/appium/appium-android/blob/main/packages/android-apidemos/docs/input-events.md).

1. Tap **Reset** (`input_reset`) and read the `event_history` static text's
   `label` as JSON. Save its `revision`.
2. Send W3C touch actions relative to the center of `input_pad`. Use
   `input_check` to test toggles and `input_hold` to test long presses.
3. Tap **Read** (`input_read`) and wait for a higher revision before checking
   the report. Read and Reset stay outside the recorded area. Read preserves
   the history. Reset clears it and publishes a fresh snapshot.

Compare `clicks`, `lastClicked`, `longClicks` and `doubleTaps` with `events`.
The report keeps the newest 128 complete events within a 98,000-byte event
budget. `eventCount` includes discarded events. `activePointers` counts
remaining touches and `lastDurationMs` measures the last completed gesture.

## UIKit conventions

- Coordinates are window points. Times are milliseconds since system startup.
- Each new touch takes the lowest free ID, starting at zero. IDs stay stable
  until lift and can then be reused. Simultaneous beginnings and endings
  produce separate DOWN/UP entries with the same timestamp. Ordering within
  a UIKit touch set is unspecified. Use `actionIndex` to identify the changed
  pointer. MOVE reports all active pointers once per move callback.
- `toolType`, `source` and `buttonState` use UITouch.type, UIEvent.type and
  UIEvent.buttonMask. `pressure` is force and `size` is majorRadius in points.
  These values can be zero on a simulator.

## Gesture Timing

Tap `input_shift` to move `input_target` between the left and right edges.
Drag `input_scroll` inside `input_viewport` to compare a scroll with a click.
On compact screens, drag outside the pad to scroll the outer controls.
Reset restores both scroll positions and the target position. It preserves
`input_busy` (a 100 ms clock on the pad that updates
without animation, including during scrolling) and `input_load` (a 0, 120 or
350 ms main-thread delay in the Check callback). Opening a new screen
starts a fresh session.

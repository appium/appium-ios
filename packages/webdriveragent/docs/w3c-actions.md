# W3C actions on iOS

Send actions to `POST /session/:sessionId/actions`. When `GET /status` reports
`supportsW3CActionTicks: true`, clients should preserve every tick, including
zero-duration pauses.

If you use a preinstalled or remote WDA, upgrade the XCUITest driver to
a version that preserves these pauses before updating WDA. Older drivers
can shift a later tap onto the same tick as another finger's press.

WDA waits for trailing pauses after dispatch. A pause-only request waits
without sending events. WDA rejects trailing waits over 300 seconds before
dispatching any input.

## Timing a gesture

Each source contributes one action per [WebDriver tick](https://www.w3.org/TR/webdriver2/#dispatching-actions).
The longest pause or move sets the tick duration. An omitted move duration
inherits the tick. An explicit zero moves immediately. A `none` source can
supply pauses without adding a finger.

A keyboard can repeat a key before releasing it. For example, two
`keyDown` actions for `a` followed by one `keyUp` type `aa`.

Send text and pointer gestures in separate requests, even when their
ticks do not overlap. For example, tap a field in one request and type
in the next. Adding a pause between them in a single request does not
prevent XCTest from silently dropping one input. WDA returns
`invalid argument` before dispatch if a request produces both text
and pointer paths. Repeats and keys requiring separate XCTest records (such as
Shift and arrow keys) also require an independent keyboard sequence.
A source that only pauses can still supply timing for another source.

WDA treats a `pointerCancel` and the preceding pointer item as two
zero-duration pauses. Both ticks stay in the sequence. A cancelled move
does not extend the tick for other fingers.

This request schedules a 100 ms press, a 100 ms gap after the lift and
another tap at the same position. In the third tick, the finger pauses
for zero milliseconds, but the clock source delays the lift by 100 ms.

```json
{
  "actions": [
    {
      "type": "pointer",
      "id": "finger",
      "parameters": {"pointerType": "touch"},
      "actions": [
        {"type": "pointerMove", "origin": "viewport", "x": 100, "y": 200, "duration": 0},
        {"type": "pointerDown", "button": 0},
        {"type": "pause", "duration": 0},
        {"type": "pointerUp", "button": 0},
        {"type": "pause", "duration": 100},
        {"type": "pointerDown", "button": 0},
        {"type": "pointerUp", "button": 0}
      ]
    },
    {
      "type": "none",
      "id": "clock",
      "actions": [
        {"type": "pause"},
        {"type": "pause"},
        {"type": "pause", "duration": 100}
      ]
    }
  ]
}
```

## Input ranges

| Input | Accepted values |
| --- | --- |
| Pause or move duration | Whole milliseconds from 0 to 9,007,199,254,740,991. The smallest positive value is 1 ms. |
| Press duration and gap between independent taps | Zero is allowed. Keep down and up in separate ticks even at equal timestamps. |
| Move coordinates | Finite numbers. A pointer-relative offset may be negative. |
| Button | Non-negative safe integer. Use 0 for a primary touch. |
| Pressure | 0 through 1. WDA treats `null` as omitted. |
| Width and height | Finite numbers greater than or equal to 0. |
| Tangential pressure | −1 through 1. |
| Tilt X and Y, twist | Integer degrees. Tilt ranges from −90 to 90 and twist from 0 to 359. |
| Altitude and azimuth | Radians. Altitude ranges from 0 to π/2 and azimuth from 0 to 2π. |

For touch input, WDA validates `pressure` on the first `pointerDown` but
starts an ordinary contact at that tick, even after a pause. Only a later
`pointerDown` with `pressure` while that finger is still down requests a
force change. This requires XCTest pressure support. Zero releases the
force without lifting the finger.

WDA validates pointer properties before sending touches. Validation does
not emulate pen hardware or enable pressure interaction on unsupported
devices. WDA limits trailing waits, total idle time around repeated tap
groups and total pauses per key source to 300,000 ms each.

## Repeated taps

WDA validates every action before dispatch. It can resolve later element
moves again at their move ticks only when the entire pointer sequence
consists of complete, stationary taps or holds. A drag, a force change or a
move after a source's final lift disables this behavior for the whole request.
In that case WDA uses the coordinates resolved before playback.

When a later tap needs a fresh lookup, an earlier tap may already have
changed the UI. If the target disappeared, WDA reports a stale element
reference and stops without replaying earlier taps.

Up to ten instantaneous taps with the same timestamp and one or two
synchronized fingers can share an XCTest record unless a later move needs
a fresh element lookup. WDA spaces their presses and lifts 1 ms apart.

For separate records, WDA waits the full requested gap after XCTest reports
completion. This adds dispatch latency and can prevent double-tap recognition.

### Displays and rotation

WDA validates the sequence before the first press. For repeated groups it
checks orientation before dispatch. A move to an element stores its position
in viewport points. Later taps without a move keep that position across
rotation, even if the element moves. Pointer offsets use the viewport axes.
A new element move looks up the element again.

If a lookup overlaps a rotation, WDA discards the screen point and window
anchor. It retries an unstable, unsent record once before stopping the command.
During playback WDA cannot retarget a recorded touch. UIKit can change the
reported coordinates or cancel a touch when the screen rotates.

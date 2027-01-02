# W3C actions on iOS

Send actions to `POST /session/:sessionId/actions`. When `GET /status` reports
`supportsW3CActionTicks: true`, clients should preserve every tick, including
zero-duration pauses. This flag describes tick handling. Recap availability
depends on the device, display, request and APIs present at runtime.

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

## Mouse input

For direct WDA requests, set `parameters.pointerType` to `touch` for a finger.
For mouse input, set it to `mouse` or omit it to use the
[WebDriver default](https://www.w3.org/TR/webdriver2/#dfn-default-pointer-parameters).
An upstream driver may convert mouse actions to touch before sending them to WDA.

On devices where XCTest reports pointer interaction support, WDA builds
a native mouse path. A move before a press hovers, a move while pressed
drags, and a move after release hovers again. Use an initial `pointerMove`
to position the cursor. Viewport, element and pointer origins use the same
coordinates as touch. A first pointer-relative move starts at the viewport
origin. For example, this sequence drags 80 points to the right.

```json
{
  "actions": [
    {
      "type": "pointer",
      "id": "mouse",
      "parameters": {"pointerType": "mouse"},
      "actions": [
        {"type": "pointerMove", "x": 100, "y": 200, "duration": 0},
        {"type": "pointerDown", "button": 0},
        {"type": "pointerMove", "origin": "pointer", "x": 80, "y": 0, "duration": 300},
        {"type": "pointerUp", "button": 0}
      ]
    }
  ]
}
```

- Use one active mouse source and one button at a time. Buttons 0, 1 and 2
  select primary, middle and secondary respectively. An omitted button means
  primary. Release the button in the same request.
- WDA starts a drag at least 1 ms after pressing a button or finishing a
  previous drag. Sharing a timestamp can make XCTest wait the entire drag
  duration before it starts. This gap applies only to drags. WDA keeps
  the scheduled end time when possible. XCTest requires a minimum move
  duration of 2 ms, so very short moves can delay later mouse events.
  Other sources keep their original tick times.
- For a one-way hover after touch, first position the pointer with a
  zero-duration move, then send a timed move in the same request. For
  example, omit both button actions in the drag example above. WDA adds
  intermediate points along the line at up to 30 samples per second,
  capped at 60 per move. Each sample ends at its planned time and uses
  a 15 ms XCTest move. The initial position, stationary moves and moves
  shorter than 67 ms use a single move. iPadOS may suppress the first
  events after touch, especially on short paths.
- For a standalone hover, XCTest can skip a leading pause. When XCTest
  allows event offsets to be adjusted, WDA waits for the requested start
  tick and sends a path starting at zero. Leading and trailing waits
  outside XCTest are limited to 300 seconds combined. If the interface
  rotated during the wait, WDA resolves the coordinates again before
  dispatch. A second rotation during that lookup stops the command.
  Rotation **during playback** can rescale the remaining path. To target
  the new layout, start another request after rotation finishes.
- For hover alone, WDA limits XCTest's implicit confirmation interval to
  100 ms when the runtime supports it. Older runtimes may wait several
  seconds after the move. WDA never retries a failed dispatch.
- A device without pointer interaction support, such as an iPhone SE, returns
  `unsupported operation` before dispatch. Pause-only sources still work.
- Apps that distinguish mouse clicks from touches can receive
  [indirect pointer events](https://developer.apple.com/documentation/bundleresources/information-property-list/uiapplicationsupportsindirectinputevents).
  These actions do not emulate a pen or a wheel.

## Pen input on iPad

Send `parameters.pointerType: "pen"` directly to WDA. Check whether your driver
preserves the pointer type. A driver that rewrites it to `touch` will send a finger.
WDA supports one active pen on the main display of an iPad running iPadOS 17
or later when the required Recap and IOKit APIs are present.

```json
{
  "actions": [
    {
      "type": "pointer",
      "id": "stylus",
      "parameters": {"pointerType": "pen"},
      "actions": [
        {"type": "pointerMove", "origin": "viewport", "x": 100, "y": 200, "duration": 0},
        {"type": "pointerDown", "button": 0, "altitudeAngle": 0.7, "azimuthAngle": 1.1},
        {"type": "pause", "duration": 100},
        {"type": "pointerMove", "origin": "pointer", "x": 100, "y": 0, "duration": 300, "tiltX": 0, "tiltY": 45},
        {"type": "pointerUp", "button": 0}
      ]
    }
  ]
}
```

- Start with a move to position the tip. Moves while lifted set the position
  without sending hover events. Press and release button 0 in the same
  request. A request can contain multiple strokes and idle sources for timing.
- UIKit receives [Pencil touches](https://developer.apple.com/documentation/uikit/uitouch/touchtype/pencil).
  Set angles on the press or during a stroke. WDA converts
  [tilt to polar angles](https://www.w3.org/TR/pointerevents3/#converting-between-tiltx-tilty-and-altitudeangle-azimuthangle).
  Explicit polar angles take precedence. Azimuth is relative to the app’s
  current interface orientation at recording time. A new stroke starts upright by
  default. WDA maps `twist` to roll where UIKit exposes it.
- WDA writes pressure to the recording. UIKit reported zero force on both
  the iPad mini and Simulator tested. Width, height and tangential pressure
  are validated only.
- WDA samples a move in contact at 60 Hz, with at least one sample even for
  an instant move. UIKit can coalesce moves. WDA limits the request to
  300 seconds and 4096 samples including presses and lifts.
- Hover-only requests, other buttons, mixed active sources, unsupported
  devices and incompatible recording APIs return `unsupported operation`.
  WDA never substitutes a finger or retries a failed dispatch.

## Input ranges

| Input | Accepted values |
| --- | --- |
| Pause or move duration | Whole milliseconds from 0 to 9,007,199,254,740,991. The smallest positive value is 1 ms. |
| Press duration and gap between independent taps | Zero is allowed. Keep down and up in separate ticks even at equal timestamps. |
| Move coordinates | Finite numbers. A pointer-relative offset may be negative. |
| Button | Non-negative safe integer. Use 0 for a primary touch or pen tip. Mouse buttons support 0, 1 and 2. |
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

## How WDA chooses a touch path

On iOS and iPadOS 17.0 or later WDA prefers a Recap stream for explicit
stationary touches on the main display. This includes single taps, long
presses, simultaneous touches, staggered touches and rapid repeated taps.
XCTest plays the stream as one record, avoiding an extra round trip between
taps. A group starts with the first press and ends with the last lift.

| Gesture | Conditions for one stream |
| --- | --- |
| Single group | 1–5 fingers at distinct active positions. The last lift must occur within 5,000 ms of the record start. |
| Repeated groups | Each planning batch contains at most 10 groups, 1–5 fingers per group. Each group lasts at most 2,000 ms. From the last lift to the next press the gap is 0–1,000 ms. The first press to final lift spans at most 5,000 ms. |
| Staggered presses or lifts across repeated groups | All fingers press before the first lift in each group. Synchronized and staggered groups use separate batches. A later element lookup starts a new record. |
| Overlapping contacts | With 3–5 fingers, up to 10 contacts in a single group if later fingers lift first. A tick containing both a press and a lift uses ordinary paths. |
| Earlier finger lifts first | 2–5 fingers, each pressing once per group, all before the first lift. WDA preserves each active contact ID until lift. It resets the mapping after the last lift. |
| One finger held while a second taps | 1–10 taps strictly inside one hold ending within 300,000 ms of record start. Leave at least 1 ms after the first press, between taps and before the final lift. A tap itself may last 0 ms. |

WDA can join multiple planning batches on one Recap timeline within a
single Actions command. Each contact must have one viewport move (the
default when `origin` is omitted). The initial wait and each gap between
groups must be at most 250 ms. Two cases can share a timeline.

- For short taps, all fingers in a group press together and lift together
  after 1–250 ms. Each batch ends with all fingers up.
- For repeated groups with a multi-finger hold longer than 250 ms, each
  contact must have a positive duration. WDA can join up to 512 contacts
  over 90,000 ms when releases do not require indexed lifts.

WDA preserves the original tick offsets across
boundaries and checks the orientation before sending the complete stream.
Use a stable layout. Longer recordings take more memory and preparation
time, and WDA cannot retarget them during playback.

These are WDA scheduling limits. A sequence that exceeds a batching limit
can still run as separate records. WDA tries Recap independently for each
eligible group if composing the batch fails. Drags, force presses, implicit
touches and keyboard input use ordinary XCTest paths. Send active keyboard
and pointer input in separate commands.
Held touches do not persist across requests.

### Timing and fallback

WDA checks the private APIs before playback. Missing methods, incompatible
event layouts or a failed recording cause WDA to use the original XCTest
paths when a stream cannot be prepared. WDA returns playback errors without
retrying because a failed dispatch may already have delivered touches.

On the ordinary path, up to ten instantaneous one- or two-finger taps with
the same finger count and timestamp can share a record. All fingers in a
tap must press and lift together. WDA spaces consecutive edges 1 ms apart
to preserve order. UIKit can still report identical timestamps. With two
or three fingers starting together, WDA orders fallback paths by release
time to keep held contacts in place. Ordinary paths can still swap IDs,
move a held finger or introduce an extra touch.

Separate records wait the full requested gap after XCTest reports completion.
On an iPhone SE (2nd generation) running iOS 27.2, completion took about
200 ms after lift. A 100 ms gap can therefore take 300 ms or more and may
prevent double-tap recognition. Gesture recognition near the long-press threshold also varies.
For synchronized holds longer than 250 ms, WDA requests a stationary sample
30 ms before lift when Recap supports it.

### Displays and rotation

The same checks apply on an iPhone, iPhone Duo and iPad, including Simulator.
On a Duo, the active main display can change with the hinge angle. WDA scales
the recording to the selected panel's portrait size. A selected non-main
display uses the ordinary path. See [multiple displays](multiple-displays.md)
and [hinge angle](hinge-angle.md).

WDA validates the sequence before the first press. For repeated groups it
checks orientation before dispatch. A move to an element stores its position
in viewport points. Later taps without a move keep that position across
rotation, even if the element moves. Pointer offsets use the viewport axes.
A new element move looks up the element again.

If a lookup overlaps a rotation, WDA discards the screen point and window
anchor. It retries an unstable, unsent record once before stopping the command.
During playback WDA cannot retarget a recorded touch. UIKit can change the
reported coordinates or cancel a touch when the screen rotates.

## Private APIs used by WDA

[FBW3CTouchStream.m](../WebDriverAgentLib/Utilities/FBW3CTouchStream.m)
loads Apple's private `Recap.framework` dynamically and checks the following
APIs. Their presence can vary across OS and XCTest builds.

- `RCPSyntheticEventStream` provides `eventStreamWithEventActions:`,
  `screenSize`, `advanceTime:` and `dataRepresentation`. The held-finger path
  and pen strokes also require `touchDown:` and `liftUp:`.
- Grouped touches use `touchDownAtPoints:touchCount:` and
  `liftUpAtPoints:touchCount:`. The stationary sample uses
  `moveToPoints:touchCount:duration:` when present.
- Indexed lifts require `liftUpActivePointsByIndex:`, `events` and `hidEvent`.
  Recap can renumber remaining contacts. WDA checks the digitizer layout and
  corrects IDs in the local recording before serialization using IOKit's
  `IOHIDEventGetChildren`, `IOHIDEventGetType`, `IOHIDEventGetIntegerValue`
  and `IOHIDEventSetIntegerValue`.
- [Pen strokes](../WebDriverAgentLib/Utilities/FBW3CPen.m) require
  `moveToPoints:touchCount:duration:`, `events` and `hidEvent`. WDA checks
  each single-contact event and replaces its finger with a stylus before
  serialization. This also uses `IOHIDEventGetFloatValue`, `IOHIDEventGetTimeStamp`,
  `IOHIDEventCreateDigitizerStylusEventWithPolarOrientation`,
  `IOHIDEventRemoveEvent` and `IOHIDEventAppendEvent`.
- XCTest wraps the recording with `initForEventStream:frame:speed:` and
  `initWithName:displayID:interfaceOrientation:`. The test runner plays it
  through `_XCT_synthesizeEvent:implicitConfirmationInterval:completion:`.

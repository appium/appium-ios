# W3C actions in Safari

The `perform_actions` and `release_actions` atoms run
[W3C actions](https://w3c.github.io/webdriver/#actions) inside the web page, as an alternative to
driving the screen natively.

```ts
await remoteDebugger.executeAtom('perform_actions', [actions], frames);
await remoteDebugger.executeAtom('release_actions', [], frames);
```

`actions` is the `actions` array of a Perform Actions request, with `{ELEMENT}` handles as element
origins. Coordinates are relative to the viewport of the current browsing context.

`executeAtom` gives up with a script timeout error if the actions take 60 s, and 100 ms per tick,
longer than the durations of their ticks, e.g. because Safari got suspended. It never waits longer
than an hour, even for actions which take longer: the page goes on running them.

## Supported input

| Source    | Actions                                                                |
| --------- | ---------------------------------------------------------------------- |
| `none`    | `pause`                                                                |
| `key`     | `keyDown`, `keyUp`, `pause`                                            |
| `pointer` | `pointerDown`, `pointerUp`, `pointerMove`, `pointerCancel`, `pause`    |
| `wheel`   | `scroll`, `pause`                                                      |

- `pointerType` is `mouse` (default), `touch` or `pen`. A pen behaves as touch. Several touch or pen
  sources act as several fingers.
- `pointerMove` takes the `viewport`, `pointer` or element origin, `scroll` the `viewport` or element
  origin.
- The optional pointer properties, such as `pressure` or `tiltX`, are set on the pointer events.
  Values outside their W3C ranges are an `invalid argument`.
- `keyDown`/`keyUp` take one character, including the WebDriver special keys. Keys go to the focused
  element, also in shadow roots and same-origin frames. Only text fields and editors are written into.
- Pressed keys and buttons and pointer positions are kept between calls, until `release_actions`
  (which releases what is still pressed) or a navigation.

## What is emulated

The events are synthetic, so the atoms also do what Safari would do for real input:

- Hit testing, also in open shadow roots and same-origin frames.
- Pointer, mouse, touch, wheel, keyboard and input events.
- Focus, also into and out of frames, and clicks with their activation behaviour (links, checkboxes,
  submit buttons).
  `dblclick`, `contextmenu` and `auxclick` are fired too.
- Typing and deleting in the focused field, and form submission by ENTER from an `<input>`, which
  clicks the default button or validates the form, as with the `type` atom.
- A tap for a touch which barely moves. A longer drag cancels the pointer and scrolls, unless the
  page prevents it or `touch-action` forbids it.
- Scrolling by `wheel`, chained to outer scroll containers. Scroll snapping is off during a swipe or
  a wheel, and applies to the nearest snap point when it ends.

## Limitations

General:

- `isTrusted` is false on all events, so pages can tell them apart and APIs which require trusted
  events do not work.
- `:hover` and `:active` styles do not apply.
- The content of cross-origin frames and of closed shadow roots is not reached: the frame or the
  shadow host gets the events.
- Before iOS 17, text typed into a `contenteditable` editor inside a shadow root comes out
  backwards.
- In such an editor, keys next to `contenteditable="false"` content may not edit it, e.g. BACKSPACE
  after a mention chip does nothing.
- A click which comes more than about a second into a sequence may not open a window. On an iOS 27.3
  simulator `window.open` worked after a pause of 900 ms, but not after a pointer move of 1.5 s.
- If the page is left while there is input to dispatch, the call fails with `unknown error`.
- The page does not get a turn of the event loop after every tick: only after one with a duration, a
  pointer release, and the release of ENTER or of a key before pointer or wheel input. The release of
  SPACE also does, except in a text field or editor which did not cancel the key.

Pointer and wheel:

- A long press still ends with a `click`.
- No pinch zoom, momentum scrolling, HTML drag and drop, text selection by dragging or double click,
  or dragging of native sliders.
- Native pickers and context menus do not open.
- The caret does not go where a field is pressed: focusing it puts the caret at the end, and pressing
  it again leaves the caret. In a `contenteditable` editor, a press puts the caret at the end of the
  pressed element.
- Several fingers only fire their events: they do not click or zoom.
- `setPointerCapture` throws `NotFoundError`.
- In a `designMode` frame, a tap below the content does not focus it.

Keys:

- CONTROL and META shortcuts, such as select all or paste, do nothing.
- TAB does not move the focus, and ENTER/SPACE do not activate buttons and links, except that ENTER
  clicks a focused `<input>` which submits.
- Keys do not scroll the page.
- `email` and `number` inputs have no caret: Backspace deletes from the end, while Delete, arrows,
  Home and End do nothing.
- A `number` input only holds the complete part of what was typed, e.g. `1` after `1.`, and is empty
  while the text is no number, such as `-` or `1,000`. Such text is remembered until
  `releaseActions`, even if the page or Element Clear empties the field.
- Right-hand modifiers and numpad navigation keys (U+E050 to U+E05D) report the `code` and `location`
  of their left or main keys, and U+E001, U+E002, U+E005 and U+E040 the `key` `Unidentified`.
- Backspace after a character outside the Basic Multilingual Plane, such as most emoji, deletes only
  half of it.

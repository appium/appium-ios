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
- `keyDown`/`keyUp` take one character, including the WebDriver special keys. Keys go to the focused
  element, also in shadow roots and same-origin frames.
- Pressed keys and buttons and pointer positions are kept between calls, until `release_actions`
  (which releases what is still pressed) or a navigation.

## What is emulated

The events are synthetic, so the atoms also do what Safari would do for real input:

- Hit testing, also in open shadow roots and same-origin frames.
- Pointer, mouse, touch, wheel, keyboard and input events.
- Focus, and clicks with their activation behaviour (links, checkboxes, submit buttons).
  `dblclick`, `contextmenu` and `auxclick` are fired too.
- Typing and deleting in the focused field, and form submission by ENTER.
- A tap for a touch which barely moves. A longer drag cancels the pointer and scrolls, unless the
  page prevents it or `touch-action` forbids it.
- Scrolling by `wheel`, chained to outer scroll containers.

## Limitations

General:

- `isTrusted` is false on all events, so pages can tell them apart and APIs which require trusted
  events do not work.
- `:hover` and `:active` styles do not apply.
- The content of cross-origin frames and of closed shadow roots is not reached: the frame or the
  shadow host gets the events.
- User activation may expire during a long sequence. On an iOS 27.3 simulator it was still there
  after a 2 s pointer move, but not after a 7 s one.
- If the page is left while there is input to dispatch, the call fails with `unknown error`.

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
- TAB does not move the focus, and ENTER/SPACE do not activate buttons and links.
- Keys do not scroll the page.
- ENTER submits a form without validating it or clicking its default button.
- `email` and `number` inputs have no caret: Backspace deletes from the end, while Delete, arrows,
  Home and End do nothing.
- Backspace after a character outside the Basic Multilingual Plane, such as most emoji, deletes only
  half of it.

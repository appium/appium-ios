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

Locator strategies: `id` and `accessibility id` (Detox `id`, i.e. `testID`), `name` (accessibility label), `class name`
(native class, such as `UIButton`), `-detox predicate` and `xpath` (see below). Other strategies fail with `invalid selector`.

### Predicate

`-detox predicate` takes a subset of the NSPredicate syntax of `-ios predicate string` that Detox can match. It is
lighter than XPath: Detox does the matching and the page source is not read. The strategy is
`-detox predicate`: a client has to send that name as it is (the Python client takes it as a string).

```text
type == 'UIButton' AND label BEGINSWITH[c] 'save'
id IN {'login', 'signup'} OR NOT (label CONTAINS 'beta')
traits CONTAINS 'button' AND text MATCHES '[0-9]+/[0-9]+'
```

| Attribute | Detox matcher | Operators |
|---|---|---|
| `id` (or `identifier`) | `accessibilityIdentifier`, the `testID` | all |
| `label` | `accessibilityLabel` | all |
| `text` | the text of a `UILabel`, `UITextField` or `UITextView` (and React Native text) | all |
| `value` | `accessibilityValue` | `==`, `!=`, `IN` |
| `type` | the native class, subclasses match (`UIButton`, not `XCUIElementTypeButton`) | `==`, `!=`, `IN` |
| `traits` | an accessibility trait that Detox knows (`button`, `staticText`, `selected`, ...) | `CONTAINS` |

The operators are `==` (or `=`), `!=` (or `<>`), `CONTAINS`, `BEGINSWITH`, `ENDSWITH`, `LIKE` (`*` and `?` wildcards),
`MATCHES` (a regular expression for the whole value) and `IN {'a', 'b'}`. Each accepts `[c]` for a case-insensitive
comparison (not for `value`, `type` and `traits`). Combine with `AND`/`&&`, `OR`/`||`, `NOT`/`!` and parentheses, which can be
nested 64 levels. Quote a literal with `'` or `"`; escapes are `\\`, `\'`, `\"`, `\n`, `\r`, `\t`, `\xHH` and `\uHHHH`.
The left side is an attribute and the right side a literal. Anything else (`name`, numbers, `SELF`, `%@`, `[d]`) fails with
`invalid selector` and the position of the problem.

The string operators are sent to Detox as an anchored regular expression for the whole value, in which `.` takes a new line.
A `MATCHES` pattern is checked as a JavaScript regular expression (otherwise `invalid selector`), but Detox reads it
with ICU, and the two differ. `(?i)` and `a++` are rejected here though ICU has them (use `[c]` for case-insensitive). Some are accepted here but invalid in ICU, such as a literal brace
(`Total: }`, `{name}.*`), `[^]` or an inner `[` that ICU cannot read as a nested class (`[[]draft[]].*`, while `[[:digit:]]+` is fine): the pattern then matches nothing, and everything under `NOT`. Escape the brace or the bracket. In `LIKE` a backslash makes the next character itself (`'a\\*b'`).
A value that is not set (a view with no label) matches `!=` and `NOT`, as in NSPredicate, with two exceptions of Detox.
`!=` and `NOT` on `text`, in whatever form, only find the text views that have another text, because Detox adds the text types to the matcher. In a
React Native app, `label` matches a view only if no React Native text inside it matches too, so `!=` and `NOT` on `label`
leave out a view that contains a text with another label than the one named (read from Detox's source, not run; `id == 'toolbar' AND label != 'Save'` finds
nothing when the toolbar has a "Cancel" text). A `type` that the app does not have fails the find with no element. Detox leaves such a branch out of an `OR` or `IN`, and
the plugin keeps it from stopping the app, so there it does not match: `type != 'Nope' OR id == 'b'` finds only `b`.
`NOT` is applied to the parts (`NOT type IN {'Nope', 'Other'}` is `type != 'Nope' AND type != 'Other'`, and the class fails the find as it does alone), so an `AND` becomes an `OR`
under `NOT` and drops the class: `NOT (type == 'Nope' AND id == 'a')` finds the views whose id is not `a`. As for the other strategies, searching inside an element needs a parent
that is the only view its matcher finds.

Finding inside another element returns its descendants at any depth (not the element itself). Detox matches a parent by its
locator, not by handle, so this works only when the parent's locator matches a single view; otherwise it fails with
`unsupported operation` rather than return the children of its look-alikes. A parent that is gone is `stale element reference`. As for every element, the check is made when the element is found: a look-alike
of the parent that appears later is not noticed.

### XPath

Detox has no XPath, so the plugin takes Detox's view hierarchy (the page source), evaluates the expression on it (XPath 3.1, with
[fontoxpath](https://github.com/FontoXML/fontoxpath)) and finds the Detox element for each selected view. The expression must
select elements, and no more of them than the screen has views. The expression runs in a child process with a time limit of 10 seconds and a heap limit of 256 MB, so that one that takes too long or too much memory, or is too deeply nested, is stopped and fails with `invalid selector` and does not harm the Appium server. The process stays up between expressions and starts anew after one is stopped.

Detox's own XML is not well-formed (Swift types such as `Hosting<A, B>` as names, values that are not escaped), so the plugin
reads it by its layout and writes well-formed XML again: that is the page source, and the document XPath runs on. There is no space between the elements, so a parser that reads the page source finds the same nodes. A character that XML 1.0 forbids (a form feed, say) becomes U+FFFD there. A name has every character
other than letters, digits, `_`, `.` and `-` replaced by `_` (`Hosting_A__B_`), and `@class` keeps the original text. Values are
as the app has them, new lines included. A value is told from the next attribute by the layout alone: where Detox puts
the indentation, a quote followed by the end of the tag and a new line ends the value, and so does a quote followed by one of the
attributes Detox writes that comes later in its order. Text that imitates exactly that (`" />`, a new line, the indentation of a
view and `<`, or ` tag="x"`) is cut short, and can make up a view or an attribute.

The attributes are the ones Detox writes: `class`, `id` (the `testID`), `label`, `value`, `text`, `tag`, `x`, `y`, `width`,
`height`, `alpha`, `visibility` and `focused`. An attribute with an empty value is left out, and `text` is only written for
`UILabel` and `UITextView` (not for a `UITextField` or a React Native text, although Get Text works on them). The frame is in
whole points and relative to the superview. `visibility` only says that the view is not hidden: Detox's
`visible`, `hittable` and `enabled` are not in the XML. Names differ from Get Attribute's: `class` is `className`, `id` is
`identifier`, and `x`, `y`, `width`, `height` are `elementFrame`.

Searching inside an element evaluates the expression with that element as the context node (`.//UIButton`), and the element
itself is not returned. An element that is gone is `stale element reference`; one that the XML shows differently than Detox (a transformed view) is `unsupported operation`. XPath needs no unique parent, unlike the other strategies.

A view of the XML is told from Detox's by its class (the module of a Swift class is ignored, and a mangled name `_Tt…`, which Detox gives to nested, private and generic classes, matches the class it holds; a unique id names the view whatever its class, so a Swift class that an `@objc` name changes for Objective-C is found by its id), `id`, `label`, size (the XML has
whole numbers, Detox's are cut to them) and position to a point. The matcher is the `id` alone when the view has a unique one, so a React Native
text label cannot hide it and its Swift class needs no module. Without an id, or with an id that other views have too, it is
the class or the id narrowed to the views inside the nearest view with a unique id (each scroll view has its own offset). Views that
agree on all of these are paired by position, which works when they sit in the same scroll view; if they do not, they are
indistinguishable (this is retried within the implicit wait) and the find fails with `unsupported operation` (select them by `@id` or `@label`, or with a narrower
expression). A view is left out of the result, and the others are kept, when:

- Detox cannot match its class: many system classes written in Swift, and the Swift classes of the app that have no id (Detox
  needs the class with its module);
- Detox sees it differently than the XML does, as for a transformed view such as a cell of an inverted list, or because the app
  changed since the XML was read: this is retried within the implicit wait;
- its look-alikes are not as many in Detox as in the XML: retried too, and reported as `unsupported operation` when nothing else was
  found.

The page source falls back to the XML as the app wrote it
when the plugin cannot read it.

A matcher with a class and no id asks Detox for the attributes of every view of that class and its subclasses. Reading a few
system views makes Detox crash the app: selecting a plain `UIView` (Detox matches its subclasses too), such as with `//*`, can do so;
select a narrower class, or views with an id.

Detox has no element handles, so an element id stands for "the Nth match of this matcher" and is re-matched on every command.
Consequently an element that disappears is reported as `stale element reference`, but another element that matches the
same locator can silently take its place, and the index shifts when the matches change. The implicit wait applies to
finding (polled every 200 ms). Detox failures map to W3C errors: no match, an index past the remaining matches, or a class the app does not have (so an implicit wait applies and `findElements` returns an empty list), to `no such element` / `stale element reference`,
a view that is not hittable to `element not interactable`, anything else to `unknown error`.

The server remembers up to 10,000 element ids (and 8 million characters of their matchers); past that the least recently used ones are forgotten, and a command with such an id fails with `no such element`. Find the element again. A find that matches more than that (say, over 10,000 elements) logs a warning on the server and returns all the ids, but only those of the first matches are remembered. A matcher (with its parents') over 1 million characters fails with `invalid selector`.

Take Element Screenshot returns a PNG of the element as base64, in pixels (the point size times the screen scale, as XCUITest does).
The app saves the file on the simulator, which shares the host's disk; the plugin reads and deletes it, but only if it is in the
app's data container (links are resolved first); any other path is refused and left alone. A refused or unreadable file, or one
Detox did not report, is an `unknown error`.

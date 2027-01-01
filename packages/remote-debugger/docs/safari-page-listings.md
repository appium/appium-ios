# Safari page listings before navigation

Safari can report an extension background page as a new `about:blank` web page.
A client that immediately selects every new page can leave the user's tab briefly,
even if the next listing puts it back. A popup can start with exactly the same URL.

## What WebKit sends

These links pin one public WebKit revision. The installed Safari build may differ.

- [WebExtensionContext](https://github.com/WebKit/WebKit/blob/c05086b52423d8e989125632a88314e6ea718e40/Source/WebKit/UIProcess/Extensions/Cocoa/WebExtensionContextCocoa.mm#L2995-L3015)
  assigns the background web view's inspection name before starting the load.
  The [default name](https://github.com/WebKit/WebKit/blob/c05086b52423d8e989125632a88314e6ea718e40/Source/WebKit/UIProcess/Extensions/WebExtensionContext.cpp#L2044-L2055)
  uses localized text and the extension's display name. Matching an English suffix
  would depend on the locale.
- [RemoteInspector](https://github.com/WebKit/WebKit/blob/c05086b52423d8e989125632a88314e6ea718e40/Source/JavaScriptCore/inspector/remote/cocoa/RemoteInspectorCocoa.mm#L498-L532)
  serializes the target's URL, title and name override separately. A web page
  and a service worker have distinct target types. A connection identifier
  describes an Inspector connection and cannot establish which tab is visible.
- The [private WKWebView property](https://github.com/WebKit/WebKit/blob/c05086b52423d8e989125632a88314e6ea718e40/Source/WebKit/UIProcess/API/Cocoa/WKWebViewPrivate.h#L279)
  allows a client to set an inspection name. Its presence alone cannot prove
  that a page belongs to an extension.
- [pushListingsSoon](https://github.com/WebKit/WebKit/blob/c05086b52423d8e989125632a88314e6ea718e40/Source/JavaScriptCore/inspector/remote/cocoa/RemoteInspectorCocoa.mm#L596-L611)
  coalesces pending pushes with a 200 ms timer. WebKit can also
  [push immediately](https://github.com/WebKit/WebKit/blob/c05086b52423d8e989125632a88314e6ea718e40/Source/JavaScriptCore/inspector/remote/cocoa/RemoteInspectorCocoa.mm#L182-L195).
  The timer bounds neither navigation time nor the gap between notifications.
  A client may first see a blank URL or the final URL.

## Device observations

We used Safari 27.3.1 on an iPad mini (A17 Pro) with iPadOS 27.3.1 over USB.
We compared successive `_rpc_applicationSentListing:` notifications for the same
application and page IDs. We classified each blank retrospectively by its later
URL. A fresh Remote Debugger connection resets name history even if Safari stays open.

| New candidate | First URL | Override | Next observation |
| --- | --- | --- | --- |
| Previously unseen extension, two runs | `about:blank` | Nonempty | Extension URL after 203 ms and 222 ms |
| Previously seen extension, one run | `about:blank` | Nonempty | Extension URL after 351 ms |
| Ordinary tab or popup, 17 runs | 12 blank, 5 already resolved | Empty | Driver began selection in 0–3 ms |

The two unseen backgrounds were each the only new candidate. The driver selected
each immediately and returned to the parent on the next listing. Both had a
connection identifier by then. The previously seen background was skipped.
We also saw a newly enabled extension whose first listing already had its URL.
Explicit selection by context ID and window handle worked. After returning to
the parent, both it and the background could still have connection identifiers.

The ordinary cases include five popups with both `window.name` and
`document.title` set to an extension-like string. Even with that title present
in the listing, the inspection override stayed empty. Two children stayed blank
for over three seconds. Selection timing measures the interval from receipt of
the first listing to the driver's decision log, with 1 ms resolution. It excludes
attachment and page load.

The 203 ms and 351 ms samples came from the earlier run with the same draft
changes ([Remote Debugger](https://github.com/appium/appium-ios/pull/414) and
[XCUITest driver](https://github.com/appium/appium-xcuitest-driver/pull/3252)).
In offline replay, deferring only the lone unconfirmed named blank
prevented both transient selections and left the ordinary cases unchanged.
Replay used normalized candidate timelines, a virtual clock and a stubbed page
selection call. The device ran the existing drafts without this proposed rule.

## Selection policy and compatibility

[Remote Debugger](../lib/utils/inspector.ts) learns an exact override from a
confirmed `safari-web-extension:` URL for the same Safari app object. An ordinary
resolved page using the same name disables that match. A blank page with an
unseen name gets no positive `matchesKnownExtensionName` hint. The page remains
in the listing so callers can select it explicitly.

[The XCUITest driver proposal](https://github.com/appium/appium-xcuitest-driver/pull/3252)
owns automatic selection and its 500 ms fallback. A possible follow-up is to
defer a **single new** Safari `about:blank` candidate with a nonempty, unconflicted
override until the next decisive listing or the original deadline. This would
need a distinct optional hint for an unconfirmed name. Keep the raw name local.
A missing hint from an older debugger, an empty value or whitespace should keep
the immediate path. Preserve explicit selections and the existing multiple-page policy.

An ordinary page with a custom override could then wait up to 500 ms. An extension
with an empty override or a URL arriving after the deadline can still be selected.
These are tradeoffs of the proposed heuristic. The traces do not establish a
universal classifier or justify reducing the fallback.

## Reproducing the comparison

1. Start with one controlled Safari tab and a new Inspector connection. Record
   whether an extension URL has already appeared in the initial listing.
2. Capture full listings before and after Safari activation without opening a tab.
   Repeat with a previously observed extension and after reconnecting.
3. Compare a link targeting `_blank`, `window.open`, a delayed blank popup and a
   popup whose title and window name resemble an extension. Verify the visible
   child, close it and check that the parent is selected again.
4. Correlate each candidate with the first decision, URL change and removal.
   When sharing traces, replace IDs and names with local aliases and retain
   only URL categories, relative times and field presence. Raw Inspector logs
   can include browsing data and extension names.

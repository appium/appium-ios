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

## Device observations before deferring unseen names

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

These observations used [Remote Debugger at 78426ebc](https://github.com/appium/appium-ios/commit/78426ebc8bba407534eb4cbdfe4090040fd3d06f)
and [the driver at e2ea715b8](https://github.com/appium/appium-xcuitest-driver/commit/e2ea715b8d060f4a369601ed2d1d9eccbb74f5a9)
with the local actions changes.

## Selection policy and compatibility

[Remote Debugger](../lib/utils/inspector.ts) keeps the raw Inspector name local
to each Safari app object. For a blank page it reports one of two optional hints.

| Evidence | Page field |
| --- | --- |
| An earlier listing had a `safari-web-extension:` URL with the same override | `matchesKnownExtensionName` |
| A nonempty override has no earlier classification | `hasUnconfirmedInspectorName` |
| An ordinary URL has used this override, including in the current listing | Neither |
| The override is missing, empty or whitespace | Neither |

An ordinary URL takes precedence over a previous extension match. A confirmed
extension name in the current listing is learned for subsequent listings.
The debugger keeps every page addressable by ID.

[The XCUITest driver](https://github.com/appium/appium-xcuitest-driver/pull/3252)
uses the weaker, unconfirmed hint only when the current page still exists and
the new Safari `about:blank` page is the sole candidate. It keeps the current
page until a decisive listing arrives or the original 500 ms deadline expires.
A normal URL allows immediate selection. Multiple candidates retain the existing
selection rules. Explicit selection takes precedence. An older debugger that
omits both hints preserves immediate selection for a lone blank page.

An ordinary blank page with a custom override can wait up to 500 ms. An extension
with an empty override or a URL arriving after the deadline can still be selected.
The traces do not establish a universal classifier or justify a shorter timeout.

## Device observations with the unconfirmed hint

On the same iPad, we waited for the background page to disappear, reconnected
Inspector with just the parent listed and switched away from Safari and back.
No child tab was opened. The next new page was a lone `about:blank` with a
nonempty override and no prior match. The driver received
`hasUnconfirmedInspectorName` and kept the parent. The extension URL arrived
**385 ms later** with no connection identifier on that page. There was no
automatic selection of the background at any point in this run.

We repeated the 17 ordinary tab and popup trials. All selected the child and
returned to the parent on close. Eleven children first appeared as blank.
The override was empty for every child, including the five with extension-like
titles and window names. Decisions took 0–8 ms from the first Inspector listing
(median 0 ms), including 0–1 ms after the driver received the notification.
Explicit selection of the background by ID and window handle still worked.

## iPhone SE 2 with two extension backgrounds

On iOS 27.2 with Safari 27.2 over USB, the first listing had the fixture tab
and two resolved extension URLs. We left the extension settings unchanged.
After one background disappeared we reconnected Inspector, then switched
away from Safari and back. The remaining extension was already resolved.
The only new candidate was a blank page with an unseen override.

| Time from first blank listing | Observation in the first run |
| --- | --- |
| 0 ms | The driver received the unconfirmed hint and kept the parent. |
| 501 ms | The deadline expired and the driver requested the blank page. |
| 1,464 ms | The same page ID acquired an extension URL and a connection identifier. |
| 4,064 ms | Selection finished and the driver processed the saved listing and reselected the parent. |

The URL was known 2,600 ms before the correction. The [driver](https://github.com/appium/appium-xcuitest-driver/blob/d2884e02502ea15255e15585fd24267028e60030/lib/commands/context.ts#L420-L437)
awaits selection before processing the [saved listing](https://github.com/appium/appium-xcuitest-driver/blob/d2884e02502ea15255e15585fd24267028e60030/lib/commands/context.ts#L253-L262).
[Remote Debugger](../lib/rpc/rpc-client.ts) spent about 3,562 ms selecting the
target. The log recorded 2,215 ms for the `Debugger.enable` round trip during
initialization. This timing does not explain why the URL itself was late.
Inspector selection alone does not establish a visible tab switch.

On a second reconnect we saw the same override, again with no match in the
new connection. The URL arrived after **215 ms**. The driver stayed on the parent.
There was no connection identifier on the extension at URL resolution.
The two runs demonstrate both sides of the deadline. They do not establish
how frequently either outcome occurs.

We repeated the same 17 ordinary tab and popup trials. All selected the
child and returned to the parent. Thirteen children first appeared blank.
Every child had an empty override. Sixteen decisions took 0–2 ms and one
took 95 ms (median 1 ms). The 95 ms decision preceded the next listing.
Selecting an extension explicitly by context ID or window handle also worked.

In replay with a virtual clock and stubbed selection, both previous drafts
selected both unseen backgrounds immediately. The updated pair selected only
the background that was still blank at 500 ms. Updating just one component
preserved the earlier behavior. All pairs selected the 17 ordinary children
on the first listing. Replay checks the decision path, not wall-clock latency.

## Returning to the opener during attachment

The fourth argument of [selectPage](../lib/mixins/connect.ts) is optional.
A client selecting a blank page can supply the previous page's ID as
`pageIdKey` and an `onTargetBound(canReturn)` callback. The callback supplies
a live predicate. Check it immediately before reselecting the opener.
A true result only covers routing. The caller must also check the latest
listing, the extension URL and whether automatic selection still owns the
context. The selection promise still tracks attachment. Observe its eventual
outcome even after returning to the opener.

[RpcClient](../lib/rpc/rpc-client.ts) serializes selections per page but
shares one pending target notification. Even selecting an already attached
page replaces that notification. In a transport simulation, reselecting the
opener before the child's `Target.targetCreated` mapped the child target to
the opener. A connection identifier in a listing alone cannot prevent this.
The callback therefore waits for a regular, unpaused page target. Its guard
checks both target lifetimes and the current selection. Initialization,
including readiness checks, continues under the original page lock.
Closing the Inspector connection is unnecessary and would require attaching
again for later explicit selection.

### Controlled iPhone SE 2 comparison

On iOS 27.2 and Safari 27.2 over USB we compared the earlier drafts
(`ea24357b` and driver `0d80b1109`) with both changes. Both driver builds
included the same local [coordinate changes](https://github.com/appium/appium-xcuitest-driver/pull/3251).
For each run, start a fresh Inspector connection on a local tab. Present one
existing background to the driver as a new blank with an unconfirmed name.
Allow the real 500 ms deadline to expire and deliver the confirmed listing
just after sending `Debugger.enable`. Only the listing timing and initial
classification are controlled. Inspector responses come from the phone.

Times below start at delivery of the confirmed listing. The second column
measures completion of the opener selection. The third measures a successful
`location.href` read on the opener. Each row covers three alternating trials.

| Pair | Selection median | JavaScript median | JavaScript samples |
| --- | ---: | ---: | --- |
| Earlier drafts | 55.4 ms | 59.4 ms | 61.6, 51.1, 59.4 ms |
| Updated drafts | 0.4 ms | 7.1 ms | 9.4, 6.2, 7.1 ms |

With both updates, the opener answered before background initialization
finished in all three runs. The driver's context event reported only the
opener. We verified the opener again after initialization, explicitly
selected the background and returned to the opener. Each mixed pair still
waited for attachment in a separate trial. When we delivered the URL before
the target, selection waited for the binding and the opener answered
12.0 ms after the URL. These small samples measure recovery under controlled
ordering. They exclude the initial deadline and HTTP overhead.

In a separate run with unmodified notifications a lone blank resolved to
an extension after 342 ms. The driver kept the opener without attaching to
the background. We did not reproduce the earlier 1,464 ms delay naturally.
Replaying that timeline with a virtual clock and stubbed attachment moved
the decision to return from 4,064 ms to 1,464 ms. This estimates potential
savings for that trace only.

## Replay of the earlier iPad listings

We replayed the two unseen extension timelines, the known extension and all
17 ordinary cases with a virtual clock and a stubbed page selection call. With
both changes the driver kept the parent in all three background cases. It
selected each ordinary child immediately. Updating only one side preserved
the earlier behavior. Synthetic cases confirmed that repeated notifications
retain the original 500 ms deadline and that a URL arriving after it can still
require a correction.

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

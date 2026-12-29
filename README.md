# Tracking Auditor Extension

![The Tracking Auditor DevTools panel: a live, per-page stream of decoded GA4, Meta, Bing, TikTok, Pinterest, Google Ads, Floodlight, LinkedIn, Reddit, Snapchat, OpenAI, HubSpot, Criteo, Taboola, Outbrain, Awin and JENTIS hits — each card tinted per service with event, ID, consent and parameter pills, above a service-filter pill bar.](webstore/01-overview.png)

A lightweight Chrome **DevTools** extension that records GA4, **Meta**, **Bing**,
**TikTok**, **Pinterest**, **Google Ads**, **Floodlight**, **LinkedIn**, **Reddit**,
**Snapchat**, **OpenAI**, **HubSpot**, **Criteo**, **Taboola**, **Outbrain**, **Awin**,
**Seznam** and **JENTIS** requests of the inspected tab —
including transports that common debuggers miss:

GA4:
- Standard GA4 
- First-party sGTM / Google Tag Gateway 
- Stape Custom Loader 
- taggrs Custom Loader
- Plaintext custom delivery paths 

Google Ads:
- Conversion 
- remarketing/audience
- enhanced-conversions UPD
-  Shows dynamic-remarketing product data / line items, consent 
- Multiple Requests are folded into a single card 
- Google tag gateway on the site's own domain (`<path>/as/p/c/`, `<path>/as/d/ccm/conversion/`, `<path>/d/ccm/form-data/`)

Floodlight (Google Marketing Platform — CM360 / DV360):
- counter / activity
- sales 
- Multiple Requests are folded into a single card 

Bing / Microsoft UET:
- Standard tag and first-party proxied `action`
- Reads `asc` consent signal ("granted/denied" or "unset" to mark a missing asc signal)

Meta (Facebook) Pixel:
- Standard pixel (GET, form POST or multipart POST for large events)
- All events, with value / currency / order id 

LinkedIn Insight Tag:
- Standard beacon folded into a single card, 
- page views 
- conversions
- Enhanced-conversions POST with hashed email, click ids

TikTok Pixel:
- Standard pixel 
- All events
- Advanced matching, data quality 

Pinterest Tag:
- Standard tag 
- All events
- Enhanced match 

Reddit Pixel: 
- GET beacon (`/rp.gif`) and POST (`/rp`)
- All events 
- Conversion data 
- Both manual and auto-collected hashed identifiers

Snapchat Pixel:
- All events 
- full hashed identifier set — email, phone, name, geo and age 

OpenAI ads pixel (`oaiq`):
- All ten standard events plus custom events (named by `custom_event_name`)
- Batched POSTs split into one card per event
- Commerce payload: `contents` items and the amount converted out of the currency's
  smallest unit
- Tells apart user data the site passed to `init` from what **Automatic Advanced
  Matching** scraped off the page (form / JS / HTML)
- Consent state, `opt_out`, the `oppref` ad click id and site-supplied `event_id`
  deduplication keys
- The SDK's own diagnostic event, including the events it **dropped** and why

HubSpot:
- Pageview 
- Custom events
- Automatic collection 
- Collected forms
- Identity data (email / name / phone). 

Criteo:
- OneTag event beacon 
- All events 
- Reads (double-encoded) item array and derives a revenue total (Σ price × quantity, marked
  "computed")
- Email
- Shared cross-vendor cookies 
- Consent 

Taboola:
- Pixel beacons / page view
- All events
- Consent 
- Hashed email

Outbrain:
- Page View
- All events
- Conversion pixel

Awin:
- MasterTag 
- Sale
- Product-level tracking

Seznam Event Measurement (SEM, off by default):
- `POST sem.seznam.cz/rtgconv`, one card per event, named by `event_name`
- SEM ID (`sem_id`), value / currency / order id and `contents` items
- Consent per purpose (`consent_mode`)
- User data from `updateUserData` (`user_ids.user_data`)

JENTIS (off by default):
- Recognised by its request body — every instance runs on its own random subdomain
- Page views, custom events (`track: "event"`), e-commerce commands, the client's own events (scroll, engagement, new user / session)
- Consent per vendor (granted / denied / `ncm`) and the consent document
- Fields the site's JENTIS container sends, verbatim


It adds a **"Tracking Auditor"** tab to DevTools. Hit **Start & Reload** — the
page reloads and every hit is listed in blocks per navigation, **newest first**, with
event name, parameters, a user-data summary and (where present) the consent state
decoded. New hits appear at the top, so the freshest is always in view and whatever
you are reading stays put. A collapsible
**Record** settings row switches services on/off (capture) and holds an **Advanced**
row with the optional **Deep Capture** mode, and an independent
**Show** filter row (service pills + fulltext) narrows the displayed log — the
pills cover only the services you actually record, so the bar carries no toggle
for a service you never capture — with **all / none** shortcuts to focus on a
single service quickly. A pill is marked **live** once its service has fired
during the running recording, so you can see what a site is actually using
without unhiding it.

**Deep Capture (optional).** Some first-party setups deliver tags through a
**service worker** — Google Tag Gateway, a Cloudflare/edge worker, or Bing UET —
and dispatch their hits from the worker's own scope, where the page-scoped DevTools
network never sees them. Enabling **Deep Capture** (⚙ → Advanced) adds a second
observer via `chrome.webRequest` that catches those hits, de-duplicates them against
the normal feed and flags the worker-only ones with a **⚡ service worker** badge. It
is **off by default**; the broad host permission it needs is requested only when you
switch it on, so nothing is granted at install unless you actually use it.

**PII / user data.** Every card's detail carries one uniform **PII / user data**
block across all services: each user-data field is shown as its raw parameter, a
plain-language category (e.g. `u_hem` → Email), and the detected hash form (SHA-256 /
SHA-1 / MD5). A terse note appears only when the form contradicts the algorithm the
service requires; cleartext (e.g. HubSpot) is stated plainly as "not hashed". Reading
only — no hash validation.

**Failed hits.** A hit that did not get through carries a ⚠ pill: `HTTP 404` (any 4xx/5xx),
`blocked` (e.g. by an ad blocker), `aborted` or `no response`, with the browser's reason in
the tooltip, and its event name turns red. An aborted hit may still have reached the server, so its
name keeps the normal color. No pill is not a promise of
success: hits seen only through Deep Capture have no known outcome.

**Export / import.** The toolbar exports the visible cards as a JSON file and opens such a
file again, without recording anything. There are two exports:
- **Complete**: every field as captured. **This can include personal data**, hashed or in plain
  text, plus order ids and cookie ids. Do not pass it on unchecked.
- **Redacted**: user data, order / transaction ids and user, device and click ids become
  placeholders such as `redacted-3`. The same value always gets the same placeholder within a
  file, so you can still see that two hits carry the same order. Events, values, consent,
  account ids and the hash form of user data remain. Not recognized: plain text in a custom
  parameter with an unsuspicious name, or an order number that appears only in a page URL.
  Have a look at the file before you share it.

**One hit, one card.** Many services fan a single user action out across several
mirrored requests — Google Ads across its conversion / remarketing / measurement
endpoints, Floodlight's `activity` + `activityi`, LinkedIn's `/collect` + `px4` mirror,
Awin's sale across `sread.img`/`php`/`js` plus whitelabel domains. Rather than list each
as its own row, the panel **folds every mirror of one logical hit into a single card**
(marked `×N transports`), anchored on a stable key (the conversion id, order reference,
`src`/`type`/`cat`/`ord`, …). The stream shows *what happened*, not how many times the
browser phoned home for it — this consolidation is a core idea of the extension.

The goal is narrow: **detect requests, read parameters.** No hash validation, no
EM decoder, no compliance checks. A focused gap-filler — not a replacement for
David Vallejo's excellent Analytics Debugger.

## Privacy
The extension collects nothing. It decodes the requests the inspected page is already
sending and shows them to you, locally, in memory, for as long as the panel is open —
no server, no telemetry, no transmission of any kind. Personal data that appears in the
panel (hashed or plaintext email, phone, name, address) is data *the inspected website*
sends to *its own* marketing vendors; showing it is the point of an auditing tool.
See [PRIVACY.md](PRIVACY.md) for the full policy.

## Install
This extension can be installed using the Chrome Web Store: [Tracking Auditor in Chrome Web Store](https://chromewebstore.google.com/detail/tracking-auditor/cngpoecoknpgfjfaafnekjoaeohaejpb)

### From source (for development or forking)
If you want to modify the extension or run an unreleased version, load it unpacked:

1. Clone or download this repository
2. Open `chrome://extensions/`
3. Enable "Developer mode" (top right)
4. Click "Load unpacked" and select the project folder
5. Pin the extension if you want it in the toolbar

### Keeping the sibling projects in step
The same service knowledge lives in three sibling projects ([tracking-auditor](https://github.com/mbaersch/tracking-auditor), [stage-in-a-box](https://github.com/mbaersch/stage-in-a-box) and [ec-data-validator](https://github.com/mbaersch/ec-data-validator)). How they are kept in step — which project is the source for what, intentional gaps, and a script that runs reference requests for every format variant through all of them — is described in the tracking-auditor repo under [abgleich/README.md](https://github.com/mbaersch/tracking-auditor/blob/master/abgleich/README.md) (German). After changing an endpoint, a parser or a decoded format, run it there. The parsers in `lib/` are copied unchanged into tracking-auditor's `pii-lib/`; the script reports any difference.

GitHub Actions runs `npm test` and this comparison on every push and pull request (`.github/workflows/tests.yml`), the comparison as a separate job against the current state of the sibling repos. During a change that spans several repos it stays red until all of them are updated.

## Changelog

v1.4.0
- **Failed hits are marked**: a request that was blocked, answered with 4xx/5xx, aborted or got no response carries a pill saying so, and the event name turns red (except for aborted hits, which may have arrived). Successful hits stay unmarked; Deep Capture hits have no known outcome and are never marked. If only one of several mirrored requests failed, the card says "mirror".
- Hits that DevTools reports with an error but no connection were dropped as service-worker duplicates. That hid blocked hits, and also hits that arrived but whose response the page may not read (CORS, image pixels answered with a non-image). Only the actual duplicates are dropped now.
- **Redacted export**: a second export button replaces user data, order ids and user / click ids with placeholders, so a capture can be shared.
- Meta: a value sent unhashed in `ud[…]` / `aud[…]` was marked as hashed internally, and a hash in a second slot could hide it. It is now reported as "not hashed" whenever any slot carries plaintext. Empty slots no longer count as user data.
- LinkedIn: unpacking a gzipped `/wa/` body stops at 5 MB, so a manipulated request can no longer fill up the memory.
- Multipart bodies are read in linear time; a large manipulated body could block the panel for seconds.
- **Seznam Event Measurement (SEM)** (off by default), the conversion tag of the Czech search engine Seznam: every `POST sem.seznam.cz/rtgconv` is a card named by `event_name`, with the SEM ID (`event_data.sem_id`), value, currency, order id, `contents` items, the five `consent_mode` purposes and the user data set with `updateUserData` (`user_ids.user_data`), with its hash form. Other `event_data` fields are listed as sent. The loader `l.seznam.cz/sul.js` is not a hit and gets no card. Test page: `test-pages/seznam-sem.html`. Contributed by František Bujnovský.
- The empty panel lists every supported service; OpenAI and JENTIS were missing.

v1.3.1
- GA4: the **Google Signals** ping the GA4 tag sends to `stats.g.doubleclick.net/g/collect` (same `tid=G-…`, no event name) was shown as a GA4 card with "(no event name)". It is now labelled "Google Signals ping" with a "Google Signals" pill.

v1.3.0
- Late hits land on the page they belong to: a `pagehide` beacon (Bing UET), a final GA4 `user_engagement` / `scroll` and similar hits finish only after the next page has loaded, so they used to show up under the following page. A hit whose own page URL (`dl`, `p`, or the URL in the payload) matches the previous page and not the current one now goes back to the previous page's block. When the URL doesn't decide it (a reload of the same URL, no URL in the hit), the hit stays where it arrived.
- **JENTIS** (off by default): recognised by its request body (`{ client, cmd, data: [ … ] }` with a `documentType` per document), since every instance runs on a random subdomain. One card per event or consent document; user and session documents ride along in every request and get none. The card is named after the pushed command (`pageview`, `order` …), the `event_name` of a custom event, or the client's own `pluginid` (scroll, engagement, new user / session). Consent per vendor (granted / denied / `ncm`) is shown as pills and a table. Events sent before the consent decision arrive again with the same id after it — they fold into one card (`sent ×2`). E-commerce commands carry values only if the site's JENTIS container maps them; otherwise just the command arrives, and the card says so. Containers that do map them send products column-wise (one `product_*` array per field); the card zips them back into items (`items ×N`, a products table with name, id, price and every other non-empty field).

v1.2.0
- Meta: large events (e.g. a Purchase with user data) sent as multipart POST, with id and event only in the body, were not recognised at all — multipart bodies are now read.
- Reddit: the current pixel posts to `alb.reddit.com/rp` (event and id in the query, the rest as form body); only the `/rp.gif` GET beacon was recognised.
- LinkedIn: `/wa/` beacons with `fmt=b` carry plain base64 JSON; only the gzipped `fmt=g` form was decoded.
- GA4 now reads the value (`epn.value` / `ep.value`) and `ep.transaction_id`, Meta `cd[value]`, `cd[currency]`, `cd[order_id]` and `cd[content_ids]` — both show the value pill like the other services.
- Google Ads through a **Google tag gateway**: the short form `<path>/as/p/c/<id>/` on the site's own domain is a conversion and folds into one card with its mirrors (verified against a real gateway).
- **Stape Data Client** hint: the Stape Data Tag's own JSON format (`?v=2&event=<name>` with the same `event_name` in the body) shows as an info strip above the page's cards, with endpoint and event names. It is a transport, not a service, so there is no card; JSON Client and walkerOS are not flagged because their format is free-form.
- Snapchat: `u_sclid` is labelled as the pixel's own uuid — it is sent without an ad click too, so it is not the ScCid click id.
- Meta: advanced matching in the nested form `aud[em][0][v]` (next to `aud[em][0][s]`) is read as a hash slot; only the flat `aud[em]` was known.
- LinkedIn: `eventId` on `/collect` (the Conversions API dedup key, sent on page views and conversions) shows a dedup pill and a detail row.
- Snapchat: a `cdid` generated by the pixel itself (`@-…`, sent when the site supplies none) no longer counts as a dedup key; it gets a "cdid auto" pill instead, since the Conversions API cannot share it.
- Reddit: `m.conversionId` and `m.transactionId` arrive SHA-256-hashed when set through Reddit's GTM template (plain with a direct `rdt('track')` call); the detail rows now name the hash form when there is one. `m.valueDecimal` is shown as sent, with comma or dot.
- Floodlight: a Google tag configured with a `DC-` id and no Floodlight activity tag sends only a `ccm/collect` page view — it was dropped (Google Ads only takes `tid=AW-`) and now shows as a Floodlight "measurement" card.

v1.1.0
- Added the **OpenAI ads pixel** (`oaiq`) as the 16th service, recorded by default: `bzr.openai.com/v1/sdk/events` POSTs are split into one card per batched event, with the commerce payload, consent state, `opt_out`, the `oppref` click id and site-supplied `event_id` dedup keys.
- OpenAI user data is reported by origin: what the site passed to `oaiq("init", { user })` versus what **Automatic Advanced Matching** collected from the page's forms, JS variables and HTML.
- OpenAI's own `oai::diagnostic` event is surfaced as a card of its own — it reports the consent the SDK acted on and any events it rejected before sending, with the reason.
- The OpenAI pixel has no consent mode: a single boolean, no purposes, no CMP signal, and it defaults to granted. The consent pill says what the SDK acted on and its tooltip states that "granted" also covers a site that never asked.
- **Readable by default.** The panel used to force a 12px base font and size everything in fixed pixels, which ignored your browser's font setting and needed two zoom steps to read comfortably. It now follows the browser's root size (16px by default) and derives every size from it, so the whole UI scales with your own setting — and with the browser zoom, proportionally instead of piecemeal.
- The **Show** filter pills now mark which services are actually **live**: a service that has fired at least once since you pressed Start gets a pulsing dot, the same treatment as the record indicator. The marker is independent of the filter — a service you have hidden can still show as live — spans page loads, and survives Clear; it resets on the next Start. It answers "what is this site actually using" without unhiding anything.

v1.0.2
- GA4: batched POSTs are decoded correctly. A GA4 request can carry several events, one urlencoded parameter set per body line — these were parsed as a single set, so the first event swallowed the other events' parameters and only one card appeared. Each event now gets its own card (marked `batch n/N`), with the shared query parameters on all of them and the body parameters strictly per event.
- A `dl` sent in the POST body now wins over the one in the query string, so a virtual pageview's card shows the path it actually reported instead of the real page URL.

v1.0.1
- Added a [privacy policy](PRIVACY.md): the extension collects nothing — it decodes and displays, locally and in memory, the tracking requests the inspected page is already sending.
- Deep Capture: first-party server-side GTM (Tag Gateway) hits dispatched from a service worker on a subdomain (e.g. `data.example.com`) are now captured. The cross-tab guard was requiring an exact origin match and silently dropped these; it now accepts same-site initiators (same registrable domain as the page).
- Deep Capture: reconnect after the background service worker is recycled. MV3 terminates the worker after a few minutes, which dropped the capture port and silently stopped Deep Capture until it was toggled off and on again — the panel now re-establishes the connection automatically.
- GA4: new `up ×n` pill showing the number of user properties (`up.*` / `upn.*`), alongside the existing `ep ×n` event-parameter pill.

v1.0.0
- first "complete" release also includes Floodlight (to fill the gap in the Google stack; default "on"), Criteo, Taboola, and Outbrain (default "off") and also Awin (probably the only affiliate network in this tool; default "off") as new services. If you want to debug any of them (except Floodlght), switch recording on first once.
- taggrs Custom Loader detection and decryption
- Optimized handling for first-party detection
- new option to switch off background color-coding for different vendors
 
v.0.9.0
- added Hubspot tracking 
- PII / user-data block in request details
- Service-worker notice: detects the Google Tag Gateway first-party service-worker loader and shows a compact per-block strip — hits may be dispatched from the worker and stay invisible to the page-scoped DevTools network. UI-only (not a card), with a "mute for session" link.
- Deep Capture (service-worker / edge hits): an opt-in mode that adds a second capture source via `chrome.webRequest` (in a new background service worker), catching tracking hits dispatched from a service worker's own scope — first-party Google Tag Gateway, Cloudflare edge, and Bing UET
- Newest-first ordering: new hits and page-load blocks are inserted at the top instead of the bottom, so the freshest hit stays in view and Chrome's scroll anchoring keeps whatever you're reading in place. The **⤓ follow** auto-scroll toggle is removed as redundant. 
- Meta silent-pixel warning: a pixel can initialise yet send no  tracking events occur — a silent tracking failure, typically caused by Meta's traffic-permission settings. 
- GA4 e-commerce items: product params are decoded into readable fields 

v0.7.2
- Service-worker de-duplication: when a service worker (e.g. Cloudflare Zaraz) intercepts a page's `fetch()`, DevTools surfaces the hit twice — the aborted page-side request that never reached the network, plus the worker's real outgoing request. The aborted phantom (network error and no server connection) is now dropped, so each logical hit counts once.

v0.7.1
- Added Reddit Pixel and Snapchat Pixel
- The `/wa/` enhanced-conversions POST from LinkedIn is now decoded asynchronously into its own card with hashed email, Signal Type and collected IDs.
- UI improvements

v0.7.0
- Added Reddit Pixel provider 
- LinkedIn: enhanced-conversions POST now decoded asynchronously into its own card 

v0.6.0
- Initial release: GA4, Meta Pixel, Bing UET, TikTok Pixel, Pinterest Tag, Google Ads and LinkedIn Insight Tag.
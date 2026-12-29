// Panel UI controller: captures tracking requests of the inspected tab via the
// DevTools network API and renders them in blocks per navigation. Each request is
// offered to every provider parser (GA4, Meta); the first that claims it wins.
import { parseGa4Request } from './lib/ga4.js';
import { parseMetaRequest, parseMetaSignal } from './lib/meta.js';
import { parseUetRequest } from './lib/uet.js';
import { parseTiktokRequest } from './lib/tiktok.js';
import { parsePinterestRequest } from './lib/pinterest.js';
import { parseGoogleAdsRequest } from './lib/googleads.js';
import { parseFloodlightRequest } from './lib/floodlight.js';
import { parseLinkedInRequest, isLinkedInWaRequest, parseLinkedInWaRequest } from './lib/linkedin.js';
import { parseRedditRequest } from './lib/reddit.js';
import { parseSnapchatRequest } from './lib/snapchat.js';
import { parseHubspotRequest } from './lib/hubspot.js';
import { parseCriteoRequest } from './lib/criteo.js';
import { parseTaboolaRequest } from './lib/taboola.js';
import { parseOutbrainRequest } from './lib/outbrain.js';
import { parseAwinRequest } from './lib/awin.js';
import { parseOpenAiRequest } from './lib/openai.js';
import { parseJentisRequest } from './lib/jentis.js';
import { parseSeznamRequest } from './lib/seznam.js';
import { isServiceWorkerPhantom, isTagGatewaySwIframe, requestFailure } from './lib/har.js';
import { isTaggrsRequest, decodeTaggrsRequest, looksLikeTaggrsLoader, extractTaggrsKey } from './lib/taggrs.js';
import { parseStapeDataClient } from './lib/stapedata.js';
import { redactBlocks } from './lib/redact.js';
import { algoLabel, algoNote } from './lib/params.js';
import { eventName, accountId, accountTitle, docLocation } from './lib/cardfields.js';
import { clip, idList } from './lib/pilltext.js';
import { isSameSiteUrl } from './lib/domain.js';
import { routeByPageUrl } from './lib/pageroute.js';

const recordBtn = document.getElementById('recordBtn');
const clearBtn  = document.getElementById('clearBtn');
const exportBtn = document.getElementById('exportBtn');
const exportRedactedBtn = document.getElementById('exportRedactedBtn');
const importBtn = document.getElementById('importBtn');
const importFile = document.getElementById('importFile');
const recDot    = document.getElementById('recDot');
const recCount  = document.getElementById('recCount');
const emptyEl   = document.getElementById('empty');
const blocksEl  = document.getElementById('blocks');

// Provider parsers, tried in order. Each returns a normalized record or null.
const PARSERS = [
  { id: 'ga4',    parse: parseGa4Request },
  { id: 'meta',   parse: parseMetaRequest },
  { id: 'uet',    parse: parseUetRequest },
  { id: 'tiktok', parse: parseTiktokRequest },
  { id: 'pinterest', parse: parsePinterestRequest },
  // GA4 stays ahead of Google Ads: GA4 only claims /g/collect, Ads owns
  // /ccm/collect (tid=AW-) and the conversion/remarketing/form-data endpoints.
  { id: 'googleads', parse: parseGoogleAdsRequest },
  // Floodlight sits right after Ads: same DoubleClick infrastructure, but a
  // distinct endpoint (ad.doubleclick.net/activity, *.fls.doubleclick.net).
  { id: 'floodlight', parse: parseFloodlightRequest },
  { id: 'linkedin', parse: parseLinkedInRequest },
  { id: 'reddit', parse: parseRedditRequest },
  { id: 'snapchat', parse: parseSnapchatRequest },
  { id: 'hubspot', parse: parseHubspotRequest },
  { id: 'criteo', parse: parseCriteoRequest },
  { id: 'taboola', parse: parseTaboolaRequest },
  { id: 'outbrain', parse: parseOutbrainRequest },
  { id: 'awin', parse: parseAwinRequest },
  // Returns one record per event: the oaiq SDK batches several measure() calls
  // into a single POST.
  { id: 'openai', parse: parseOpenAiRequest },
  { id: 'seznam', parse: parseSeznamRequest },
  // Claimed by body signature, not URL (random subdomain per instance); one
  // record per event/consent document in the batch.
  { id: 'jentis', parse: parseJentisRequest },
];

const state = {
  recording: false,
  blocks: [],                                             // [{ navUrl, navTime, events:[], _el, _eventsEl }]
  // Capture switches (the "in" side). Criteo / Taboola / Outbrain default OFF so a
  // fresh install (or an update whose stored settings predate them) doesn't flood
  // the stream with retargeting/native-ads pills — the user opts in per service.
  // On update these keys are absent from stored settings, so this false default
  // wins (loadSettings only Object.assigns the keys a user actually saved).
  record: { ga4: true, meta: true, uet: true, tiktok: true, pinterest: true, googleads: true, floodlight: true, linkedin: true, reddit: true, snapchat: true, hubspot: true, openai: true, criteo: false, taboola: false, outbrain: false, awin: false, seznam: false, jentis: false },
  filter: { ga4: true, meta: true, uet: true, tiktok: true, pinterest: true, googleads: true, floodlight: true, linkedin: true, reddit: true, snapchat: true, hubspot: true, openai: true, criteo: true, taboola: true, outbrain: true, awin: true, seznam: true, jentis: true, text: '' }, // display filter (the "out" side)
  seen: new Set(),                                         // providers that actually appeared in the current capture (drives filter pills for since-disabled/imported services)
  // Providers that produced at least one hit in the RUNNING recording — the "is
  // this service alive on this site" marker on the filter pills. Deliberately
  // not `seen`: it spans page loads, survives Clear (clearing the view doesn't
  // stop the service from firing) and is reset by Start and by an import.
  fired: new Set(),
  swNoticeMuted: false,                                    // "mute for session": suppress the Tag-Gateway SW notice until the panel reloads
  deepCapture: false,                                       // Spike: also ingest webRequest events (catches worker/edge-dispatched hits the DevTools feed misses)
  colorCards: true,                                          // Advanced: tint cards per provider; off → all cards neutral (calmer when comparing many services)
  taggrsKeys: {},                                          // sGTM host → AES key sniffed from the taggrs loader body (decrypts its envelopes)
  taggrsPending: {},                                        // sGTM host → [{block,req,ts,source}] hits that raced ahead of the loader key
};

// Filter pills are built from this order; only enabled or already-seen services
// get a pill, so the bar carries nothing for a service you never record.
const PROVIDER_ORDER = ['ga4', 'googleads', 'floodlight', 'meta', 'uet', 'tiktok', 'pinterest', 'linkedin', 'reddit', 'snapchat', 'openai', 'hubspot', 'criteo', 'taboola', 'outbrain', 'awin', 'seznam', 'jentis'];
const PROVIDER_LABEL = { ga4: 'GA4', googleads: 'Google Ads', floodlight: 'Floodlight', meta: 'Meta', uet: 'Bing', tiktok: 'TikTok', pinterest: 'Pinterest', linkedin: 'LinkedIn', reddit: 'Reddit', snapchat: 'Snapchat', openai: 'OpenAI', hubspot: 'HubSpot', criteo: 'Criteo', taboola: 'Taboola', outbrain: 'Outbrain', awin: 'Awin', seznam: 'Seznam', jentis: 'JENTIS' };

document.getElementById('emptyServices').textContent =
  new Intl.ListFormat('en-US').format(PROVIDER_ORDER.map((p) => PROVIDER_LABEL[p]));

// --- helpers ---------------------------------------------------------------

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function hostOf(url) { try { return new URL(url).host; } catch (e) { return ''; } }
function pathOf(url) { try { return new URL(url).pathname; } catch (e) { return ''; } }

function totalEvents() {
  return state.blocks.reduce((n, b) => n + b.events.length, 0);
}

function formatTime(d) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

// Provider-agnostic card-header accessors (eventName / accountId / accountTitle /
// docLocation) now live in lib/cardfields.js — one tested descriptor per
// provider instead of four parallel if-ladders here.

// --- pill / summary rendering ---------------------------------------------

// GA4 transport sub-pills shown next to the GA4 provider pill. 'standard' and
// 'unknown' get none: standard is the plain vendor path, and 'unknown' is an
// unconfirmed transport we deliberately do NOT label (it may change tomorrow).
const GA4_TRANSPORT_SUB = {
  'signals':     { cls: 'pill-event',  label: 'Google Signals', tip: 'GA4 tag → stats.g.doubleclick.net/g/collect: Google Signals ping (remarketing / cross-device), not an event' },
  'first-party': { cls: 'pill-custom', label: 'first-party', tip: 'sGTM / Tag Gateway on the site’s own registrable domain (page eTLD+1 == host eTLD+1)' },
  'stape-b64':   { cls: 'pill-stape',  label: 'Stape b64',   tip: 'Stape Custom Loader — GA4 path was base64-encoded inside the request URL' },
  'custom-path': { cls: 'pill-custom', label: 'Custom path',  tip: 'Custom delivery path without a standard /collect segment' },
};

// Every card leads with a solid provider pill (GA4 / Meta / Bing) so the stream
// reads consistently; transport variants follow as secondary pills.
function providerPills(r) {
  if (r.provider === 'meta') {
    const pills = ['<span class="pill pill-meta" title="Meta (Facebook) Pixel — facebook.com/tr">Meta</span>'];
    if (r.transport === 'first-party') {
      pills.push('<span class="pill pill-custom" title="First-party proxied /tr on the site&#39;s own domain">first-party</span>');
    }
    return pills.join('');
  }
  if (r.provider === 'uet') {
    const pills = ['<span class="pill pill-bing" title="Microsoft Bing UET — bat.bing.com/action">Bing</span>'];
    if (r.transport === 'first-party') {
      pills.push('<span class="pill pill-custom" title="First-party proxied /action on the site&#39;s own domain">first-party</span>');
    }
    return pills.join('');
  }
  if (r.provider === 'tiktok') {
    const pills = ['<span class="pill pill-tiktok" title="TikTok Pixel — analytics.tiktok.com/api/v2/pixel">TikTok</span>'];
    if (r.transport === 'base64') {
      pills.push('<span class="pill pill-stape" title="base64 transport — JSON payload base64-encoded in ?analytics_message=">base64</span>');
    }
    return pills.join('');
  }
  if (r.provider === 'pinterest') {
    return '<span class="pill pill-pinterest" title="Pinterest Tag — ct.pinterest.com/v3">Pinterest</span>';
  }
  if (r.provider === 'googleads') {
    const SIG = { conversion: 'conversion', remarketing: 'remarketing', measurement: 'measurement', upd: 'UPD' };
    const pills = ['<span class="pill pill-googleads" title="Google Ads — googleadservices.com / doubleclick / google.com ccm">Google Ads</span>'];
    const sig = SIG[r.signalType];
    if (sig) pills.push(`<span class="pill pill-event" title="signal type — all transport mirrors of one hit are folded into this card">${escapeHtml(sig)}</span>`);
    if (r.transport === 'first-party') {
      pills.push('<span class="pill pill-custom" title="sGTM-proxied Ads endpoint on the site&#39;s own registrable domain (page eTLD+1 == host eTLD+1)">first-party</span>');
    }
    return pills.join('');
  }
  if (r.provider === 'floodlight') {
    const pills = ['<span class="pill pill-floodlight" title="Google Marketing Platform Floodlight (CM360 / DV360) — ad.doubleclick.net/activity + *.fls.doubleclick.net/activityi">Floodlight</span>'];
    if (r.signalType === 'measurement') {
      pills.push('<span class="pill pill-event" title="ccm/collect with tid=DC-… — the Google tag&#39;s own measurement ping, not a Floodlight activity">measurement</span>');
    } else {
      pills.push(r.flags && r.flags.sales
        ? '<span class="pill pill-event" title="a sales activity (dc_pre=…;cost / qty present) — a conversion with value">sales</span>'
        : '<span class="pill pill-event" title="a counter activity — a page/action count, no monetary value">counter</span>');
    }
    if (r.transport === 'first-party') {
      pills.push('<span class="pill pill-custom" title="endpoint on the site&#39;s own registrable domain (page eTLD+1 == host eTLD+1)">first-party</span>');
    }
    return pills.join('');
  }
  if (r.provider === 'linkedin') {
    const pills = ['<span class="pill pill-linkedin" title="LinkedIn Insight Tag — px.ads.linkedin.com/collect">LinkedIn</span>'];
    if (r.isConversion) pills.push('<span class="pill pill-event" title="conversionId present — a LinkedIn conversion">conversion</span>');
    return pills.join('');
  }
  if (r.provider === 'reddit') {
    return '<span class="pill pill-reddit" title="Reddit Pixel — alb.reddit.com/rp(.gif)">Reddit</span>';
  }
  if (r.provider === 'snapchat') {
    return '<span class="pill pill-snapchat" title="Snapchat Pixel — tr.snapchat.com/p">Snapchat</span>';
  }
  if (r.provider === 'criteo') {
    return '<span class="pill pill-criteo" title="Criteo OneTag — sslwidget.criteo.com/event">Criteo</span>';
  }
  if (r.provider === 'taboola') {
    const pills = ['<span class="pill pill-taboola" title="Taboola Pixel — trc.taboola.com (/trc/3/json page view · /log/3 events)">Taboola</span>'];
    if (r.shape === 'pageview') pills.push('<span class="pill pill-event" title="/trc/3/json — the page-view pixel (event in data.mpvd.en)">page view</span>');
    if (r.flags && r.flags.engagement) pills.push('<span class="pill pill-consent-info" title="en=pre_d_eng_tb — time-on-site / scroll telemetry, not a real event (the Taboola helper blacklists it)">engagement</span>');
    return pills.join('');
  }
  if (r.provider === 'outbrain') {
    const pills = ['<span class="pill pill-outbrain" title="Outbrain Pixel — tr.outbrain.com/unifiedPixel (obApi)">Outbrain</span>'];
    if (r.flags && r.flags.pageView) pills.push('<span class="pill pill-event" title="name=PAGE_VIEW — the automatic page-view fire">page view</span>');
    return pills.join('');
  }
  if (r.provider === 'awin') {
    const SHAPE = { sale: 'sale', plt: 'product tracking', landing: 'landing' };
    const pills = ['<span class="pill pill-awin" title="Awin affiliate — www.awin1.com (MasterTag www.dwin1.com/&lt;MID&gt;.js)">Awin</span>'];
    pills.push(`<span class="pill pill-event" title="${r.shape === 'plt' ? 'basket.php — product-level tracking' : (r.shape === 'landing' ? 'alt.php — affiliate landing / click tag' : 'sread.img/php/js — the sale / conversion')}">${escapeHtml(SHAPE[r.shape] || r.shape)}</span>`);
    if (r.testMode) pills.push('<span class="pill pill-consent-info" title="testmode=1 / t=1 — a test transaction (no real commission books)">test</span>');
    return pills.join('');
  }
  if (r.provider === 'openai') {
    const pills = ['<span class="pill pill-openai" title="OpenAI ads pixel (oaiq) — bzr.openai.com/v1/sdk/events">OpenAI</span>'];
    if (r.eventType === 'oai::diagnostic') {
      pills.push('<span class="pill pill-consent-info" title="oai::diagnostic — the SDK&#39;s own telemetry: consent state, first visit, and any events it dropped. Not a marketing event.">SDK diagnostic</span>');
    } else if (r.eventType === 'openai::sdk_init') {
      pills.push('<span class="pill pill-consent-info" title="openai::sdk_init — the SDK announcing itself on load. Not a marketing event.">SDK init</span>');
    } else if (r.flags && r.flags.custom) {
      pills.push('<span class="pill pill-ee" title="measure(&quot;custom&quot;, …) — the name comes from custom_event_name">custom event</span>');
    } else if (!(r.flags && r.flags.standardEvent)) {
      pills.push('<span class="pill pill-ee" title="Not one of the ten documented OpenAI standard event names">unknown event</span>');
    }
    return pills.join('');
  }
  if (r.provider === 'jentis') {
    const pills = [`<span class="pill pill-jentis" title="JENTIS — recognised by its request body; this instance runs on ${escapeHtml(r.host)}">JENTIS</span>`];
    if (r.eventType === 'consent') pills.push('<span class="pill pill-consent-info" title="consent document — the per-vendor decision JENTIS stores and forwards">consent doc</span>');
    else if (r.eventType === 'plugin') pills.push(`<span class="pill pill-consent-info" title="raised by the JENTIS client itself (pluginid ${escapeHtml(r.pluginId || '')}), not by a _jts.push">auto</span>`);
    else if (r.eventType === 'event') pills.push('<span class="pill pill-ee" title="_jts.push({ track: &quot;event&quot; }) — name in event_name">custom event</span>');
    else if (r.flags && r.flags.unknownCommand) pills.push(`<span class="pill pill-ee" title="pushed command not in the documented list: ${escapeHtml((r.pushedCommands || []).join(', '))}">unknown command</span>`);
    return pills.join('');
  }
  if (r.provider === 'seznam') {
    return '<span class="pill pill-seznam" title="Seznam Event Measurement (SEM) — sem.seznam.cz/rtgconv (loader l.seznam.cz/sul.js)">Seznam</span>';
  }
  if (r.provider === 'hubspot') {
    const pills = ['<span class="pill pill-hubspot" title="HubSpot — track.hubspot.com beacons (__ptq/__ptbe/__ptc) + Collected Forms">HubSpot</span>'];
    if (r.eventType === 'pageview') pills.push('<span class="pill pill-event" title="__ptq.gif — a page view">page view</span>');
    if (r.eventType === 'click')    pills.push('<span class="pill pill-event" title="__ptc.gif — a click / interaction on a tracked element">click</span>');
    if (r.eventType === 'form')     pills.push('<span class="pill pill-custom" title="Collected Forms — a scraped form submission (hscollectedforms.net)">collected form</span>');
    return pills.join('');
  }
  const pills = ['<span class="pill pill-ga4" title="Google Analytics 4">GA4</span>'];
  // For a taggrs hit the taggrsPill IS the transport indicator (like Stape b64),
  // so skip the native sub-pill to keep the card parallel: GA4 · taggrs.
  const sub = r._taggrs ? null : GA4_TRANSPORT_SUB[r.transport];
  if (sub) pills.push(`<span class="pill ${sub.cls}" title="${escapeHtml(sub.tip)}">${escapeHtml(sub.label)}</span>`);
  return pills.join('');
}

// Transport pill for a hit decrypted out of a taggrs custom-loader envelope. Sits
// next to the provider pill — the same slot as the Stape b64 sub-pill — because
// it describes the same thing: an obfuscated delivery the panel saw through.
function taggrsPill(r) {
  if (!r._taggrs) return '';
  const tip = `Decrypted from a taggrs custom-loader (AES-256-GCM) envelope sent to ${r._taggrs.host} — the real request was hidden as an opaque blob. See the detail for the encrypted original.`;
  return `<span class="pill pill-taggrs" title="${escapeHtml(tip)}">taggrs</span>`;
}

// Every provider shows revenue the same way; only the parameter names in the tip
// differ. `value` is a site-supplied string — a broken tag can send anything, so
// it is clipped like any other value-bearing pill.
function revenuePill(rev, tip, suffix = '') {
  const amount = `${escapeHtml(clip(rev.value))}${rev.currency ? ' ' + escapeHtml(clip(rev.currency, 8)) : ''}`;
  return `<span class="pill pill-conversion" title="${tip}">revenue: ${amount}${suffix}</span>`;
}

// Only trouble is marked; a hit without this pill is not claimed to be fine
// (Deep Capture hits carry no outcome at all).
function failurePill(r) {
  if (r._failure) {
    return `<span class="pill pill-fail" title="${escapeHtml(r._failure.detail)}">⚠ ${escapeHtml(r._failure.label)}</span>`;
  }
  if (r._partialFailure) {
    return `<span class="pill pill-fail-part" title="at least one mirror of this hit failed (${escapeHtml(r._partialFailure.label)}: ${escapeHtml(r._partialFailure.detail)}), another one got through">⚠ mirror: ${escapeHtml(r._partialFailure.label)}</span>`;
  }
  return '';
}

function flagPills(r) {
  const out = [];
  if (r.provider === 'meta') {
    const f = r.flags || {};
    if (r.signalType === 'config-no-event') {
      return '<span class="pill pill-consent-denied" title="Pixel init (signals/config) seen but no /tr/ event fired within 2s — likely Meta traffic-permission settings">no event sent</span>';
    }
    if (r.revenue) out.push(revenuePill(r.revenue, 'cd[value] / cd[currency]'));
    if (!r.standardEvent) out.push('<span class="pill pill-ee" title="Custom event (not a Meta standard event)">custom event</span>');
    if (f.dedup)          out.push('<span class="pill pill-event" title="eid present — event ID for CAPI deduplication">dedup</span>');
    if (f.cdCount)        out.push(`<span class="pill pill-ep" title="${f.cdCount} custom-data field(s): cd[...]">cd ×${f.cdCount}</span>`);
    return out.join('');
  }
  if (r.provider === 'uet') {
    const f = r.flags || {};
    if (f.consentEvent) out.push('<span class="pill pill-consent-info" title="evt=consent — a consent signal (Microsoft Consent Mode), not a tracking event">consent signal</span>');
    if (f.personalData) out.push('<span class="pill pill-em" title="evt=pid — payload is user data / enhanced conversions only">personal data</span>');
    if (f.custom)    out.push('<span class="pill pill-ee" title="Custom event (evt=custom) — typically a conversion goal">custom event</span>');
    if (f.ecommerce) out.push('<span class="pill pill-event" title="E-commerce fields present (prodid / pagetype / ecomm_*)">ecommerce</span>');
    if (r.revenue) out.push(revenuePill(r.revenue, 'Goal value (gv) / e-commerce total'));
    if (f.iframe) out.push('<span class="pill pill-ep" title="ifm=1 — fired inside an iframe">iframe</span>');
    if (f.spa)    out.push('<span class="pill pill-ep" title="spa=1 — single-page-app navigation">SPA</span>');
    return out.join('');
  }
  if (r.provider === 'tiktok') {
    const f = r.flags || {};
    if (!r.standardEvent) out.push('<span class="pill pill-ee" title="Custom event (not a TikTok standard event)">custom event</span>');
    if (f.dedup)          out.push('<span class="pill pill-event" title="event_id present — event ID for Events API deduplication">dedup</span>');
    if (f.ecommerce)      out.push('<span class="pill pill-event" title="E-commerce event with content/value data (properties.contents[])">ecommerce</span>');
    if (r.revenue) out.push(revenuePill(r.revenue, 'properties.value / currency'));
    if (f.invalidSignal) out.push('<span class="pill pill-consent-denied" title="TikTok flagged a sent identifier as invalid (signal_diagnostic_labels)">signal: invalid</span>');
    return out.join('');
  }
  if (r.provider === 'pinterest') {
    const f = r.flags || {};
    if (!r.standardEvent) out.push('<span class="pill pill-ee" title="Custom event (not a Pinterest standard event)">custom event</span>');
    if (f.dedup)          out.push('<span class="pill pill-event" title="ed.event_id present — event ID for Conversions API deduplication">dedup</span>');
    if (f.ecommerce)      out.push('<span class="pill pill-event" title="E-commerce event with value / line_items">ecommerce</span>');
    if (r.revenue) out.push(revenuePill(r.revenue, 'ed.value / currency'));
    if (f.cdCount)        out.push(`<span class="pill pill-ep" title="${f.cdCount} custom field(s) in ed">cd ×${f.cdCount}</span>`);
    if (f.isEu)          out.push('<span class="pill pill-consent-info" title="ad.is_eu — request originated in an EU/privacy region">EU</span>');
    return out.join('');
  }
  if (r.provider === 'googleads') {
    const f = r.flags || {};
    if (f.conversion && r.label) out.push(`<span class="pill pill-ee" title="conversion label — AW-${escapeHtml(String(r.convId))}/${escapeHtml(r.label)}">label: ${escapeHtml(clip(r.label))}</span>`);
    if (r.revenue) out.push(revenuePill(r.revenue, 'value / currency_code'));
    if (f.enhancedConversions) out.push('<span class="pill pill-em" title="Enhanced conversions active (capi / em / ec_mode)">EC</span>');
    if (r.productData && r.productData.id) {
      // A listing-page / basket fire sends the whole basket in one `id`. Naming
      // every product would run the pill off the card, so a list reads as a
      // count — the same call GA4's `items ×N` pill makes. The ids stay in the
      // "remarketing data (data)" detail block either way.
      const ids = idList(r.productData.id);
      const tip = `dynamic remarketing product (data: google_business_vertical / id): ${escapeHtml(r.productData.id)}`;
      const label = ids.length > 1 ? `items ×${ids.length}` : `item: ${escapeHtml(clip(ids[0] || r.productData.id))}`;
      out.push(`<span class="pill pill-ep" title="${tip}">${label}</span>`);
    }
    if (f.isEu) out.push('<span class="pill pill-consent-info" title="dma=1 — EU/EEA consent context">EU</span>');
    if (r._transports && r._transports.length > 1) {
      out.push(`<span class="pill pill-ud" title="transport mirrors folded into this card: ${escapeHtml(r._transports.join(' · '))}">×${r._transports.length} transports</span>`);
    }
    return out.join('');
  }
  if (r.provider === 'floodlight') {
    const f = r.flags || {};
    if (r.group) out.push(`<span class="pill pill-ee" title="activity GROUP tag (type) — advertiser-defined: ${escapeHtml(r.group)}">group: ${escapeHtml(clip(r.group))}</span>`);
    if (r.activityTag) out.push(`<span class="pill pill-event" title="activity tag (cat) — advertiser-defined: ${escapeHtml(r.activityTag)}">tag: ${escapeHtml(clip(r.activityTag))}</span>`);
    if (r.revenue) out.push(revenuePill(r.revenue, 'cost / value on the sales activity'));
    if (r.customVars) out.push(`<span class="pill pill-ep" title="custom Floodlight variables: ${escapeHtml(Object.keys(r.customVars).join(', '))}">u ×${Object.keys(r.customVars).length}</span>`);
    // Purpose markers read off the parameter set (see lib/floodlight.js): a fire
    // carrying gcl* click-linking is a Google Ads / Signals remarketing signal
    // riding the Floodlight endpoint, not a classic advertiser counter.
    if (f.googleAdsLinked) out.push(`<span class="pill pill-em" title="gcl* click-linking present (gclaw/gclgs/gclst/gcllp)${r.gclid ? ' — gclid ' + escapeHtml(r.gclid) : ''} — fired by gtag's Google Ads / Signals integration, not a CM360 conversion counter">Ads-linked</span>`);
    if (f.enhancedConversions) out.push('<span class="pill pill-em" title="em / user_data_mode — enhanced-conversions context (hashed user-data marker)">EC</span>');
    if (r.consent && r.consent.npa === '1') out.push('<span class="pill pill-consent-info" title="npa=1 — non-personalised ads">NPA</span>');
    if (r._transports && r._transports.length > 1) {
      out.push(`<span class="pill pill-ud" title="mirror requests folded into this card: ${escapeHtml(r._transports.join(' · '))}">×${r._transports.length} transports</span>`);
    }
    return out.join('');
  }
  if (r.provider === 'linkedin') {
    const f = r.flags || {};
    if (r._endpoint === 'wa') {
      if (f.signal)      out.push(`<span class="pill pill-event" title="signalType — the LinkedIn /wa/ signal: ${escapeHtml(f.signal)}">${escapeHtml(clip(f.signal))}</span>`);
      if (f.hashedEmail) out.push('<span class="pill pill-em" title="hem — SHA-256 of the email, sent in the /wa/ body (enhanced conversions PII)">hashed email</span>');
      if (f.liFat)       out.push('<span class="pill pill-ud" title="liFatId / liGiant — LinkedIn first-party ad-tracking id">li_fat</span>');
      if (r._transports && r._transports.length > 1) {
        out.push(`<span class="pill pill-ud" title="duplicate fires folded into this card: ${escapeHtml(r._transports.join(' · '))}">×${r._transports.length} transports</span>`);
      }
      return out.join('');
    }
    if (f.conversion) out.push(`<span class="pill pill-conversion" title="conversionId — the LinkedIn conversion rule id: ${escapeHtml(r.conversionId)}">conv id: ${escapeHtml(clip(r.conversionId))}</span>`);
    if (f.ipHash)     out.push('<span class="pill pill-em" title="e_ipv6 — encrypted client IP (sent to the px4 mirror)">IP hash</span>');
    if (f.dedup)      out.push(`<span class="pill pill-event" title="eventId present — event ID for Conversions API deduplication: ${escapeHtml(r.eventId)}">dedup</span>`);
    return out.join('');
  }
  if (r.provider === 'reddit') {
    const f = r.flags || {};
    if (f.custom)      out.push('<span class="pill pill-ee" title="Custom event (not a Reddit standard event) — name in m.customEventName">custom event</span>');
    if (f.dedup)       out.push('<span class="pill pill-event" title="m.transactionId / m.conversionId present — Conversions API deduplication">dedup</span>');
    if (r.revenue) out.push(revenuePill(r.revenue, 'm.value / m.valueDecimal + m.currency'));
    if (f.autoMatching) out.push('<span class="pill pill-ud" title="Auto-collected identifiers present (auto_em / auto_pn)">auto match</span>');
    if (f.externalId)   out.push('<span class="pill pill-ud" title="external_id present (hashed)">external_id</span>');
    if (f.optOut)       out.push('<span class="pill pill-consent-denied" title="opt_out=1">opt-out</span>');
    return out.join('');
  }
  if (r.provider === 'snapchat') {
    const f = r.flags || {};
    if (f.custom)  out.push('<span class="pill pill-ee" title="Custom event (not a Snapchat standard event)">custom event</span>');
    if (f.dedup)   out.push('<span class="pill pill-event" title="cdid present — client_deduplication_id (Conversions API dedup)">dedup</span>');
    if (f.dedupAuto) out.push('<span class="pill pill-ud" title="cdid generated by the pixel (@-…), not supplied by the site — the Conversions API cannot share it">cdid auto</span>');
    if (r.revenue) out.push(revenuePill(r.revenue, 'e_pr / e_cur'));
    if (f.ecommerce) out.push('<span class="pill pill-event" title="E-commerce fields present (e_*)">ecommerce</span>');
    return out.join('');
  }
  if (r.provider === 'taboola') {
    const f = r.flags || {};
    if (f.custom)    out.push('<span class="pill pill-ee" title="Custom event (not a Taboola standard event)">custom event</span>');
    if (r.revenue) out.push(revenuePill(r.revenue, 'revenue / currency on the conversion event'));
    if (r.orderId)  out.push(`<span class="pill pill-event" title="orderid on the make_purchase event: ${escapeHtml(r.orderId)}">order: ${escapeHtml(clip(r.orderId))}</span>`);
    return out.join('');
  }
  if (r.provider === 'outbrain') {
    const f = r.flags || {};
    if (f.custom && !f.pageView) out.push('<span class="pill pill-ee" title="Custom event (not a documented Outbrain standard event name)">custom event</span>');
    if (r.revenue) out.push(revenuePill(r.revenue, 'orderValue / currency'));
    if (r.orderId) out.push(`<span class="pill pill-event" title="orderId on the conversion: ${escapeHtml(r.orderId)}">order: ${escapeHtml(clip(r.orderId))}</span>`);
    if (r.channel) out.push(`<span class="pill pill-ep" title="cht — the channel the pixel fired through: ${escapeHtml(r.channel)}">via: ${escapeHtml(clip(r.channel))}</span>`);
    return out.join('');
  }
  if (r.provider === 'awin') {
    if (r.revenue) {
      out.push(revenuePill(r.revenue, r.revenue.computed ? 'derived basket total (Σ price×qty)' : 'sale amount',
        r.revenue.computed ? ' *' : ''));
    }
    if (r.orderRef) out.push(`<span class="pill pill-event" title="order reference (ref / c / orderRef): ${escapeHtml(r.orderRef)}">ref: ${escapeHtml(clip(r.orderRef))}</span>`);
    if (Array.isArray(r.products)) out.push(`<span class="pill pill-ep" title="products in the PLT basket (product_line)">items ×${r.products.length}</span>`);
    if (Array.isArray(r.parts) && r.parts.length > 1) out.push(`<span class="pill pill-ep" title="commission groups (parts / d): ${escapeHtml(r.parts.map(p => p.group + ':' + p.amount).join(' · '))}">${r.parts.length} groups</span>`);
    if (r.channel) out.push(`<span class="pill pill-ep" title="channel (ch): aw=Awin, na=not attributed, … — sent: ${escapeHtml(r.channel)}">ch: ${escapeHtml(clip(r.channel))}</span>`);
    if (r._transports && r._transports.length > 1) out.push(`<span class="pill pill-ud" title="transport mirrors folded into this card: ${escapeHtml(r._transports.join(' · '))}">×${r._transports.length} transports</span>`);
    return out.join('');
  }
  if (r.provider === 'hubspot') {
    const f = r.flags || {};
    if (f.customEvent) out.push('<span class="pill pill-ee" title="__ptbe.gif — a custom behavioral event (name in n)">custom event</span>');
    if (r.properties)  out.push(`<span class="pill pill-ep" title="event properties: _${escapeHtml(Object.keys(r.properties).join(', _'))}">props ×${Object.keys(r.properties).length}</span>`);
    if (f.form)        out.push('<span class="pill pill-em" title="contactFields (email / name / phone) submitted in CLEARTEXT via Collected Forms">contact fields</span>');
    else if (f.identify) out.push('<span class="pill pill-em" title="identify() data rides on this beacon (i=) — email / name in CLEARTEXT (HubSpot does not hash)">identify</span>');
    return out.join('');
  }
  if (r.provider === 'jentis') {
    const f = r.flags || {};
    if (f.ecommerce) out.push(`<span class="pill pill-event" title="e-commerce command (${escapeHtml((r.pushedCommands || []).join(' → '))}). Product/order VALUES only arrive if the site's JENTIS container maps them to variables.">ecommerce</span>`);
    if (f.itemCount) out.push(`<span class="pill pill-event" title="${f.itemCount} product(s), zipped from the container's product_* columns">items ×${f.itemCount}</span>`);
    if (r.eventGroup) out.push(`<span class="pill pill-ep" title="event_group">group: ${escapeHtml(clip(r.eventGroup))}</span>`);
    if (r.eventValue) out.push(`<span class="pill pill-ep" title="event_value">value: ${escapeHtml(clip(r.eventValue))}</span>`);
    if (f.propertyCount) out.push(`<span class="pill pill-ep" title="${f.propertyCount} field(s) the site's JENTIS container chose to send (property.*)">fields ×${f.propertyCount}</span>`);
    if (r._transports && r._transports.length > 1) {
      out.push(`<span class="pill pill-ud" title="the same document (_id) arrived ${r._transports.length}× — JENTIS sends pre-consent events again after the decision, with more fields; the richest copy is shown">sent ×${r._transports.length}</span>`);
    }
    return out.join('');
  }
  if (r.provider === 'seznam') {
    const f = r.flags || {};
    if (r.revenue) out.push(revenuePill(r.revenue, 'event_data.value / event_data.currency'));
    if (r.orderId) out.push(`<span class="pill pill-event" title="event_data.order_id: ${escapeHtml(r.orderId)}">order: ${escapeHtml(clip(r.orderId))}</span>`);
    if (f.itemCount) out.push(`<span class="pill pill-ep" title="${f.itemCount} item(s) in event_data.contents">items ×${f.itemCount}</span>`);
    return out.join('');
  }
  if (r.provider === 'openai') {
    const f = r.flags || {};
    const d = r.diagnostic;
    if (d && d.droppedCount) {
      const why = d.droppedReasons ? Object.entries(d.droppedReasons).map(([k, v]) => `${k}: ${v}`).join(' · ') : '';
      out.push(`<span class="pill pill-consent-denied" title="The SDK rejected ${d.droppedCount} event(s) before sending${why ? ' — ' + escapeHtml(why) : ''}. Reported by the pixel itself, not inferred.">${d.droppedCount} dropped</span>`);
    }
    if (r.revenue) out.push(revenuePill(r.revenue, 'data.amount / data.currency — amount arrives in the currency&#39;s smallest unit and is shown converted'));
    if (f.itemCount) out.push(`<span class="pill pill-ep" title="${f.itemCount} item(s) in data.contents">items ×${f.itemCount}</span>`);
    if (r.planId) out.push(`<span class="pill pill-ep" title="data.plan_id — the subscription / trial plan">plan: ${escapeHtml(clip(r.planId))}</span>`);
    if (f.optOut) out.push('<span class="pill pill-consent-denied" title="opt_out: true — sent, but excluded from personalization">opt out</span>');
    if (f.dedupeId) out.push(`<span class="pill pill-event" title="event_id supplied by the site (not an SDK uuid) — the dedup key shared with the Conversions API: ${escapeHtml(r.eventId)}">dedup id</span>`);
    if (r.clickId) out.push(`<span class="pill pill-ud" title="oppref — the ad click id captured from the landing URL and stored in the __oppref cookie: ${escapeHtml(r.clickId)}">oppref</span>`);
  }
  if (r._batch) {
    const tip = `Batched POST: this request carried ${r._batch.total} events, one per body line. This card is event ${r._batch.index} of ${r._batch.total} — the query parameters are shared by all of them.`;
    out.push(`<span class="pill pill-ud" title="${escapeHtml(tip)}">batch ${r._batch.index}/${r._batch.total}</span>`);
  }
  if (r.provider === 'openai') return out.join('');
  const f = r.flags;
  if (!f) return '';
  if (r.provider === 'ga4' && r.revenue) out.push(revenuePill(r.revenue, 'epn.value (ep.value) / cu'));
  if (r.provider === 'ga4' && r.transactionId) out.push(`<span class="pill pill-event" title="ep.transaction_id: ${escapeHtml(r.transactionId)}">order: ${escapeHtml(clip(r.transactionId))}</span>`);
  if (f.conversion)    out.push('<span class="pill pill-conversion" title="_c=1 — conversion / key event">conversion</span>');
  if (f.externalEvent) out.push('<span class="pill pill-ee" title="_ee=1 — external event (created via GA4 configuration)">external</span>');
  if (f.sessionStart)  out.push('<span class="pill pill-event" title="_ss=1 — session start">session start</span>');
  if (f.firstVisit)    out.push('<span class="pill pill-event" title="_fv=1 — first visit">first visit</span>');
  if (f.itemCount)     out.push(`<span class="pill pill-event" title="${f.itemCount} e-commerce item(s) in the pr1..prN payload">items ×${f.itemCount}</span>`);
  if (f.epCount)       out.push(`<span class="pill pill-ep" title="${f.epCount} custom event parameter(s): ep.* / epn.*">ep ×${f.epCount}</span>`);
  if (f.upCount)       out.push(`<span class="pill pill-ep" title="${f.upCount} user propert${f.upCount === 1 ? 'y' : 'ies'}: up.* / upn.*">up ×${f.upCount}</span>`);
  return out.join('');
}

const consentStateCls = (s) => s === 'granted' ? 'pill-consent-granted' : s === 'denied' ? 'pill-consent-denied' : 'pill-consent-unset';

function consentPills(r) {
  const out = [];
  if (r.provider === 'meta') {
    if (r.consent && r.consent.ldu) {
      out.push('<span class="pill pill-consent-unset" title="Limited Data Use active (data_processing_options / dpo)">LDU</span>');
    }
    return out.join('');
  }
  if (r.provider === 'uet') {
    // Always shown — the absence of asc (unset) is itself meaningful.
    const s = r.consent ? r.consent.adStorage : 'unset';
    const label = s === 'unset' ? 'consent: unset' : `ad: ${s}`;
    const tip = 'Microsoft Consent Mode (asc): G=granted, D=denied, absent=unset';
    out.push(`<span class="pill ${consentStateCls(s)}" title="${escapeHtml(tip)}">${escapeHtml(label)}</span>`);
    return out.join('');
  }
  if (r.provider === 'openai') {
    // Always shown: with this pixel the consent state is readable off every hit,
    // so a missing pill would be the odd case, not the normal one.
    const c = r.consent || {};
    const s = c.granted === true ? 'granted' : c.granted === false ? 'denied' : 'unset';
    // The pixel has no consent mode — one boolean, no purposes, no CMP hook —
    // and it defaults to granted. "granted" therefore means "the SDK was not
    // told to stop", which includes a site that never asked.
    const tip = c.source === 'diagnostic'
      ? 'Consent state reported by the SDK itself (oai::diagnostic → consent). The pixel defaults to granted, so this also reads "true" when the site never called oaiq("consent", …)'
      : c.granted === true
        ? 'Full payload (obref / user present) — the SDK strips those when consent is denied. It defaults to granted, so this does not prove the site asked'
        : c.granted === false
          ? 'Stripped, credential-less POST carrying a real event — the shape the SDK uses when consent was denied'
          : 'Credential-less POST carrying only a session marker — the SDK sends that shape either way, so this hit does not say';
    out.push(`<span class="pill ${consentStateCls(s)}" title="${escapeHtml(tip)}">consent: ${s === 'unset' ? 'unknown' : s}</span>`);
    return out.join('');
  }
  if (r.provider === 'jentis') {
    const c = r.consent;
    if (!c) return '';
    const n = c.counts;
    const tip = `Per-vendor consent (${c.source}): ${Object.entries(c.vendors).map(([v, s]) => `${v}=${s}`).join(', ')}. "ncm" is sent verbatim — what the JENTIS server does with it is not visible in the browser.`;
    const parts = [['granted', 'pill-consent-granted', `✓${n.granted}`], ['denied', 'pill-consent-denied', `✗${n.denied}`],
      ['ncm', 'pill-consent-unset', `ncm ${n.ncm}`], ['other', 'pill-consent-unset', `other ${n.other}`]].filter(([k]) => n[k]);
    // "vendors" leads whichever pill comes first, so a fully denied card still reads as consent.
    parts.forEach(([, cls, label], i) => out.push(`<span class="pill ${cls}" title="${escapeHtml(tip)}">${i ? '' : 'vendors '}${label}</span>`));
    return out.join('');
  }
  if (r.provider === 'seznam') {
    // consent_mode names the purposes in full; all five are in the detail.
    const c = r.consent;
    if (!c) return '';
    if (c.adStorage)        out.push(`<span class="pill ${consentStateCls(c.adStorage)}" title="consent_mode.ad_storage">ad: ${escapeHtml(c.adStorage)}</span>`);
    if (c.analyticsStorage) out.push(`<span class="pill ${consentStateCls(c.analyticsStorage)}" title="consent_mode.analytics_storage">analytics: ${escapeHtml(c.analyticsStorage)}</span>`);
    return out.join('');
  }
  const consent = r.consent;
  if (!consent) return '';
  if (consent.adStorage)        out.push(`<span class="pill ${consentStateCls(consent.adStorage)}" title="ad_storage (gcs)">ad: ${escapeHtml(consent.adStorage)}</span>`);
  if (consent.analyticsStorage) out.push(`<span class="pill ${consentStateCls(consent.analyticsStorage)}" title="analytics_storage (gcs)">analytics: ${escapeHtml(consent.analyticsStorage)}</span>`);
  return out.join('');
}

function summaryPills(r) {
  const ids = r.identifiers;
  const parts = [];
  for (const key of ['email', 'phone', 'name', 'address']) {
    if (ids && ids[key]) parts.push(`${ids[key]}× ${key}`);
  }
  const pills = [];
  if (parts.length) {
    pills.push(`<span class="pill pill-ud" title="Identifiers found in user data">${escapeHtml(parts.join(' · '))}</span>`);
  }
  if (r.provider === 'meta') {
    if (r.flags && r.flags.advancedMatching) {
      pills.push('<span class="pill pill-em" title="Advanced matching present (hashed ud[...] tokens)">adv. matching</span>');
    }
  } else if (r.provider === 'uet') {
    if (r.flags && r.flags.enhancedConv) {
      pills.push('<span class="pill pill-em" title="Enhanced conversions present (hashed identifiers in pid)">enhanced conv.</span>');
    }
  } else if (r.provider === 'tiktok') {
    if (r.flags && r.flags.externalId) {
      pills.push('<span class="pill pill-ud" title="external_id present in context.user">external_id</span>');
    }
    if (r.flags && r.flags.advancedMatching) {
      pills.push('<span class="pill pill-em" title="Advanced matching present (hashed identifiers in context.user)">adv. matching</span>');
    }
  } else if (r.provider === 'pinterest') {
    if (r.flags && r.flags.advancedMatching) {
      pills.push('<span class="pill pill-em" title="Enhanced match present (hashed identifiers in pd)">enhanced match</span>');
    }
  } else if (r.provider === 'googleads') {
    if (r.flags && r.flags.advancedMatching) {
      pills.push('<span class="pill pill-em" title="Enhanced conversions user data present (hashed em token)">enhanced match</span>');
    }
  } else if (r.provider === 'floodlight') {
    if (r.flags && r.flags.cleartextEmail) {
      pills.push('<span class="pill pill-ud" title="a custom Floodlight variable (u*) carries an email address in cleartext">cleartext email</span>');
    }
  } else if (r.provider === 'linkedin') {
    if (r.flags && r.flags.hashedEmail) {
      pills.push('<span class="pill pill-em" title="Enhanced conversions: hashed email (hem) sent in the /wa/ body">enhanced conv.</span>');
    }
  } else if (r.provider === 'reddit') {
    if (r.flags && r.flags.advancedMatching) {
      pills.push('<span class="pill pill-em" title="Advanced matching present (hashed em / pn / external_id)">adv. matching</span>');
    }
  } else if (r.provider === 'snapchat') {
    if (r.flags && r.flags.advancedMatching) {
      pills.push('<span class="pill pill-em" title="Advanced matching present (hashed u_* / l_* identifiers incl. geo/age)">adv. matching</span>');
    }
  } else if (r.provider === 'criteo') {
    if (r.flags && r.flags.cleartextEmail) {
      pills.push('<span class="pill pill-ud" title="setEmail sent the email address to Criteo in cleartext (not hashed)">cleartext email</span>');
    }
  } else if (r.provider === 'taboola') {
    if (r.flags && r.flags.hashedEmail) {
      pills.push('<span class="pill pill-em" title="unified_id — SHA-256 of the email (Taboola AudienceMatch identity), sent as a query param">hashed email</span>');
    }
  } else if (r.provider === 'openai') {
    // The two paths are worth telling apart: user.in is what the site chose to
    // send, user.fm/js/ht is what the SDK collected off the page by itself.
    if (r.flags && r.flags.autoMatching) {
      pills.push('<span class="pill pill-em" title="Automatic advanced matching: the SDK scraped identifiers off the page (form / JS / HTML), hashed them in-browser and sent them as user.fm / user.js / user.ht">auto matching</span>');
    }
    if (r.userData && Object.keys(r.userData).some((k) => k.startsWith('in.'))) {
      pills.push('<span class="pill pill-ud" title="user data passed to oaiq(&quot;init&quot;, { user }) by the site itself (user.in)">init user data</span>');
    }
  } else if (r.provider === 'seznam') {
    if (r.flags && r.flags.userData) {
      pills.push('<span class="pill pill-em" title="Identifiers in user_ids.user_data (set with SEM(&quot;updateUserData&quot;, …))">user data</span>');
    }
  } else if (r.em) {
    pills.push('<span class="pill pill-em" title="Request carries an em parameter (hashed enhanced-conversion identifiers)">em</span>');
  }
  return pills.join('');
}

// --- inline detail ---------------------------------------------------------

function paramRows(obj) {
  const keys = Object.keys(obj || {}).sort();
  if (!keys.length) return '';
  return keys.map(k => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(obj[k])}</td></tr>`).join('');
}

function kvTable(rows, cls = '') {
  return `<table class="det-table${cls ? ' ' + cls : ''}">${
    rows.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join('')}</table>`;
}

function section(title, inner) {
  return inner ? `<div class="det-section">${escapeHtml(title)}</div>${inner}` : '';
}

// Section titles keep each provider's useful context (which param carries the
// data, e.g. "(pd)" or "(context.user)") while sharing the "PII / " prefix so
// the block reads as one recognisable thing across all providers.
const PII_SECTION_TITLE = {
  ga4: 'PII / user data',
  meta: 'PII / user data (advanced matching)',
  uet: 'PII / user data (enhanced conversions)',
  tiktok: 'PII / user data (context.user)',
  pinterest: 'PII / enhanced match (pd)',
  googleads: 'PII / enhanced conversions (em)',
  floodlight: 'PII / custom variables (u*)',
  linkedin: 'PII / enhanced conversions (hem)',
  reddit: 'PII / user data (advanced + auto matching)',
  snapchat: 'PII / user data (advanced matching — incl. geo/age)',
  hubspot: 'PII / user data (identify — cleartext)',
  criteo: 'PII / user data (setEmail — cleartext)',
  taboola: 'PII / identity (unified_id)',
  openai: 'PII / user data (init vs. automatic matching)',
  seznam: 'PII / user data (user_ids.user_data)',
};

// The one place PII surfaces in the details: every user-data field a request
// carries, translated to its plain-language category, with the detected hash
// form. A terse note appears only when the form contradicts the algorithm the
// provider requires (algoNote). Meta additionally keeps its PII-free masked
// value. Reads only — no plaintext comparison, no validation.
function piiSection(r) {
  const ud = r.piiFields || r.userData;
  if (!ud || !Object.keys(ud).length) return '';
  const hasMask = Object.values(ud).some((f) => f.mask || f.normalizedMask);
  const head = hasMask
    ? '<tr><th>field</th><th>category</th><th>masked value</th><th>form</th></tr>'
    : '<tr><th>field</th><th>category</th><th>form</th></tr>';
  const rows = Object.entries(ud).map(([key, f]) => {
    const algo = ('algo' in f) ? f.algo : (f.hashed ? 'sha256' : null);
    const note = algoNote(r.provider, algo);
    let form = escapeHtml(algoLabel(algo));
    if (note) form += ` · <span class="pii-note">${escapeHtml(note)}</span>`;
    if (f.list) form += ` · ${f.list.length} value(s)`;
    const maskCell = hasMask ? `<td>${escapeHtml(f.mask || f.normalizedMask || '')}</td>` : '';
    return `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(f.label || key)}</td>${maskCell}<td>${form}</td></tr>`;
  }).join('');
  return section(PII_SECTION_TITLE[r.provider] || 'PII / user data',
    `<table class="det-table pii-table">${head}${rows}</table>`);
}

// GA4 e-commerce items (pr1..prN): one readable sub-table per product. Custom
// item params and any unknown codes are shown too, so nothing the request
// carried is hidden.
function ga4ItemsSection(items, currency) {
  if (!Array.isArray(items) || !items.length) return '';
  const cur = currency ? ` ${currency}` : '';
  return items.map((it, i) => {
    const rows = [];
    for (const [label, val] of Object.entries(it.fields)) {
      const shown = (label === 'price' && val) ? `${val}${cur}` : val;
      rows.push([label, shown]);
    }
    for (const [k, v] of Object.entries(it.custom)) rows.push([`custom: ${k}`, v]);
    for (const [code, v] of Object.entries(it.unknown)) rows.push([`? unknown (${code})`, v]);
    const name = it.fields.item_name || it.fields.item_id || `item ${i + 1}`;
    return section(`item ${i + 1}: ${name}`, kvTable(rows));
  }).join('');
}

function detailHtml(r) {
  let meta, extras = '';

  if (r.provider === 'meta' && r.signalType === 'config-no-event') {
    meta = [
      ['pixel id (id)', r.id],
      ['domain', r.domain],
      ['CAPI opt-in', r.capiOptin ? 'yes (optin_meta_enabled_capi)' : 'no'],
      ['pixel version (v)', r.version],
    ].filter(([, v]) => v != null && v !== '');
    const help = 'https://www.facebook.com/business/help/572690630080597';
    extras = section('Why this card',
      `<div class="det-note">The pixel fetched its config (signals/config) but sent no event ` +
      `(no PageView/conversion) within 2&nbsp;s. The most common cause is the pixel's ` +
      `traffic-permission settings blocking this domain — see ` +
      `<a href="${escapeHtml(help)}" target="_blank" rel="noopener">Meta&nbsp;Help</a>. ` +
      `Other possible causes: the event was never triggered, or consent was not granted.</div>`);
    return `<div class="ev-detail" hidden>${kvTable(meta)}${extras}</div>`;
  }

  if (r.provider === 'meta') {
    meta = [
      ['event (ev)', r.ev], ['pixel id (id)', r.id],
      ['transport', r.transport], ['method', r.method],
      ['source lib (a)', r.sourceLib], ['event id (eid)', r.eid],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.consent) {
      const rows = [['Limited Data Use', r.consent.ldu ? 'active' : 'inactive']];
      if (r.consent.dpo != null)     rows.push(['dpo', r.consent.dpo]);
      if (r.consent.country != null) rows.push(['country (dpoco)', r.consent.country]);
      if (r.consent.state != null)   rows.push(['state (dpost)', r.consent.state]);
      extras += section('Consent', kvTable(rows));
    }
    extras += piiSection(r);
    if (r.customData && Object.keys(r.customData).length) {
      extras += section('custom data (cd)', `<table class="det-table">${paramRows(r.customData)}</table>`);
    }
  } else if (r.provider === 'uet') {
    meta = [
      ['event type (evt)', r.evt], ['consent source (src)', r.src], ['UET tag id (ti)', r.ti],
      ['transport', r.transport], ['method', r.method],
      ['tag manager (tm)', r.tagManager], ['message id (mid)', r.mid],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    const evRows = [];
    if (r.ec != null) evRows.push(['category (ec)', r.ec]);
    if (r.ea != null) evRows.push(['action (ea)', r.ea]);
    if (r.el != null) evRows.push(['label (el)', r.el]);
    if (r.ev != null) evRows.push(['value (ev)', r.ev]);
    if (r.revenue)    evRows.push(['revenue (gv/gc)', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]);
    if (evRows.length) extras += section('Event', kvTable(evRows));

    if (r.ecommerce) extras += section('e-commerce', `<table class="det-table">${paramRows(r.ecommerce)}</table>`);

    // Consent is always shown — the absence of asc (unset) is meaningful.
    const cRows = [['ad_storage', (r.consent && r.consent.adStorage) || 'unset']];
    if (r.consent && r.consent.asc != null) cRows.push(['asc', r.consent.asc]);
    if (r.consent && r.consent.cdb != null) cRows.push(['cdb', r.consent.cdb]);
    extras += section('Consent', kvTable(cRows));

    extras += piiSection(r);
  } else if (r.provider === 'tiktok') {
    meta = [
      ['event', r.event], ['pixel code', r.code],
      ['transport', r.transport], ['method', r.method],
      ['event id (dedup)', r.eventId], ['message id', r.messageId],
      ['library', r.library],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    extras += piiSection(r);

    if (r.ecommerce) {
      const e = r.ecommerce;
      const rows = [];
      if (e.value != null)       rows.push(['value', `${e.value}${e.currency ? ' ' + e.currency : ''}`]);
      if (e.contentType)         rows.push(['content_type', e.contentType]);
      if (e.query)               rows.push(['query', e.query]);
      if (e.contentIds)          rows.push(['content_ids', e.contentIds.join(', ')]);
      if (rows.length) extras += section('e-commerce (properties)', kvTable(rows));
      if (Array.isArray(e.contents) && e.contents.length) {
        const items = e.contents.map((it) => {
          const name = it.name || it.id || '?';
          const price = it.price != null ? ` @ ${it.price}${e.currency ? ' ' + e.currency : ''}` : '';
          const qty = it.quantity != null ? ` × ${it.quantity}` : '';
          return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(`${it.id != null ? '#' + it.id : ''}${qty}${price}`)}</td></tr>`;
        }).join('');
        extras += section(`contents (${e.contents.length})`, `<table class="det-table">${items}</table>`);
      }
    }

    // TikTok's own data-quality verdict — surfaced verbatim (reading parameters,
    // not validating). Invalid signals carry the reason and whether TikTok offered
    // a corrected hash.
    if (r.diagnostics) {
      const sigRows = (r.diagnostics.signals || []).map((s) => {
        const detail = [
          s.abnormal ? s.abnormal.join(', ') : '',
          s.suggested ? 'suggested value provided' : '',
        ].filter(Boolean).join(' · ');
        return `<tr><td>${escapeHtml(s.field)}</td><td>${escapeHtml(s.label)}${detail ? ' — ' + escapeHtml(detail) : ''}</td></tr>`;
      }).join('');
      if (sigRows) extras += section('signal diagnostics (TikTok verdict)', `<table class="det-table">${sigRows}</table>`);
      if (r.diagnostics.identityParams) {
        const ipRows = Object.entries(r.diagnostics.identityParams).map(([k, v]) =>
          `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(Array.isArray(v) ? v.join(', ') : String(v))}</td></tr>`).join('');
        extras += section('identity params (_inspection)', `<table class="det-table">${ipRows}</table>`);
      }
    }
  } else if (r.provider === 'pinterest') {
    meta = [
      ['event', r.event], ['event (raw)', r.eventRaw && r.eventRaw !== r.event ? r.eventRaw : null],
      ['tag id (tid)', r.tid], ['transport', r.transport], ['method', r.method],
      ['event id (dedup)', r.eventId],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    extras += piiSection(r);
    if (r.pinUnauth || (r.aemEligible && r.aemEligible.length)) {
      const rows = [];
      if (r.pinUnauth)                       rows.push(['pin_unauth', r.pinUnauth]);
      if (r.aemEligible && r.aemEligible.length) rows.push(['aem_eligible_list', r.aemEligible.join(', ')]);
      extras += section('pd extras', kvTable(rows));
    }

    if (r.ecommerce) {
      const e = r.ecommerce;
      const rows = [];
      if (e.value != null)     rows.push(['value', `${e.value}${e.currency ? ' ' + e.currency : ''}`]);
      if (e.orderId)           rows.push(['order_id', e.orderId]);
      if (e.orderQuantity)     rows.push(['order_quantity', e.orderQuantity]);
      if (e.promoCode)         rows.push(['promo_code', e.promoCode]);
      if (e.searchQuery)       rows.push(['search_query', e.searchQuery]);
      if (e.contentIds)        rows.push(['content_ids', e.contentIds.join(', ')]);
      if (rows.length) extras += section('e-commerce (ed)', kvTable(rows));
      if (Array.isArray(e.lineItems) && e.lineItems.length) {
        const items = e.lineItems.map((it) => {
          const name = it.name || it.id || '?';
          const price = it.price != null ? ` @ ${it.price}${e.currency ? ' ' + e.currency : ''}` : '';
          const qty = it.quantity != null ? ` × ${it.quantity}` : '';
          const cat = it.category ? ` (${it.category})` : '';
          return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(`${it.id != null ? '#' + it.id : ''}${qty}${price}${cat}`)}</td></tr>`;
        }).join('');
        extras += section(`line items (${e.lineItems.length})`, `<table class="det-table">${items}</table>`);
      }
    }

    if (r.customData && Object.keys(r.customData).length) {
      extras += section('custom data (ed)', `<table class="det-table">${paramRows(r.customData)}</table>`);
    }
  } else if (r.provider === 'googleads') {
    meta = [
      ['signal', r.signalType],
      ['event (en)', r.event],
      ['conversion id', r.accountId],
      ['label', r.label],
      ['conversion type (bttype)', r.bttype],
      ['order id (oid)', r.oid],
      ['transport', r.transport], ['method', r.method],
      ['enhanced conversions', r.flags && r.flags.enhancedConversions ? 'active (capi / em / ec_mode)' : null],
      ['ec session id (ecsid)', r.ecsid],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      extras += section('revenue', kvTable([['value', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]]));
    }
    if (r._transports && r._transports.length) {
      extras += section(`transports (${r._transports.length})`, kvTable([['endpoints', r._transports.join(' · ')]]));
    }
    extras += piiSection(r);
    if (r.emd) extras += section('match diagnostics (emd)', kvTable([['emd', r.emd]]));
    if (Array.isArray(r.items) && r.items.length) {
      const rows = r.items.map((it) =>
        `<tr><td>${escapeHtml(it.sku || '?')}</td><td>${escapeHtml(`${it.price || ''}${it.quantity ? ' × ' + it.quantity : ''}`)}</td></tr>`).join('');
      extras += section(`line items (${r.items.length})`, `<table class="det-table">${rows}</table>`);
    }
    if (r.productData) extras += section('remarketing data (data)', `<table class="det-table">${paramRows(r.productData)}</table>`);
    if (r.contextData) extras += section('conversion context (data)', `<table class="det-table">${paramRows(r.contextData)}</table>`);

    if (r.consent) {
      const rows = [];
      if (r.consent.gcs) rows.push(['gcs', r.consent.gcs]);
      if (r.consent.gcd) rows.push(['gcd', r.consent.gcd]);
      if (Array.isArray(r.consent.gcdDecoded)) {
        for (const p of r.consent.gcdDecoded) rows.push([p.purpose, p.text]);
      }
      if (r.consent.dma != null) rows.push(['dma', r.consent.dma]);
      if (r.consent.npa != null) rows.push(['npa', r.consent.npa]);
      extras += section('Consent', kvTable(rows));
    }
  } else if (r.provider === 'floodlight') {
    meta = [
      ['event (type/cat)', r.event],
      ['activity kind', r.signalType === 'measurement' ? 'measurement (Google tag ccm/collect, no activity)' : (r.flags && r.flags.sales ? 'sales (has value)' : 'counter')],
      ['floodlight config (src)', r.advertiserId],
      ['activity group (type)', r.group],
      ['activity tag (cat)', r.activityTag],
      ['ordinal (ord)', r.ord],
      ['quantity (qty)', r.quantity],
      ['DoubleClick id (auiddc)', r.dcUserId],
      ['Google Ads click (gclaw)', r.gclid],
      ['fired via', r.flags && r.flags.googleAdsLinked ? 'Google Ads / Signals (gtag)' : (r.customVars ? 'advertiser activity (custom vars)' : null)],
      ['transport', r.transport], ['method', r.method],
      [r.signalType === 'measurement' ? 'page url (dl)' : 'page url (~oref)', r.pageUrl],
      ['page title (dt)', r.title],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      extras += section('revenue', kvTable([['value', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]]));
    }
    if (r._transports && r._transports.length > 1) {
      extras += section(`transports (${r._transports.length})`, kvTable([['mirrors', r._transports.join(' · ')]]));
    }
    extras += piiSection(r);
    if (r.customVars && Object.keys(r.customVars).length) {
      extras += section(`custom variables (${Object.keys(r.customVars).length})`, `<table class="det-table">${paramRows(r.customVars)}</table>`);
    }
    if (r.consent) {
      const rows = [];
      if (r.consent.gcs) rows.push(['gcs', r.consent.gcs]);
      if (r.consent.gcd) rows.push(['gcd', r.consent.gcd]);
      if (Array.isArray(r.consent.gcdDecoded)) {
        for (const p of r.consent.gcdDecoded) rows.push([p.purpose, p.text]);
      }
      if (r.consent.dma != null) rows.push(['dma', r.consent.dma]);
      if (r.consent.npa != null) rows.push(['npa', r.consent.npa]);
      if (r.consent.gpp) rows.push(['gpp', r.consent.gpp]);
      if (r.consent.gppSid) rows.push(['gpp_sid', r.consent.gppSid]);
      extras += section('Consent', kvTable(rows));
    }
  } else if (r.provider === 'linkedin' && r._endpoint === 'wa') {
    meta = [
      ['signal type', r.signalType], ['partner id (pid)', r.pid],
      ['page title', r.pageTitle], ['page url', r.pageUrl],
      ['transport', r.transport], ['method', r.method],
      ['version (scriptVersion)', r.version], ['time', r.time],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    extras += piiSection(r);
    if (r.liFatId || r.liGiant) {
      const rows = [];
      if (r.liFatId) rows.push(['liFatId', r.liFatId]);
      if (r.liGiant) rows.push(['liGiant', r.liGiant]);
      extras += section('LinkedIn ad-tracking ids', kvTable(rows));
    }
    if (r._transports && r._transports.length > 1) {
      extras += section(`transports (${r._transports.length})`, kvTable([['fires', r._transports.join(' · ')]]));
    }
    if (r.waPayload) {
      extras += section('full decoded payload',
        `<pre class="det-dump">${escapeHtml(JSON.stringify(r.waPayload, null, 2))}</pre>`);
    }
  } else if (r.provider === 'linkedin') {
    meta = [
      ['event', r.eventName], ['partner id (pid)', r.pid],
      ['conversion id', r.conversionId], ['event id (dedup)', r.eventId],
      ['transport', r.transport], ['method', r.method],
      ['tag manager (tm)', r.tagManager], ['version (v)', r.version],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r._transports && r._transports.length) {
      extras += section(`transports (${r._transports.length})`, kvTable([['mirrors', r._transports.join(' · ')]]));
    }
    if (r.ipHash) {
      extras += section('encrypted IP (e_ipv6)', kvTable([['e_ipv6', r.ipHash]]));
    }
  } else if (r.provider === 'reddit') {
    meta = [
      ['event', r.event], ['pixel id (id)', r.pixelId],
      ['custom event name', r.customEventName],
      ['transport', r.transport], ['method', r.method],
      ['integration', r.integration], ['version (v)', r.version],
      ['page url', r.pageUrl],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      extras += section('revenue', kvTable([['value', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]]));
    }
    extras += piiSection(r);
    const convRows = [];
    if (r.transactionId) convRows.push([`transaction id (m.transactionId${r.conversion && r.conversion.transactionIdAlgo ? `, ${r.conversion.transactionIdAlgo}` : ''})`, r.transactionId]);
    if (r.conversionId)  convRows.push([`conversion id (m.conversionId${r.conversion && r.conversion.conversionIdAlgo ? `, ${r.conversion.conversionIdAlgo}` : ''})`, r.conversionId]);
    if (r.conversion && r.conversion.products) convRows.push(['products (m.products)', r.conversion.products]);
    if (convRows.length) extras += section('conversion (m.*)', kvTable(convRows));
  } else if (r.provider === 'snapchat') {
    meta = [
      ['event', r.event], ['pixel id (pid)', r.pixelId],
      ['transport', r.transport], ['method', r.method],
      ['integration', r.integration], ['version (v)', r.version],
      ['client id (u_c1)', r.clientId], ['session id (u_scsid)', r.sessionId], ['pixel uuid (u_sclid, not the ad click id)', r.clickId],
      ['dedup id (cdid)', r.dedupId && r.flags && r.flags.dedupAuto ? `${r.dedupId} (generated by the pixel)` : r.dedupId],
      ['page url', r.pageUrl], ['referrer', r.referrer],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      extras += section('revenue', kvTable([['value', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]]));
    }
    extras += piiSection(r);
    if (r.ecommerce) {
      const e = r.ecommerce;
      const rows = [];
      if (e.transactionId) rows.push(['transaction id', e.transactionId]);
      if (e.numItems)      rows.push(['number of items', e.numItems]);
      if (e.category)      rows.push(['category', e.category]);
      if (Array.isArray(e.itemIds)) rows.push(['item ids', e.itemIds.join(', ')]);
      if (Array.isArray(e.brands))  rows.push(['brands', e.brands.join(', ')]);
      if (e.searchString)  rows.push(['search string', e.searchString]);
      if (e.description)   rows.push(['description', e.description]);
      if (rows.length) extras += section('e-commerce (e_*)', kvTable(rows));
    }
    if (r.extras && Object.keys(r.extras).length) {
      extras += section('purchase extras', `<table class="det-table">${paramRows(r.extras)}</table>`);
    }
  } else if (r.provider === 'hubspot') {
    const TYPE_LABEL = {
      pageview: 'page view (__ptq.gif)',
      event: 'custom event (__ptbe.gif)',
      click: 'click / interaction (__ptc.gif)',
      form: 'collected form submit (hscollectedforms.net)',
    };
    meta = [
      ['type', TYPE_LABEL[r.eventType] || r.eventType],
      ['event name (n)', r.eventNameRaw],
      ['hub id (a)', r.accountId],
      ['form id', r.formId], ['form type', r.formType],
      ['transport', r.transport], ['method', r.method],
      [r.eventType === 'form' ? 'user token (utk)' : 'visitor id (vi)', r.visitorId], ['version', r.version],
      ['page title', r.pageTitle], ['page url', r.pageUrl],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    extras += piiSection(r);
    if (r.click) {
      const rows = [];
      if (r.click.tag)          rows.push(['element', `<${r.click.tag.toLowerCase()}>`]);
      if (r.click.text)         rows.push(['text', r.click.text]);
      if (r.click.href)         rows.push(['link href', r.click.href]);
      if (r.click.elementClass) rows.push(['class', r.click.elementClass]);
      rows.push(['navigation', r.click.isNavigation ? 'yes' : 'no']);
      extras += section('click target (_hs_*)', kvTable(rows));
    }
    if (r.formValues && Object.keys(r.formValues).length) {
      extras += section('form values (submitted)', `<table class="det-table">${paramRows(r.formValues)}</table>`);
    }
    if (r.properties) {
      extras += section('event properties (_*)', `<table class="det-table">${paramRows(r.properties)}</table>`);
    }
  } else if (r.provider === 'criteo') {
    meta = [
      ['event', r.event], ['event code', r.eventCode], ['account (a)', r.account],
      ['transport', r.transport], ['method', r.method], ['OneTag version (v)', r.version],
      ['transaction id', r.transactionId], ['category', r.category], ['currency', r.currency],
      ['page url (fu)', r.pageUrl], ['referrer (pu)', r.referrer], ['event id (ceid)', r.eventId],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      const val = `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`;
      // Criteo sends no order total — for cart/basket/transaction the value is
      // derived (Σ items), labelled so it isn't mistaken for a sent parameter.
      extras += section('revenue', kvTable([[r.revenue.computed ? 'value (computed — Σ items)' : 'value', val]]));
    }
    if (r.items && r.items.length) {
      const rows = r.items.map((it, i) => [`item ${i + 1}`,
        [it.id ? `id ${it.id}` : null, it.price ? `price ${it.price}${r.currency ? ' ' + r.currency : ''}` : null, it.quantity ? `×${it.quantity}` : null].filter(Boolean).join('  ·  ')]);
      extras += section(`products (${r.items.length})`, kvTable(rows));
    }
    extras += piiSection(r);
    if (r.consent) {
      const rows = [];
      if (r.consent.gpp)       rows.push(['GPP string', r.consent.gpp]);
      if (r.consent.gppSid)    rows.push(['GPP section id', r.consent.gppSid]);
      if (r.consent.usPrivacy) rows.push(['US Privacy (cs)', r.consent.usPrivacy]);
      if (rows.length) extras += section('Consent', kvTable(rows));
    }
    // The full slot list makes the multi-event batching + technical exd/dis visible.
    if (Array.isArray(r.slots) && r.slots.length) {
      extras += section('OneTag events (slots p0..pN)', kvTable(r.slots.map((s) => [s.code, s.name])));
    }
    if (r.sharedCookies) {
      extras += section('shared cookies (sc)', kvTable([['sc', r.sharedCookies]]));
    }
  } else if (r.provider === 'taboola') {
    meta = [
      ['event', r.event],
      ['shape', r.shape === 'pageview' ? 'page view (/trc/3/json)' : 'event (/log/3)'],
      ['standard event', r.standardEvent ? 'yes' : (r.flags && r.flags.engagement ? 'no (engagement telemetry)' : 'no (custom)')],
      ['Taboola account', r.account],
      ['user id (ui)', r.userId],
      ['transport', r.transport], ['method', r.method],
      ['client version (cv)', r.version],
      ['page url', r.pageUrl], ['referrer', r.referrer],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      const rows = [['value', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]];
      if (r.orderId)  rows.push(['order id', r.orderId]);
      if (r.quantity) rows.push(['quantity', r.quantity]);
      extras += section('conversion', kvTable(rows));
    }
    if (r.consent) {
      const rows = [];
      if (r.consent.cmp)        rows.push(['CMP (cbp)', `${r.consent.cmp}${r.consent.cmpVersion ? ' v' + r.consent.cmpVersion : ''}`]);
      if (r.consent.tcf)        rows.push(['TCF string (tcs)', r.consent.tcf]);
      if (r.consent.usPrivacy)  rows.push(['US Privacy (ccpaPs)', r.consent.usPrivacy]);
      extras += section('Consent', kvTable(rows));
    }
    extras += piiSection(r);
  } else if (r.provider === 'outbrain') {
    meta = [
      ['event (name)', r.event],
      ['kind', r.flags && r.flags.pageView ? 'page view' : (r.standardEvent ? 'standard event' : 'custom event')],
      ['marketer id', r.account],
      ['transport', r.transport], ['method', r.method],
      ['channel (cht)', r.channel], ['zone', r.zone],
      ['obApi version', r.apiVersion], ['pixel build (obtpVersion)', r.pixelVersion],
      ['page url (dl)', r.pageUrl], ['referrer', r.referrer], ['previous page (pRef)', r.previousPage],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      const rows = [['value', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]];
      if (r.orderId) rows.push(['order id', r.orderId]);
      extras += section('conversion', kvTable(rows));
    }
  } else if (r.provider === 'awin') {
    meta = [
      ['type', r.shape === 'plt' ? 'product-level tracking (basket.php)' : (r.shape === 'landing' ? 'affiliate landing (alt.php)' : 'sale / conversion (sread)')],
      ['Awin merchant (MID)', r.merchantId],
      ['order reference', r.orderRef],
      ['amount', r.revenue && !r.revenue.computed ? `${r.revenue.value}${r.currency ? ' ' + r.currency : ''}` : null],
      ['channel (ch)', r.channel],
      ['voucher (vc)', r.voucher],
      ['test mode', r.testMode ? 'yes (no real commission)' : null],
      ['tracking type (tt)', r.trackingType], ['tracking version (tv)', r.trackingVersion],
      ['click checksum (cks)', r.clickChecksum],
      ['transport', r.transport], ['method', r.method],
      ['page / landing url', r.pageUrl || r.relayedUrl],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (Array.isArray(r.parts) && r.parts.length) {
      extras += section('commission groups (parts)', kvTable(r.parts.map((p) => [p.group, p.amount != null ? p.amount : ''])));
    }
    if (r.revenue && r.revenue.computed) {
      extras += section('basket total', kvTable([['value (computed — Σ price×qty)', r.revenue.value]]));
    }
    if (Array.isArray(r.products) && r.products.length) {
      const rows = r.products.map((p, i) => {
        const bits = [p.id ? `#${p.id}` : null, p.sku ? `sku ${p.sku}` : null,
          p.price ? `${p.price}` : null, p.quantity ? `×${p.quantity}` : null,
          p.commissionGroup ? `grp ${p.commissionGroup}` : null, p.category || null].filter(Boolean).join('  ·  ');
        return [`${i + 1}. ${p.name || p.id || '?'}`, bits];
      });
      extras += section(`products (${r.products.length})`, kvTable(rows));
    }
    if (r._transports && r._transports.length > 1) {
      extras += section(`transports (${r._transports.length})`, kvTable([['mirrors', r._transports.join(' · ')]]));
    }
  } else if (r.provider === 'jentis') {
    const KIND = { consent: 'consent document', plugin: 'raised by the JENTIS client (no _jts.push)', event: 'custom event (_jts.push track: event)', command: 'data layer command (_jts.push)' };
    meta = [
      ['event', r.event],
      ['kind', KIND[r.eventType]],
      ['pushed commands (jtspushedcommands)', r.pushedCommands ? r.pushedCommands.join(' → ') : null],
      ['pluginid', r.pluginId],
      ['event group', r.eventGroup], ['event value', r.eventValue],
      ['account', r.account],
      ['document', `${r.documentType}${r.action ? ' / ' + r.action : ''}${r.docId ? ' · _id ' + r.docId : ''}`],
      ['request type', r.requestType],
      ['host', r.host], ['method', r.method],
      ['page url', r.pageUrl],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.consent) {
      const rows = Object.entries(r.consent.vendors).map(([v, s]) => [v, r.consentModes && r.consentModes[v] != null ? `${s}  ·  consent mode ${r.consentModes[v]}` : s]);
      extras += section(`Consent per vendor (${r.consent.source})`, kvTable(rows));
    }
    if (Array.isArray(r.products) && r.products.length) {
      // Head fields up front, every other non-empty column after — nothing is dropped.
      const HEAD = ['id', 'price', 'quantity', 'brand', 'variant', 'type'];
      const rows = r.products.map((p, i) => {
        const head = [p.id ? `#${p.id}` : null, p.price || null, p.quantity ? `×${p.quantity}` : null,
          p.brand || null, p.variant || null, p.type || null].filter(Boolean);
        const rest = Object.entries(p).filter(([k]) => !HEAD.includes(k) && k !== 'name').map(([k, v]) => `${k}: ${v}`);
        return [`${i + 1}. ${p.name || p.id || '?'}`, [...head, ...rest].join('  ·  ')];
      });
      extras += section(`products (${r.products.length}) — from the product_* columns`, kvTable(rows, 'det-items'));
    }
    if (r.properties) {
      extras += section('fields sent by the container (property.*)', kvTable(Object.entries(r.properties).sort(([a], [b]) => a.localeCompare(b))));
    }
    if (r.flags && r.flags.ecommerce && !r.products && !r.properties) {
      extras += section('e-commerce',
        '<div class="det-note">Only the command arrived. JENTIS sends just the variables configured in the site\'s container — ' +
        'product ids, prices or the order id show up here only if the container maps them.</div>');
    }
    if (r._transports && r._transports.length > 1) {
      extras += section(`sent ${r._transports.length}×`, kvTable([['copies', r._transports.join(' · ')]]));
    }
  } else if (r.provider === 'seznam') {
    meta = [
      ['event (event_name)', r.event],
      ['event type', r.eventType],
      ['SEM ID (sem_id)', r.semId],
      ['order id (order_id)', r.orderId],
      ['page view id (pvid)', r.pageViewId],
      ['device id (udid)', r.deviceId],
      ['sid', r.sid],
      ['library (api)', r.library],
      ['schema version', r.schemaVersion],
      ['transport', r.transport], ['method', r.method],
      ['page url (event_url)', r.pageUrl],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      extras += section('value', kvTable([['value', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`]]));
    }
    if (Array.isArray(r.contents) && r.contents.length) {
      const rows = r.contents.map((c, i) => {
        const bits = [
          c.id ? `#${c.id}` : null,
          c.quantity ? `×${c.quantity}` : null,
          c.unitPrice ? `unit price ${c.unitPrice}` : null,
          c.category || null,
        ].filter(Boolean).join('  ·  ');
        return [`${i + 1}. ${c.name || c.id || '?'}`, bits];
      });
      extras += section(`contents (${r.contents.length})`, kvTable(rows, 'det-items'));
    }
    if (r.otherData) {
      extras += section('other event_data fields', kvTable(Object.entries(r.otherData)));
    }
    if (r.consent) {
      const LABEL = { adStorage: 'ad_storage', adUserData: 'ad_user_data', adPersonalization: 'ad_personalization', analyticsStorage: 'analytics_storage', functionalityStorage: 'functionality_storage' };
      extras += section('Consent (consent_mode)', kvTable(Object.entries(r.consent).map(([k, v]) => [LABEL[k] || k, v])));
    }
    extras += piiSection(r);
  } else if (r.provider === 'openai') {
    const KIND = { 'oai::diagnostic': 'SDK diagnostic (not a marketing event)', 'openai::sdk_init': 'SDK lifecycle (not a marketing event)' };
    meta = [
      ['event', r.event],
      ['event type', r.eventType !== r.event ? r.eventType : null],
      ['kind', KIND[r.eventType] || (r.flags && r.flags.custom ? 'custom event' : (r.flags && r.flags.standardEvent ? 'standard event' : 'unknown event name'))],
      ['data shape (data.type)', r.dataType],
      ['pixel id (pid)', r.pixelId],
      ['event id', r.eventId],
      ['plan id', r.planId],
      ['opt out', r.optOut ? 'yes — excluded from personalization' : null],
      ['browser ref (obref)', r.browserRef],
      ['click id (oppref)', r.clickId],
      ['sdk (st / sv)', r.sdkType ? `${r.sdkType} ${r.sdkVersion || ''}`.trim() : null],
      ['transport', r.transport], ['method', r.method],
      ['page url (source_url)', r.pageUrl], ['referrer (referrer_url)', r.referrer],
      ['request url', r.effectiveUrl],
    ].filter(([, v]) => v != null && v !== '');

    if (r.revenue) {
      extras += section('value', kvTable([
        ['amount', `${r.revenue.value}${r.revenue.currency ? ' ' + r.revenue.currency : ''}`],
        ['raw (smallest currency unit)', String(r.revenue.minor)],
      ]));
    }
    if (Array.isArray(r.contents) && r.contents.length) {
      const rows = r.contents.map((c, i) => {
        const bits = [
          c.id ? `#${c.id}` : null,
          c.contentType || null,
          c.quantity ? `×${c.quantity}` : null,
          c.amountText ? `${c.amountText}${c.currency ? ' ' + c.currency : ''}` : null,
        ].filter(Boolean).join('  ·  ');
        return [`${i + 1}. ${c.name || c.id || '?'}`, bits];
      });
      extras += section(`contents (${r.contents.length})`, kvTable(rows));
    }

    const c = r.consent || {};
    extras += section('Consent', kvTable([
      ['state', c.granted === true ? 'granted' : c.granted === false ? 'denied' : 'not stated by this hit'],
      ['read from', c.source === 'diagnostic' ? 'the SDK diagnostic event' : c.source === 'transport' ? 'the request shape' : '—'],
      ['credentials', c.credentialless ? 'omitted (stripped payload)' : 'sent'],
    ]));

    extras += piiSection(r);
    if (r.envelopeUserFields) {
      extras += section('PII / user data',
        `<div class="det-note">This request carried ${r.envelopeUserFields} user-data field(s), but they belong to the ` +
        `POST envelope, not to this SDK event — they are listed on the event card(s) of the same batch.</div>`);
    }

    const d = r.diagnostic;
    if (d) {
      const rows = [];
      if (d.consent != null) rows.push(['consent', String(d.consent)]);
      if (d.autoMatching) rows.push(['automatic advanced matching', d.autoMatching]);
      if (d.firstVisit) rows.push(['first visit in session', 'yes']);
      if (d.firstConsentGrant) rows.push(['first consent grant in session', 'yes']);
      rows.push(['dropped events', String(d.droppedCount)]);
      for (const [k, v] of Object.entries(d.droppedReasons || {})) rows.push([`reason: ${k}`, String(v)]);
      for (const [k, v] of Object.entries(d.droppedNames || {})) rows.push([`dropped event: ${k}`, String(v)]);
      for (const [k, v] of Object.entries(d.droppedPhases || {})) rows.push([`phase: ${k}`, String(v)]);
      extras += section('SDK diagnostic', kvTable(rows));
      if (d.droppedDetails) {
        extras += section('dropped event details', kvTable(d.droppedDetails.map((x, i) =>
          [`${i + 1}. ${x.reason || '?'}`, [x.field, x.code, x.count != null ? `×${x.count}` : null].filter(Boolean).join('  ·  ')])));
      }
    }
  } else {
    meta = [
      ['event (en)', r.en], ['measurement id (tid)', r.tid],
      ['transport', r.transport], ['method', r.method],
      ['currency (cu)', r.currency],
      ['request url', r.effectiveUrl],
      ['original (masked) url', r._originalUrl && r._originalUrl !== r.effectiveUrl ? r._originalUrl : null],
    ].filter(([, v]) => v != null && v !== '');

    if (r.items && r.items.length) {
      extras += section(`e-commerce items (${r.items.length})`, ga4ItemsSection(r.items, r.currency));
    }
    if (r.consent) {
      const rows = [];
      if (r.consent.gcs) rows.push(['gcs', r.consent.gcs]);
      if (r.consent.gcd) rows.push(['gcd', r.consent.gcd]);
      if (Array.isArray(r.consent.gcdDecoded)) {
        for (const p of r.consent.gcdDecoded) rows.push([p.purpose, p.text]);
      }
      extras += section('Consent', kvTable(rows));
    }
    extras += piiSection(r);
  }

  // taggrs: show the encrypted original next to the decrypted request (which
  // rides in each provider's "request url" row) — same idea as the Stape b64 card.
  if (r._taggrs) {
    const rows = [
      ['delivered to (proxy)', r._taggrs.endpoint],
      ['client id', r._taggrs.clientId],
      ['encrypted request (u)', r._taggrs.cipherU],
    ];
    if (r._taggrs.cipherB) rows.push(['encrypted body (b)', r._taggrs.cipherB]);
    extras = section('taggrs envelope (AES-256-GCM, decrypted in-session)', kvTable(rows)) + extras;
  }

  const qSection = section('Query parameters', `<table class="det-table">${paramRows(r.queryParams)}</table>`);
  const bSection = (r.bodyParams && Object.keys(r.bodyParams).length)
    ? section('Body parameters', `<table class="det-table">${paramRows(r.bodyParams)}</table>`) : '';

  const failure = r._failure || r._partialFailure;
  if (failure) extras = section(r._failure ? 'Request failed' : 'One mirror failed', kvTable([[failure.label, failure.detail]])) + extras;

  return `<div class="ev-detail" hidden>
    ${kvTable(meta)}
    ${extras}${qSection}${bSection}
  </div>`;
}

// --- filtering (the "out" side) --------------------------------------------

function buildSearchText(r) {
  const bits = [r.provider, eventName(r), accountId(r), r.host, docLocation(r)];
  if (r._failure) bits.push(r._failure.label);
  if (r._source === 'worker') bits.push('service worker');   // matches the ⚡ badge label in free-text search
  if (r.provider === 'googleads') {
    // Mirror the manual "filter the network tab by AW-xxxxx / bare xxxxx / label" workflow.
    bits.push(r.convId, r.label, r.signalType);
  }
  for (const o of [r.queryParams, r.bodyParams]) {
    if (o) for (const [k, v] of Object.entries(o)) { bits.push(k); bits.push(v); }
  }
  return bits.filter(Boolean).join(' ').toLowerCase();
}

function cardMatchesFilter(r) {
  if (!state.filter[r.provider]) return false;
  const t = state.filter.text.trim().toLowerCase();
  if (t && !(r._search || '').includes(t)) return false;
  return true;
}

function applyCardVisibility(r) {
  if (r._el) r._el.hidden = !cardMatchesFilter(r);
}

// Re-apply the filter to all cards. A block with events but none visible is
// hidden; an empty block (fresh navigation marker) stays visible.
function applyFilter() {
  for (const block of state.blocks) {
    let anyVisible = false;
    for (const r of block.events) {
      const visible = cardMatchesFilter(r);
      if (r._el) r._el.hidden = !visible;
      if (visible) anyVisible = true;
    }
    if (block._el) block._el.hidden = block.events.length > 0 && !anyVisible;
  }
}

// --- DOM building (incremental, preserves expanded state) ------------------

function blockHeadHtml(block) {
  return `<span class="blk-time">${escapeHtml(formatTime(new Date(block.navTime)))}</span>${
    escapeHtml(block.navUrl || '(current page)')}`;
}

function appendBlockDom(block) {
  const el = document.createElement('div');
  el.className = 'blk';
  const head = document.createElement('div');
  head.className = 'blk-head';
  head.innerHTML = blockHeadHtml(block);
  const events = document.createElement('div');
  events.className = 'blk-events';
  el.append(head, events);
  blocksEl.insertBefore(el, blocksEl.firstChild);   // newest page-load block on top
  block._el = el;
  block._headEl = head;
  block._eventsEl = events;
}

// Backfill the URL of a block that was opened before onNavigated fired (so its
// title shows the real page instead of the "(current page)" placeholder).
function setBlockUrl(block, url) {
  if (!url || block.navUrl) return;
  block.navUrl = url;
  if (block._headEl) block._headEl.innerHTML = blockHeadHtml(block);
}

// Resolve the inspected page's real URL straight from the page context — works
// for any provider (Meta, Bing, …) and doesn't depend on a tracking parameter
// like dl ever being present.
function resolveCurrentPageUrl(block) {
  try {
    chrome.devtools.inspectedWindow.eval('location.href', (result, err) => {
      if (!err && typeof result === 'string') setBlockUrl(block, result);
    });
  } catch (e) { /* eval unavailable — leave the placeholder */ }
}

function cardInnerHtml(r) {
  const dl = docLocation(r);
  const idChip = accountId(r);
  const idTitle = accountTitle(r);
  return `
    <div class="ev-head">
      <span class="ev-time">${escapeHtml(formatTime(new Date(r._ts)))}</span>
      <span class="ev-method">${escapeHtml(r.method)}</span>
      ${idChip ? `<span class="ev-tid" title="${escapeHtml(idTitle)}">${escapeHtml(idChip)}</span>` : ''}
      ${r._source === 'worker' ? '<span class="ev-src" title="Deep Capture: seen only via webRequest, not the DevTools network panel — dispatched from a service worker / cloud edge">⚡ service worker</span>' : ''}
      <span class="ev-caret" title="Show all parameters">▼</span>
    </div>
    <div class="ev-name">${escapeHtml(eventName(r) || '(no event name)')}</div>
    ${dl ? `<div class="ev-dl" title="document location (dl)">${escapeHtml(dl)}</div>` : ''}
    <div class="ev-pills">${failurePill(r)}${providerPills(r)}${taggrsPill(r)}${flagPills(r)}${consentPills(r)}</div>
    ${summaryPills(r) ? `<div class="ev-summary">${summaryPills(r)}</div>` : ''}
    ${detailHtml(r)}`;
}

// ev-alert turns the event name red: the silent-pixel warning and hits that did
// not get through. Not for "aborted", which may still have reached the server.
function cardClass(r) {
  const alert = r.signalType === 'config-no-event' || (r._failure && r._failure.label !== 'aborted');
  return `ev p-${r.provider} t-${r.transport}${alert ? ' ev-alert' : ''}`;
}

function appendEventDom(block, r) {
  const card = document.createElement('div');
  card.className = cardClass(r);
  card.innerHTML = cardInnerHtml(r);
  card.addEventListener('click', (e) => {
    if (e.target.closest('.ev-detail')) return;   // let users select/copy in the table
    const det = card.querySelector('.ev-detail');
    const caret = card.querySelector('.ev-caret');
    if (det) {
      det.hidden = !det.hidden;
      if (caret) { caret.textContent = det.hidden ? '▼' : '▲'; caret.title = det.hidden ? 'Show all parameters' : 'Hide parameters'; }
    }
  });
  // Newest event on top; keep the notice strips pinned above the cards.
  block._eventsEl.insertBefore(card, firstCardAnchor(block));
  r._el = card;
  // Both sets are fed here, before the show filter runs (applyCardVisibility only
  // hides DOM), so a hidden service is still recorded as seen and as live.
  if (r.provider) {
    let bar = false;
    if (!state.seen.has(r.provider)) { state.seen.add(r.provider); bar = true; }   // ensure a pill exists for this service
    if (state.recording && !state.fired.has(r.provider)) { state.fired.add(r.provider); bar = true; }
    if (bar) renderFilterBar();
  }
  applyCardVisibility(r);
}

// Re-render a card in place after a collapse merge (transport list grew, or a
// richer transport mirror replaced the displayed payload). The element and its
// click listener are kept; only the inner markup is rebuilt.
function rerenderCard(r) {
  if (!r._el) return;
  r._el.className = cardClass(r);
  r._el.innerHTML = cardInnerHtml(r);
  applyCardVisibility(r);
}

function renderStatus() {
  recCount.textContent = `${totalEvents()} events / ${state.blocks.length} pages`;
  recDot.classList.toggle('live', state.recording);
  recordBtn.textContent = state.recording ? 'Stop' : 'Start & Reload';
  recordBtn.classList.toggle('recording', state.recording);
  emptyEl.hidden = state.blocks.length > 0;
}

// --- capture (the "in" side) -----------------------------------------------

function startBlock(navUrl) {
  const block = { navUrl, navTime: Date.now(), events: [] };
  state.blocks.push(block);
  appendBlockDom(block);
  if (!navUrl) resolveCurrentPageUrl(block);   // opened pre-onNavigated: get the real URL
  return block;
}

function currentBlock() {
  return state.blocks.length ? state.blocks[state.blocks.length - 1] : startBlock(null);
}

// pageUrl is the inspected page's real URL (the current block's navUrl). It is
// the only trusted source for the first-party call — a hit's own payload can
// claim any dl. When it isn't resolved yet, parsers fall back to 'unknown'
// rather than assuming first-party.
//
// Returns an ARRAY of records (or null): one request can carry several events —
// a GA4 batch POST sends one urlencoded event per body line.
function parseRequest(url, postData, pageUrl) {
  for (const p of PARSERS) {
    if (!state.record[p.id]) continue;          // service capture switched off
    // A parser fed an adversarial payload must never take down the pipeline —
    // an uncaught throw here would drop the hit (or, on import, abort the whole
    // file). Isolate each parser: a throw just means "not my hit".
    let r = null;
    try { r = p.parse(url, postData, pageUrl); }
    catch (e) { console.warn(`[tracking-auditor] ${p.id} parser threw on`, url, e); continue; }
    if (Array.isArray(r)) { if (r.length) return r; continue; }
    if (r) return [r];
  }
  return null;
}

function onRequest(harEntry) {
  if (!state.recording) return;
  // A service worker (e.g. Cloudflare) that intercepts the page's fetch leaves a
  // phantom entry that never hit the network; the SW's real outgoing request is
  // captured separately. Drop the phantom so one logical hit counts once.
  if (isServiceWorkerPhantom(harEntry)) return;
  const req = harEntry && harEntry.request;
  if (!req || !req.url) return;
  captureTaggrsKey(harEntry);                     // sniff the loader key from JS bodies (one-time per host)
  const ts = harEntry.startedDateTime ? new Date(harEntry.startedDateTime).getTime() : Date.now();
  // Deep Capture dedup: remember that DevTools saw this hit (and drop any pending
  // webRequest copy of it). A hit both sources see is shown once — via DevTools,
  // the richer feed. See noteDevtoolsSeen / the webRequest port handler below.
  noteDevtoolsSeen(req.method, req.url);
  ingestRequest({ url: req.url, method: req.method, postData: req.postData, failure: requestFailure(harEntry) }, ts, 'devtools');
}

// Shared processing core for a single request, fed by both capture sources: the
// DevTools network feed (source 'devtools') and the webRequest fallback that
// catches worker-dispatched hits (source 'worker'). req is { url, method, postData, failure }
// where postData is a HAR-style {text} object or a plain string — extractParams
// accepts either; failure is absent for 'worker' hits, whose outcome is unknown.
function ingestRequest(req, ts, source) {
  // Environmental signal (not a tracking hit): a first-party Tag Gateway service
  // worker. Flag it so the user knows some hits may be dispatched invisibly.
  if (isTagGatewaySwIframe(req.url)) { showSwNotice(currentBlock()); return; }
  const block = currentBlock();
  const recs = parseRequest(req.url, req.postData, block.navUrl);
  if (recs) {
    const routed = routeRecords(block, recs, (navUrl) => parseRequest(req.url, req.postData, navUrl));
    for (const [b, r] of routed) { r._source = source; commitRecord(b, r, req, ts); }
    return;
  }
  // Meta pixel-init signal (silent-pixel detection): the config fetch is not a
  // tracking event, so no parser claims it. When Meta recording is on, register
  // it and arm the 2s "did an event follow?" check.
  // A failed config fetch is no anchor: the pixel never got to initialise.
  if (state.record.meta && !req.failure) {
    const sig = parseMetaSignal(req.url);
    if (sig) { registerMetaSignal(currentBlock(), sig, ts); return; }
  }
  const dataClient = parseStapeDataClient(req.url, req.postData);
  if (dataClient) { showDataClientNotice(block, dataClient); return; }
  // Async side-path: the LinkedIn /wa/ POST is base64(gzip(JSON)) and needs an
  // async DecompressionStream, so it can't ride the synchronous parser registry.
  // onRequestFinished listeners are fire-and-forget, so awaiting here is safe; the
  // block is resolved when the decode settles (it takes ~ms).
  if (state.record.linkedin && isLinkedInWaRequest(req.url)) {
    parseLinkedInWaRequest(req.url, req.postData)
      .then(rec => {
        if (!rec) return;
        const [[b, r]] = routeRecords(currentBlock(), [rec]);
        r._source = source;
        commitRecord(b, r, req, ts);
      })
      .catch(() => {});
    return;
  }
  // Async side-path: a taggrs custom-loader POST envelope hides the real hit as an
  // AES-256-GCM blob. Decrypt it in-session with the key sniffed from the loader
  // body, then run the plaintext through the normal registry. GET ?p= blobs are
  // proxied scripts (huge, no body) — skip them; only POST envelopes carry hits.
  if (req.postData && isTaggrsRequest(req.url, req.postData)) {
    handleTaggrs(block, req, ts, source);
  }
}

// Read a JS response body once per host and, if it's a taggrs loader, cache its
// hardcoded AES key. Flushes any hits that arrived before the key was known.
function captureTaggrsKey(harEntry) {
  const res = harEntry.response;
  const mime = (res && res.content && res.content.mimeType) || '';
  if (!/javascript/i.test(mime)) return;
  const url = harEntry.request && harEntry.request.url;
  const host = hostOf(url);
  if (!host || state.taggrsKeys[host]) return;              // unknown or already keyed
  if (!/^\/[a-z0-9_-]+(\.js)?$/i.test(pathOf(url))) return; // plausible loader path only
  try {
    harEntry.getContent((content) => {
      if (!content || state.taggrsKeys[host] || !looksLikeTaggrsLoader(content)) return;
      const key = extractTaggrsKey(content);
      if (!key) return;
      state.taggrsKeys[host] = key;
      flushTaggrsPending(host);
    });
  } catch (e) { /* getContent unavailable on this entry */ }
}

// Decrypt a taggrs envelope and commit the plaintext hit, or buffer it until the
// loader key for its host is captured (the loader usually loads first, but the
// getContent read is async so an early hit can race ahead).
function handleTaggrs(block, req, ts, source) {
  const host = hostOf(req.url);
  const key = state.taggrsKeys[host];
  if (!key) {
    (state.taggrsPending[host] || (state.taggrsPending[host] = [])).push({ block, req, ts, source });
    return;
  }
  decodeTaggrsAndCommit(block, req, ts, source, key);
}

function decodeTaggrsAndCommit(block, req, ts, source, key) {
  decodeTaggrsRequest(req.url, req.postData, key)
    .then((dec) => {
      if (!dec) return;
      const recs = parseRequest(dec.url, dec.postData, block.navUrl);   // respects per-provider capture switches
      if (!recs) return;
      for (const [b, r] of routeRecords(block, recs, (navUrl) => parseRequest(dec.url, dec.postData, navUrl))) {
        r._source = source;
        r._taggrs = { host: dec.host, clientId: dec.clientId, endpoint: dec.endpoint, cipherU: dec.cipherU, cipherB: dec.cipherB };
        // Pass the opaque envelope endpoint as the "original" so the detail shows
        // the encrypted destination; effectiveUrl already holds the decrypted URL.
        commitRecord(b, r, { url: dec.endpoint, method: dec.method, postData: dec.postData, failure: req.failure }, ts);
      }
    })
    .catch(() => { /* wrong key / auth-tag failure → not decodable, drop silently */ });
}

function flushTaggrsPending(host) {
  const q = state.taggrsPending[host];
  const key = state.taggrsKeys[host];
  if (!q || !q.length || !key) return;
  state.taggrsPending[host] = [];
  for (const p of q) decodeTaggrsAndCommit(p.block, p.req, p.ts, p.source, key);
}

// A late hit (pagehide beacon, final user_engagement) finishes after onNavigated
// opened the next block; route it back by the page URL it reports. Records moved
// to the previous block are re-parsed against that page's URL, because the
// first-party verdict depends on it.
function routeRecords(block, recs, reparse) {
  const i = state.blocks.indexOf(block);
  const prev = i > 0 ? state.blocks[i - 1] : null;
  if (!prev) return recs.map(r => [block, r]);
  let again;
  return recs.map((r, k) => {
    if (routeByPageUrl(docLocation(r), block.navUrl, prev.navUrl) !== 'previous') return [block, r];
    if (reparse && again === undefined) again = reparse(prev.navUrl) || [];
    return [prev, (again && again[k]) || r];
  });
}

// Stamp, transport-collapse and append a parsed record. Shared by the synchronous
// registry path and the async LinkedIn /wa/ path.
function commitRecord(block, r, req, ts) {
  r.method = req.method || r.method;
  r._originalUrl = req.url;
  r._ts = ts;
  if (req.failure) r._failure = req.failure;
  r._search = buildSearchText(r);
  // A real Meta /tr/ event clears any pending / shown silent-pixel warning for
  // its pixel id (before the collapse return, so it always registers).
  if (r.provider === 'meta' && r.id) markMetaFired(block, r.id);
  // Generic transport-collapse: records carrying a _collapseKey fold every
  // transport mirror / duplicate fire of one logical hit into a single card.
  if (r._collapseKey) {
    const map = block._collapse || (block._collapse = new Map());
    const existing = map.get(r._collapseKey);
    if (existing) { mergeTransport(existing, r); renderStatus(); return; }
    map.set(r._collapseKey, r);
    r._transports = r._transportLabel ? [r._transportLabel] : [];
  }
  block.events.push(r);
  appendEventDom(block, r);
  renderStatus();
}

// Fold an incoming mirror into an already-displayed record: grow its transport
// list and, if the mirror is a richer endpoint, swap in its payload while keeping
// the card's identity (DOM element, first-seen timestamp, collapse key, search).
function mergeTransport(existing, incoming) {
  if (!existing._transports) existing._transports = existing._transportLabel ? [existing._transportLabel] : [];
  if (incoming._transportLabel && !existing._transports.includes(incoming._transportLabel)) {
    existing._transports.push(incoming._transportLabel);
  }
  // One mirror getting through means the signal arrived, so a failure only stays
  // the card's verdict while every mirror failed.
  const allFailed = existing._failure && incoming._failure;
  const partial = !allFailed && (existing._partialFailure || existing._failure || incoming._failure);
  const failure = allFailed ? existing._failure : null;
  if ((incoming._transportRank || 0) > (existing._transportRank || 0)) {
    const keep = { _el: existing._el, _ts: existing._ts, _transports: existing._transports, _collapseKey: existing._collapseKey };
    const mergedSearch = `${existing._search || ''} ${incoming._search || ''}`;
    Object.assign(existing, incoming, keep);
    existing._search = mergedSearch;
  }
  existing._failure = failure;
  existing._partialFailure = partial || null;
  rerenderCard(existing);
}

// --- silent Meta pixel (absence diagnosis) ---------------------------------
// A pixel fetches signals/config on init but sends no /tr/ event. We arm a timer
// per pixel id when its config is seen; if no matching event fires within the
// window, we emit one synthetic warning card. A late event self-heals the card.
const SILENT_PIXEL_DELAY_MS = 2000;

function registerMetaSignal(block, sig, ts) {
  const map = block._metaSignals || (block._metaSignals = new Map());
  if (map.has(sig.id)) return;                                    // one config per pixel per load
  if (block._metaFired && block._metaFired.has(sig.id)) return;   // event already fired first
  const entry = { ...sig, ts, timer: null, warnEl: null, record: null };
  map.set(sig.id, entry);
  entry.timer = setTimeout(() => { entry.timer = null; emitSilentPixelCard(block, entry); }, SILENT_PIXEL_DELAY_MS);
}

function markMetaFired(block, id) {
  (block._metaFired || (block._metaFired = new Set())).add(id);
  const entry = block._metaSignals && block._metaSignals.get(id);
  if (!entry) return;
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
  if (entry.warnEl) {                                             // late event → drop the warning
    const idx = block.events.indexOf(entry.record);
    if (idx >= 0) block.events.splice(idx, 1);
    entry.warnEl.remove();
    entry.warnEl = null;
    entry.record = null;
    renderStatus();
  }
}

function emitSilentPixelCard(block, entry) {
  if (block._metaFired && block._metaFired.has(entry.id)) return; // fired in the meantime
  if (entry.warnEl) return;
  const r = {
    provider: 'meta', signalType: 'config-no-event', transport: 'signal',
    id: entry.id, domain: entry.domain, capiOptin: entry.capiOptin, version: entry.version,
    method: 'GET', host: 'connect.facebook.net',
    queryParams: { id: entry.id, domain: entry.domain || '' },
    _ts: entry.ts,
  };
  r._search = buildSearchText(r);
  block.events.push(r);
  appendEventDom(block, r);
  entry.record = r;
  entry.warnEl = r._el;
  renderStatus();
}

function forEachMetaSignal(fn) {
  for (const block of state.blocks) {
    if (!block._metaSignals) continue;
    for (const entry of block._metaSignals.values()) fn(block, entry);
  }
}

// Stop: decide pending pixels now instead of leaving a timer to fire post-stop.
function flushMetaSignalTimers() {
  forEachMetaSignal((block, entry) => {
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; emitSilentPixelCard(block, entry); }
  });
}

// Clear / import: cancel pending timers before the blocks they reference are dropped.
function clearMetaSignalTimers() {
  forEachMetaSignal((block, entry) => { if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; } });
}

// --- service-worker notice (environmental warning) -------------------------
// A compact, per-block strip (not a card, so it stays out of the filter / export
// / event counter) warning that a first-party Tag Gateway service worker is
// active. "mute for session" hides it and any siblings until the panel reloads.
function showSwNotice(block) {
  if (state.swNoticeMuted || block._swNoticeEl) return;
  const el = document.createElement('div');
  el.className = 'blk-notice';
  block._eventsEl.insertBefore(el, block._eventsEl.firstChild);   // sit above this block's cards
  block._swNoticeEl = el;
  paintSwNotice(el);
}

// Render a SW-notice strip for the current Deep Capture state, so the same strip
// flips between two messages: an amber warning with an "enable Deep Capture" link
// while capture is off, and a green all-clear once it's on.
function paintSwNotice(el) {
  const deep = state.deepCapture;
  el.classList.toggle('blk-notice-ok', deep);
  el.innerHTML = deep
    ? `<span class="blk-notice-icon" aria-hidden="true">✓</span>` +
      `<span class="blk-notice-text">Service worker active (first-party tag delivery) — Deep Capture is on, so worker-dispatched hits are captured (marked ⚡ Service Worker).</span>` +
      `<a class="blk-notice-mute" role="button" tabindex="0">mute for session</a>`
    : `<span class="blk-notice-icon" aria-hidden="true">⚠</span>` +
      `<span class="blk-notice-text">Service worker active (first-party tag delivery) — hits may be dispatched from the worker and stay invisible to DevTools / this panel.</span>` +
      `<a class="blk-notice-act" role="button" tabindex="0">enable Deep Capture</a>` +
      `<a class="blk-notice-mute" role="button" tabindex="0">mute for session</a>`;
  bindNoticeAction(el.querySelector('.blk-notice-mute'), () => { state.swNoticeMuted = true; removeAllSwNotices(); });
  if (!deep) bindNoticeAction(el.querySelector('.blk-notice-act'), requestDeepCapture);
}

// --- Stape Data Client notice (format, not a service) -----------------------
// One strip per block and endpoint, listing the event names seen there.
function showDataClientNotice(block, dc) {
  const notices = block._dataClientNotices || (block._dataClientNotices = {});
  const key = dc.host + dc.path;
  let n = notices[key];
  if (!n) {
    const el = document.createElement('div');
    el.className = 'blk-notice blk-notice-info';
    block._eventsEl.insertBefore(el, firstCardAnchor(block));
    n = notices[key] = { el, events: [] };
  }
  if (n.events.includes(dc.event)) return;
  n.events.push(dc.event);
  n.el.innerHTML = `<span class="blk-notice-icon" aria-hidden="true">ℹ</span>` +
    `<span class="blk-notice-text">Stape Data Client at ${escapeHtml(key)} (${escapeHtml(n.events.join(', '))}) — the Data Tag's own JSON format, ` +
    `a transport rather than a service: which services the server container feeds is not visible in the browser.</span>`;
}

function firstCardAnchor(block) {
  let a = block._eventsEl.firstChild;
  while (a && a.classList && a.classList.contains('blk-notice')) a = a.nextSibling;
  return a;
}

function bindNoticeAction(a, fn) {
  if (!a) return;
  a.addEventListener('click', fn);
  a.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
}

// Enable Deep Capture. The <all_urls> host permission is optional and requested here,
// at the user gesture that turns the feature on (the settings toggle or the notice
// link — both count as a gesture). We only switch on if it's granted; a denial reverts
// the checkbox so the stored state never claims a capture we can't perform. Shared by
// the toggle and the notice link.
async function requestDeepCapture() {
  let granted = false;
  try { granted = await chrome.permissions.request({ origins: ['<all_urls>'] }); }
  catch (e) { granted = false; }   // e.g. not treated as a user gesture in this context
  if (!granted) {
    state.deepCapture = false;
    deepCaptureCb.checked = false;
    saveSettings();
    return;
  }
  state.deepCapture = true;
  deepCaptureCb.checked = true;
  connectDeepCapture();
  saveSettings();
  for (const b of state.blocks) if (b._swNoticeEl) paintSwNotice(b._swNoticeEl);   // flip strips to the green all-clear
}

function removeAllSwNotices() {
  for (const b of state.blocks) {
    if (b._swNoticeEl) { b._swNoticeEl.remove(); b._swNoticeEl = null; }
  }
}

function onNavigated(url) {
  if (!state.recording) return;
  startBlock(url);
  renderStatus();
}

chrome.devtools.network.onRequestFinished.addListener(onRequest);
chrome.devtools.network.onNavigated.addListener(onNavigated);

// --- Deep Capture (Spike): webRequest fallback source ----------------------
// A background worker relays every webRequest of the inspected tab here (see
// background.js). Most are duplicates of what the DevTools feed already delivered;
// we only want the ones DevTools never sees — hits fired from a service worker /
// edge scope. Strategy: DevTools is authoritative. When a webRequest event arrives
// we hold it briefly; if the DevTools feed reports the same hit within the window
// we drop the webRequest copy, otherwise we ingest it as a 'worker' hit.
//
// Timing works in our favour: webRequest onBeforeRequest fires at request *start*,
// DevTools onRequestFinished at *completion* — so for a hit both sources see, the
// pending webRequest copy is still waiting when DevTools cancels it. A hit only the
// worker fires simply never gets cancelled and surfaces after the window.
const DEDUP_WINDOW_MS = 5000;
const devtoolsSeen = new Map();   // reqKey -> expiry timestamp (ms)
const pendingWr = new Map();      // reqKey -> timeout id

function reqKey(method, url) { return (method || 'GET') + ' ' + url; }

function noteDevtoolsSeen(method, url) {
  const key = reqKey(method, url);
  devtoolsSeen.set(key, Date.now() + DEDUP_WINDOW_MS);
  const pending = pendingWr.get(key);
  if (pending != null) { clearTimeout(pending); pendingWr.delete(key); }  // DevTools covers it — drop the webRequest copy
}

function onWebRequestEvent(msg) {
  if (!state.deepCapture || !state.recording) return;
  if (!msg || msg.kind !== 'wr-request' || !msg.url) return;
  // Worker-dispatched hits carry tabId === -1, so background.js can't route them
  // to the owning tab and fans them out to *every* connected panel. If two tabs
  // are inspected at once, that would leak tab B's hits into tab A's capture.
  // Guard it here: a fanned-out hit is only ours if its initiator is same-SITE
  // with the inspected page. A first-party sGTM / Tag-Gateway service worker
  // dispatches from a subdomain of the site (data.example.com, sgtm.example.com),
  // so it shares the page's registrable domain but NOT its exact origin — a
  // same-origin test would wrongly drop exactly the worker hits we're hunting.
  // If we can't confirm the same-site match, drop it rather than cross-contaminate.
  if (typeof msg.tabId === 'number' && msg.tabId < 0) {
    let initiatorHost = '';
    try { initiatorHost = new URL(msg.initiator || '').host; } catch (e) { return; }
    if (!isSameSiteUrl(initiatorHost, currentBlock().navUrl || '')) return;
  }
  const key = reqKey(msg.method, msg.url);
  const seenExpiry = devtoolsSeen.get(key);
  if (seenExpiry != null) {
    if (seenExpiry > Date.now()) return;                  // DevTools already delivered this hit
    devtoolsSeen.delete(key);                             // stale entry — let it fall through
  }
  if (pendingWr.has(key)) return;                         // already awaiting a verdict for this key
  const ts = msg.ts || Date.now();
  const timer = setTimeout(() => {
    pendingWr.delete(key);
    if (!state.deepCapture || !state.recording) return;
    // DevTools never claimed it within the window → an invisible worker/edge hit.
    ingestRequest({ url: msg.url, method: msg.method, postData: { text: msg.postData || '' } }, ts, 'worker');
    renderStatus();
  }, DEDUP_WINDOW_MS);
  pendingWr.set(key, timer);
}

// Periodically drop expired dedup markers so the map can't grow unbounded across a
// long recording session.
setInterval(() => {
  const now = Date.now();
  for (const [key, expiry] of devtoolsSeen) if (expiry <= now) devtoolsSeen.delete(key);
}, DEDUP_WINDOW_MS * 4);

let wrPort = null;
function connectDeepCapture() {
  if (wrPort) return;
  const tabId = chrome.devtools.inspectedWindow.tabId;
  try {
    wrPort = chrome.runtime.connect({ name: 'auditor-panel' });
    wrPort.postMessage({ type: 'init', tabId });
    wrPort.onMessage.addListener(onWebRequestEvent);
    wrPort.onDisconnect.addListener(() => {
      wrPort = null;
      // MV3 terminates the background service worker after a few minutes of
      // inactivity, which drops this port and empties its `ports` map — capture
      // would then silently die until the user re-toggled Deep Capture. Reconnect
      // while the feature is still on: connecting wakes the worker (which
      // re-attaches its webRequest listener) and re-sends init so it routes
      // worker hits to us again. A short delay avoids a tight loop if the connect
      // itself keeps failing.
      if (state.deepCapture) setTimeout(connectDeepCapture, 500);
    });
  } catch (e) { wrPort = null; }
}

// --- controls --------------------------------------------------------------

function setRecording(on) {
  state.recording = on;
  // A new recording starts with no service marked live; stopping keeps the
  // markers, so the finished session still reads as "these fired".
  if (on) { state.fired.clear(); renderFilterBar(); }
  renderStatus();
  // Starting reloads the inspected page: the post-reload onNavigated opens the
  // first block and we capture from the very first hit — no empty initial block
  // and no manual reload needed.
  if (on) chrome.devtools.inspectedWindow.reload();
  else flushMetaSignalTimers();                            // decide any pending silent pixels now
}

recordBtn.addEventListener('click', () => setRecording(!state.recording));

clearBtn.addEventListener('click', () => {
  clearMetaSignalTimers();                                 // cancel timers before their blocks vanish
  state.blocks = [];
  state.seen.clear();
  blocksEl.innerHTML = '';
  renderFilterBar();                                       // drop pills for services that were only present via cleared cards
  renderStatus();
});

// --- export / import -------------------------------------------------------
// A capture is a self-describing JSON document: the currently *visible* events
// (filter-sensitive), grouped per page load. Re-importing replays them through
// the same render pipeline, so the extension doubles as a reader for documented
// setups. Only the DOM handle (_el) is dropped on the way out — every data field
// is kept so the round-trip is lossless.
const CAPTURE_TYPE = 'tracking-auditor-capture';

function recordForExport(r) {
  const out = {};
  for (const k in r) if (k !== '_el') out[k] = r[k];
  return out;
}

function captureDomain() {
  for (let i = state.blocks.length - 1; i >= 0; i--) {
    const u = state.blocks[i].navUrl;
    if (u) { try { return new URL(u).hostname; } catch (e) { /* not a URL */ } }
  }
  return 'capture';
}

function captureTimestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function exportCapture(redacted) {
  let blocks = [];
  for (const b of state.blocks) {
    const events = b.events.filter(cardMatchesFilter).map(recordForExport);
    if (events.length) blocks.push({ navUrl: b.navUrl, navTime: b.navTime, events });
  }
  if (!blocks.length) { alert('No visible events to export.'); return; }
  if (redacted) {
    blocks = redactBlocks(blocks);
    for (const b of blocks) for (const r of b.events) r._search = buildSearchText(r);
  }
  const payload = { type: CAPTURE_TYPE, version: 1, exportedAt: new Date().toISOString(), redacted, blocks };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${captureDomain()}_${captureTimestamp()}${redacted ? '_redacted' : ''}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

exportBtn.addEventListener('click', () => exportCapture(false));
exportRedactedBtn.addEventListener('click', () => exportCapture(true));

// Rebuild the view from a loaded capture. Recording is stopped (reader mode) and
// the current blocks are replaced; the active display filter still applies, so
// the imported cards honor the Show toggles just like live ones.
function loadCapture(data) {
  clearMetaSignalTimers();                                 // cancel timers before their blocks vanish
  state.recording = false;
  state.blocks = [];
  state.seen.clear();
  state.fired.clear();                                     // an imported capture is a document, not a live session
  blocksEl.innerHTML = '';
  for (const b of data.blocks) {
    const block = { navUrl: b.navUrl, navTime: b.navTime, events: [] };
    state.blocks.push(block);
    appendBlockDom(block);
    for (const r of (b.events || [])) {
      // A hand-edited or truncated capture file can carry a record the renderer
      // doesn't expect; one bad record must not abort the whole import.
      try {
        block.events.push(r);
        appendEventDom(block, r);
      } catch (e) {
        console.warn('[tracking-auditor] skipped an unrenderable imported record', e, r);
      }
    }
  }
  renderFilterBar();                                       // reflect the imported services' pills (also clears stale ones)
  renderStatus();
}

importBtn.addEventListener('click', () => importFile.click());
importFile.addEventListener('change', () => {
  const file = importFile.files && importFile.files[0];
  importFile.value = '';   // reset so the same file can be re-imported
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try { data = JSON.parse(reader.result); }
    catch (e) { alert('Could not parse the file as JSON.'); return; }
    if (!data || data.type !== CAPTURE_TYPE || !Array.isArray(data.blocks)) {
      alert('Not a Tracking Auditor capture file.');
      return;
    }
    if (state.blocks.length && !confirm('Replace the current capture with the loaded file?')) return;
    loadCapture(data);
  };
  reader.onerror = () => alert('Could not read the file.');
  reader.readAsText(file);
});

// Record settings ("in"): collapsible, toggles which services are captured.
const settingsEl = document.getElementById('settings');
const settingsBtn = document.getElementById('settingsBtn');
settingsBtn.addEventListener('click', () => {
  settingsEl.hidden = !settingsEl.hidden;
  settingsBtn.classList.toggle('active', !settingsEl.hidden);
});
for (const cb of document.querySelectorAll('input[data-rec]')) {
  cb.addEventListener('change', () => { state.record[cb.dataset.rec] = cb.checked; renderFilterBar(); saveSettings(); });
}

// Display filter ("out"): independent of capture — hides cards without dropping
// the captured data, so toggling a pill off and on brings them straight back.
// The pills are built dynamically for the services that are enabled for capture
// PLUS any already recorded in the current session (so imported captures and
// since-disabled services stay filterable). A service you never record gets no
// pill at all.
const fltGroup = document.getElementById('fltGroup');
const fltPills = document.getElementById('fltPills');

// Which services deserve a filter pill right now: enabled for capture, or already
// seen in the current blocks (import / recorded-then-disabled).
function filterProviders() {
  return PROVIDER_ORDER.filter(p => state.record[p] || state.seen.has(p));
}

// A provider that fired had recording enabled, so it always has a pill already —
// filterProviders needs no knowledge of state.fired.

function renderFilterBar() {
  const providers = filterProviders();
  fltGroup.hidden = providers.length === 0;
  fltPills.innerHTML = providers.map(p => {
    const active = state.filter[p] !== false;
    const live = state.fired.has(p);
    const title = live ? ' title="This service fired at least once since recording started"' : '';
    return `<span class="flt-pill ${active ? 'active' : ''}${live ? ' live' : ''}" data-flt="${escapeHtml(p)}" role="button" tabindex="0" aria-pressed="${active}"${title}>${escapeHtml(PROVIDER_LABEL[p] || p)}</span>`;
  }).join('');
  for (const pill of fltPills.querySelectorAll('.flt-pill')) {
    const toggle = () => {
      const p = pill.dataset.flt;
      state.filter[p] = state.filter[p] === false;   // flip
      renderFilterBar();
      applyFilter();
      saveSettings();
    };
    pill.addEventListener('click', toggle);
    pill.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  }
}

document.getElementById('filterText').addEventListener('input', (e) => {
  state.filter.text = e.target.value;
  applyFilter();
});

// Bulk "all / none" for the Show row — one gesture instead of toggling each
// provider as the list grows. Only touches the services that currently have a pill.
function setAllFilters(on) {
  for (const p of filterProviders()) state.filter[p] = on;
  renderFilterBar();
  applyFilter();
  saveSettings();
}
function bindLink(id, fn) {
  const el = document.getElementById(id);
  el.addEventListener('click', fn);
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
}
bindLink('fltAll', () => setAllFilters(true));
bindLink('fltNone', () => setAllFilters(false));

// Toggle the per-provider card tints on/off. A single class on #blocks flips
// every card to the neutral surface (its id out-specifies the .ev.p-* tints).
function applyColorCards() {
  blocksEl.classList.toggle('no-tint', !state.colorCards);
}

const colorCardsCb = document.getElementById('colorCards');
colorCardsCb.addEventListener('change', () => {
  state.colorCards = colorCardsCb.checked;
  applyColorCards();
  saveSettings();
});

const deepCaptureCb = document.getElementById('deepCapture');
deepCaptureCb.addEventListener('change', () => {
  if (deepCaptureCb.checked) {
    requestDeepCapture();                                 // grant-gated; reverts the box if the permission is denied
  } else {
    state.deepCapture = false;
    for (const b of state.blocks) if (b._swNoticeEl) paintSwNotice(b._swNoticeEl);  // flip strips back to the warning
    saveSettings();
  }
});

// --- settings persistence --------------------------------------------------
// Record toggles and filter toggles are scoped to the extension (chrome.storage),
// not the inspected tab — so they survive closing DevTools and switching tabs.
// The free-text filter is intentionally left out: a persisted search would
// silently hide cards on the next open.
const SETTINGS_KEY = 'trackingAuditorSettings';

function saveSettings() {
  const { text, ...filterToggles } = state.filter;
  chrome.storage.local.set({ [SETTINGS_KEY]: { record: state.record, filter: filterToggles, deepCapture: state.deepCapture, colorCards: state.colorCards } });
}

// Pull persisted toggles into state, then sync the checkboxes to match.
function loadSettings() {
  chrome.storage.local.get(SETTINGS_KEY, (data) => {
    const saved = data && data[SETTINGS_KEY];
    if (saved) {
      if (saved.record) Object.assign(state.record, saved.record);
      if (saved.filter) Object.assign(state.filter, saved.filter);
      if (typeof saved.deepCapture === 'boolean') state.deepCapture = saved.deepCapture;
      if (typeof saved.colorCards === 'boolean') state.colorCards = saved.colorCards;   // absent (old settings) → keep the colorful default
      for (const cb of document.querySelectorAll('input[data-rec]')) cb.checked = !!state.record[cb.dataset.rec];
      // Restore Deep Capture only if the optional host permission is still held — the
      // user may have revoked it in chrome://extensions since last session.
      if (state.deepCapture) {
        chrome.permissions.contains({ origins: ['<all_urls>'] }, (has) => {
          state.deepCapture = has;
          deepCaptureCb.checked = has;
          if (has) connectDeepCapture();
          else saveSettings();                             // persist the corrected off-state
        });
      } else {
        deepCaptureCb.checked = false;
      }
    }
    colorCardsCb.checked = state.colorCards;               // sync the box + tint state (also applies a persisted "off")
    applyColorCards();
    renderFilterBar();                                     // pills reflect the persisted record/filter state
    applyFilter();
  });
}

renderFilterBar();                                         // initial pills before storage resolves (default: all enabled)
loadSettings();
renderStatus();

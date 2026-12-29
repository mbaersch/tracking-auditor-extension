// Helpers for interpreting DevTools HAR entries before they reach the parsers.

// Detects the phantom request a service worker leaves behind. When a page calls
// fetch() and a service worker (e.g. Cloudflare Zaraz) intercepts it via
// respondWith(fetch(...)), the DevTools network domain surfaces *two* entries for
// one logical hit: the page-side fetch — which never reaches the network and is
// reported as an abort with no server connection — and the service worker's own
// outgoing request, which carries the real connection. The webRequest API only
// ever sees the latter, which is why a webRequest-based observer never doubles.
//
// The phantom is an ERR_ABORTED that nevertheless carries the worker's response
// status, without a connection. Error + missing connection alone is NOT enough:
// blocked hits look like that too (status 0), and so do hits that did arrive but
// whose response the page may not read (CORS: ERR_FAILED, ORB on image pixels).
export function isServiceWorkerPhantom(harEntry) {
  if (!harEntry) return false;
  const res = harEntry.response || {};
  return res._error === 'net::ERR_ABORTED' && res.status > 0
    && !harEntry.serverIPAddress && harEntry.connection == null;
}

// What went wrong with a request, as { label, detail }, or null when it reached a
// server that accepted it. An error next to a 2xx/3xx status is null on purpose:
// the hit arrived, only its response was withheld from the page.
export function requestFailure(harEntry) {
  const res = harEntry && harEntry.response;
  if (!res) return null;
  const status = Number(res.status) || 0;
  if (status >= 400) {
    return { label: `HTTP ${status}`, detail: `the server answered ${status}${res.statusText ? ' ' + res.statusText : ''}` };
  }
  if (status > 0 || typeof res._error !== 'string') return null;
  const error = res._error;
  if (error === 'net::ERR_ABORTED') {
    return { label: 'aborted', detail: 'cancelled before a response arrived (net::ERR_ABORTED) — it may still have reached the server' };
  }
  if (/BLOCKED/.test(error)) return { label: 'blocked', detail: `blocked in the browser (${error}) — never sent` };
  // DevTools names no reason for an image stopped by the page's CSP.
  return { label: 'no response', detail: error || 'no response and no reason given by DevTools, e.g. stopped by a Content Security Policy' };
}

// Detects the Google Tag Gateway "first-party mode" service-worker loader, e.g.
//   https://data.example.com/_/service_worker/<hash>/sw_iframe.html?origin=…&1p=1
// Its presence means the site delivers tags first-party via a service worker, so
// the actual collect hits may be dispatched from the worker context and stay
// invisible to the page-scoped DevTools network — worth flagging to the user.
export function isTagGatewaySwIframe(url) {
  let pathname = '';
  try { pathname = new URL(url).pathname; } catch (e) { return false; }
  return pathname.includes('/service_worker/') && pathname.endsWith('sw_iframe.html');
}

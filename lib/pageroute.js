// Page-block routing: decides whether a hit belongs to the previous page block
// rather than the current one, based on the page URL the hit itself reports.

// Hash dropped, trailing slash on the path ignored. withSearch=false compares
// origin+path only (some providers report the URL without its query string).
function pageKey(u, withSearch) {
  if (!u) return null;
  let p;
  try { p = new URL(String(u)); } catch (e) { return null; }
  if (!/^https?:$/.test(p.protocol)) return null;
  const path = p.pathname.replace(/\/+$/, '') || '/';
  return p.origin.toLowerCase() + path + (withSearch ? p.search : '');
}

// Returns 'previous' only when the hit's URL matches the previous block and NOT
// the current one; everything ambiguous or unknown stays 'current'. Only the
// immediately preceding page is considered: late (pagehide/unload) hits come from
// the page just left, and a match further back is more likely a virtual dl.
export function routeByPageUrl(hitUrl, currentNavUrl, previousNavUrl) {
  for (const withSearch of [true, false]) {
    const hit = pageKey(hitUrl, withSearch);
    if (!hit) return 'current';
    if (hit === pageKey(currentNavUrl, withSearch)) return 'current';
    if (hit === pageKey(previousNavUrl, withSearch)) return 'previous';
  }
  return 'current';
}

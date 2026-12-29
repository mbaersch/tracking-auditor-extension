// Redacted export: masks personal data, order ids and user / click ids in captured
// records. Pure functions, no DOM / chrome APIs.
//
// Every masked value gets a numbered placeholder that is stable within one export,
// so "both hits carry the same order id" stays readable. Masking works by field name
// and value shape first; every value found that way is then replaced wherever else
// it occurs (page URLs, product rows, …). Limit: a custom parameter with an
// unsuspicious name and plaintext content is not recognized.

import { hashAlgo } from './params.js';

const words = (s) => new Set(s.trim().split(/\s+/));

// Normalized last segment of a field name (lowercase, letters and digits only).
const SENSITIVE = words(`
  em email emails emailaddress mail hem uhem hashedemail unifiedid phone phones phonenumber telephone tel mobile
  firstname lastname fullname surname givenname familyname username birthday birthdate dateofbirth dob
  street streetaddress address address1 address2 addressline1 city zip zipcode postalcode postcode
  orderid ordernumber orderref orderreference transactionid txnid oid ord etid
  userid uid cid clientid customerid visitorid vid sessionid sid uuid guid externalid anonymousid deviceid udid
  ip ipaddress uip eipv6 maid idfa aaid gaid utk hubspotutk ecid ecsid auid auiddc dcuserid browserref obref
  usclid uscsid uc1 cookie1 fplc gl fbp fbc ttp epik lifatid rdtcid rdtuuid idcpy ctobundle cks clickchecksum
  gclid wbraid gbraid dclid msclkid fbclid ttclid twclid yclid srsltid oppref clickid sclid sccid scclickid
  gclaw gclgb gcldc gclau gac awc
  password pwd token accesstoken secret auth apikey jwt`);

// Below these names everything is user data, whatever the individual key is called.
const USER_CONTEXT = words(`ud udff aud user userdata useridentifiers userids identify contactfields formvalues pd`);

// Names too ambiguous to be listed for everyone.
const PROVIDER_SENSITIVE = {
  hubspot: words('i u b vi'),
  taboola: words('ui sd'),
};

// Record fields that hold the panel's own labels and counts, not request data.
const SKIP = new Set(['identifiers', 'flags', 'consent', '_transportRank', '_ts']);
// Fields the panel switches on or that name the event: never touched by the echo pass.
const STRUCTURAL = new Set(['provider', 'transport', 'method', 'bucket', 'algo', 'source', 'signalType', 'shape',
  'eventType', 'documentType', 'event', 'eventName', 'en', 'ev', 'evt', 'host']);
const ACCOUNT_FIELDS = ['id', 'tid', 'ti', 'pid', 'pixelId', 'code', 'account', 'accountId', 'merchantId', 'semId', 'advertiserId'];

const TRIVIAL = /^(|0|1|-1|y|n|yes|no|true|false|null|undefined|\[\]|\{\})$/i;
const PLACEHOLDER = /^redacted-\d+$/;
const EMAIL = /[\w.+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,5}[a-z]{2,24}/gi;
const HEX_HASH = /(?<![0-9a-z])(?:[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{32})(?![0-9a-z])/gi;
const PARAM = /([?&;#]|^)([^=&;?#\s"{}]{1,80})=([^&;#\s"]*)/g;

const decode = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
const segments = (name) => decode(String(name)).split(/[.[\]]+/).filter(Boolean)
  .map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((s) => s && !/^\d+$/.test(s));

// A base64 token that decodes to readable text hides parameters from every other rule.
function isReadableBase64(s) {
  if (s.length < 24 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return false;
  try { return /^[\x20-\x7e\s]+$/.test(atob(s.replace(/-/g, '+').replace(/_/g, '/'))); }
  catch (e) { return false; }
}

function createMasker() {
  const known = new Map();   // original value → placeholder
  const mask = (value) => {
    const text = String(value);
    if (TRIVIAL.test(text.trim()) || PLACEHOLDER.test(text)) return value;
    if (!known.has(text)) known.set(text, `redacted-${known.size + 1}`);
    return known.get(text);
  };
  return { known, mask };
}

// A user-data entry is a descriptor (category, hash form) for most services, but GA4
// keeps the raw value there. Whatever is not known to be a label is masked.
const DESCRIPTOR_LABELS = new Set(['bucket', 'label', 'algo', 'source', 'mask', 'normalizedMask']);
function descriptor(f, mask) {
  if (f == null || typeof f === 'boolean') return f;
  if (Array.isArray(f)) return f.map((v) => descriptor(v, mask));
  if (typeof f !== 'object') return mask(f);
  return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, DESCRIPTOR_LABELS.has(k) ? v : descriptor(v, mask)]));
}

function redactRecord(record, { mask }) {
  const userKeys = new Set();
  for (const key of Object.keys({ ...record.userData, ...record.piiFields })) userKeys.add(segments(key).pop());
  const own = PROVIDER_SENSITIVE[record.provider];
  const accounts = new Set(ACCOUNT_FIELDS.map((k) => record[k]).filter((v) => v != null).map(String));

  const isSensitive = (name) => {
    const seg = segments(name);
    const last = seg[seg.length - 1];
    return SENSITIVE.has(last) || userKeys.has(last) || !!(own && own.has(last));
  };
  const opensUserContext = (name) => segments(name).some((s) => USER_CONTEXT.has(s));

  function text(value, inUser) {
    if (accounts.has(value)) return value;
    const trimmed = value.trim();
    if (/^[[{]/.test(trimmed)) {
      try { return JSON.stringify(walk(JSON.parse(trimmed), inUser)); } catch (e) { /* not JSON */ }
    }
    if (inUser) return mask(value);
    if ((hashAlgo(trimmed) && !accounts.has(trimmed)) || isReadableBase64(trimmed)) return mask(value);
    return value
      .replace(PARAM, (m, sep, name, raw) => {
        const plain = decode(raw);
        const out = field(name, plain, false);
        return out === plain ? m : `${sep}${name}=${encodeURIComponent(out)}`;
      })
      .replace(EMAIL, (m) => mask(m))
      .replace(HEX_HASH, (m) => (accounts.has(m) ? m : mask(m)));
  }

  function field(name, value, inUser) {
    const user = inUser || opensUserContext(name);
    if (value === null || typeof value === 'boolean' || value === undefined) return value;
    if (typeof value === 'object') return walk(value, user || isSensitive(name));
    if (typeof value === 'number') return user || isSensitive(name) ? mask(value) : value;
    if (isSensitive(name) && !accounts.has(value)) return /^\s*[[{]/.test(value) ? text(value, true) : mask(value);
    return text(value, user);
  }

  function walk(node, inUser) {
    if (Array.isArray(node)) return node.map((v) => field('', v, inUser));
    if (!node || typeof node !== 'object') return field('', node, inUser);
    const user = inUser || node.documentType === 'user';      // JENTIS: a document about the visitor
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = k === 'documentType' ? v : field(k, v, user);
    return out;
  }

  const out = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === '_el' || k === '_search' || k === '_collapseKey') continue;
    if (SKIP.has(k) || ACCOUNT_FIELDS.includes(k) || STRUCTURAL.has(k)) { out[k] = v; continue; }
    if (k === 'userData' || k === 'piiFields') {
      out[k] = v && Object.fromEntries(Object.entries(v).map(([name, f]) => [name, descriptor(f, mask)]));
      continue;
    }
    if (k === '_taggrs' && v) { out[k] = { ...v, clientId: null, cipherU: 'redacted', cipherB: v.cipherB ? 'redacted' : null }; continue; }
    out[k] = field(k, v, false);
  }
  // A tunnelled original carries the whole hit in encoded form.
  if (record._originalUrl && record._originalUrl !== record.effectiveUrl) {
    try { out._originalUrl = `${new URL(record._originalUrl).origin}/redacted`; } catch (e) { out._originalUrl = 'redacted'; }
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Replaces the values already masked elsewhere. Very short ones stay out: "42" or
// "DE" would hit prices and languages.
function createEcho(known) {
  const variants = new Map();
  for (const [value, placeholder] of known) {
    if (value.length < 4 || value.length > 300) continue;
    const once = encodeURIComponent(value);
    for (const v of [value, once, encodeURIComponent(once), encodeURIComponent(encodeURIComponent(once)), JSON.stringify(value).slice(1, -1)]) {
      if (!variants.has(v.toLowerCase())) variants.set(v.toLowerCase(), placeholder);
    }
  }
  if (!variants.size) return (s) => s;
  const alternatives = [...variants.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  // An escape such as %3D ends in a letter or digit but still separates values.
  const re = new RegExp(`(?:(?<![a-z0-9])|(?<=%(?:25)*[0-9a-f]{2}))(?:${alternatives})(?![a-z0-9])`, 'gi');
  return (s) => s.replace(re, (m) => variants.get(m.toLowerCase()));
}

function echoDeep(node, echo) {
  if (typeof node === 'string') return PLACEHOLDER.test(node) ? node : echo(node);
  if (Array.isArray(node)) return node.map((v) => echoDeep(v, echo));
  if (!node || typeof node !== 'object') return node;
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, echoDeep(v, echo)]));
}

// The protected names apply to the record's own fields only: nested, an `id` may
// well be the order id (Criteo).
function echoRecord(record, echo) {
  return Object.fromEntries(Object.entries(record).map(([k, v]) =>
    [k, STRUCTURAL.has(k) || SKIP.has(k) || ACCOUNT_FIELDS.includes(k) || k === 'userData' || k === 'piiFields' ? v : echoDeep(v, echo)]));
}

// blocks: [{ navUrl, navTime, events }] → the same shape, masked. The input is left as it is.
export function redactBlocks(blocks) {
  const masker = createMasker();
  const masked = blocks.map((b) => ({
    ...b,
    navUrl: b.navUrl ? redactRecord({ url: b.navUrl }, masker).url : b.navUrl,
    events: b.events.map((r) => redactRecord(r, masker)),
  }));
  const echo = createEcho(masker.known);
  return masked.map((b) => ({ ...b, navUrl: b.navUrl ? echo(b.navUrl) : b.navUrl, events: b.events.map((r) => echoRecord(r, echo)) }));
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSeznamRequest, isSeznamSemHost, flattenUserData, readConsentMode } from '../lib/seznam.js';

// The PageView envelope is the shape of a captured request (the reference the
// sibling tracking-auditor uses), with synthetic ids and example.com. The
// conversion and user-data bodies use the field names sul.js sent from
// test-pages/seznam-sem.html (see lib/seznam.js). All values are invented.
//
// The hashes are SHA-256 of the shared known-plaintext test set
// (test@example.com / 420601234567 / max / mustermann). The parser does not
// depend on how sul.js normalises a value before hashing it.

const SEM_ID = 'abc123def456ghi789jkl012';
const URL_ = 'https://sem.seznam.cz/rtgconv';
const PAGE = 'https://www.example.com/';

const CONSENT_GRANTED = {
  ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted',
  analytics_storage: 'granted', functionality_storage: 'granted',
};
const IDS = {
  udid: '01a1e6be-0000-7000-8000-000000000001',
  sid: 'id=1234567890123456789|t=1794872587.583|te=1794872587.583|c=00000000000000000000000000000000',
  _version: '1.7',
};
const USER_DATA = {
  em: '973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b',
  ph: '017e1dfc8e9eb92d8304e9d932f0cb5877c111a780f7eaa46363b4d1518fcf77',
  fn: '9baf3a40312f39849f46dad1040f2f039f1cffa1238c41e9db675315cfad39b6',
  ln: 'e32a370b7912ad78cc6a88fda605a5b3657e9c3b164cee669364aaf3f8cdbb36',
};

const body = (over = {}) => JSON.stringify({
  api: { name: 'SEM FE', version: '2.27.1' },
  schema_version: 'v2',
  user_ids: { ids: IDS },
  consent_mode: CONSENT_GRANTED,
  event_name: 'PageView',
  event_type: 'rtgconv',
  event_time: 1794872592043,
  event_url: PAGE,
  event_data: { sem_id: SEM_ID },
  pvid: '01a1e6be-0000-7000-8000-000000000002',
  ...over,
});

const PAGEVIEW = body();

const PURCHASE = body({
  event_name: 'Purchase',
  event_url: 'https://www.example.com/checkout/done',
  user_ids: { ids: IDS, user_data: USER_DATA },
  event_data: {
    sem_id: SEM_ID,
    content_type: 'product', currency: 'CZK', value: 1000, value_tax: 210,
    order_id: 'TEST-1794872600000', delivery_type: 'CESKA_POSTA', delivery_price: 121, payment_type: 'card',
    contents: [
      { id: 'TEST-1', quantity: 1, unit_price: 1210, content_name: 'Test product', content_category: 'Test | Category' },
      { id: 'TEST-2', quantity: 2, unit_price: 242, content_name: 'Second product' },
    ],
  },
});

// --- detection -------------------------------------------------------------
test('only POSTs to sem.seznam.cz/rtgconv are claimed', () => {
  assert.equal(isSeznamSemHost('sem.seznam.cz'), true);
  assert.equal(isSeznamSemHost('SEM.SEZNAM.CZ'), true);
  assert.equal(isSeznamSemHost('l.seznam.cz'), false);
  assert.equal(parseSeznamRequest(`https://l.seznam.cz/sul.js?id=${SEM_ID}`, null), null);   // the loader, not an event
  assert.equal(parseSeznamRequest('https://c.seznam.cz/conv?id=12345', PAGEVIEW), null);
  assert.equal(parseSeznamRequest('https://h.seznam.cz/udid', PAGEVIEW), null);
  assert.equal(parseSeznamRequest('https://sem.seznam.cz/other', PAGEVIEW), null);
  assert.equal(parseSeznamRequest('https://sem.seznam.cz.example.com/rtgconv', PAGEVIEW), null);
});

test('a request without an event name is not a card', () => {
  assert.equal(parseSeznamRequest(URL_, null), null);
  assert.equal(parseSeznamRequest(URL_, ''), null);
  assert.equal(parseSeznamRequest(URL_, 'not json'), null);
  assert.equal(parseSeznamRequest(URL_, '[]'), null);
  assert.equal(parseSeznamRequest(URL_, body({ event_name: '' })), null);
  // A query parameter must not stand in for the body.
  assert.equal(parseSeznamRequest(`${URL_}?event_name=Purchase`, '{}'), null);
});

// --- page view -------------------------------------------------------------
test('PageView: event, SEM id, page and library come from the body', () => {
  const r = parseSeznamRequest(URL_, PAGEVIEW);
  assert.equal(r.provider, 'seznam');
  assert.equal(r.method, 'POST');
  assert.equal(r.event, 'PageView');
  assert.equal(r.eventType, 'rtgconv');
  assert.equal(r.semId, SEM_ID);
  assert.equal(r.pageUrl, PAGE);
  assert.equal(r.timestamp, 1794872592043);
  assert.equal(r.pageViewId, '01a1e6be-0000-7000-8000-000000000002');
  assert.equal(r.schemaVersion, 'v2');
  assert.equal(r.library, 'SEM FE 2.27.1');
  assert.equal(r.deviceId, IDS.udid);
  assert.equal(r.sid, IDS.sid);
  assert.equal(r.revenue, null);
  assert.equal(r.orderId, null);
  assert.equal(r.contents, null);
  assert.equal(r.otherData, null);
  assert.equal(r.userData, null);
  assert.deepEqual(r.identifiers, { email: 0, phone: 0, name: 0, address: 0 });
  assert.equal(r.flags.ecommerce, false);
});

test('the body also arrives as a HAR postData object', () => {
  const r = parseSeznamRequest(URL_, { mimeType: 'text/plain;charset=UTF-8', text: PAGEVIEW });
  assert.equal(r.event, 'PageView');
  assert.equal(r.bodyParams.event_name, 'PageView');
});

// --- conversion ------------------------------------------------------------
test('Purchase: value, currency, order id and contents are read off event_data', () => {
  const r = parseSeznamRequest(URL_, PURCHASE);
  assert.equal(r.event, 'Purchase');
  assert.deepEqual(r.revenue, { value: '1000', currency: 'CZK' });
  assert.equal(r.orderId, 'TEST-1794872600000');
  assert.equal(r.flags.ecommerce, true);
  assert.equal(r.flags.itemCount, 2);
  assert.deepEqual(r.contents[0], {
    id: 'TEST-1', name: 'Test product', category: 'Test | Category', quantity: '1', unitPrice: '1210',
  });
  assert.equal(r.contents[1].category, null);
});

test('event_data fields without a row of their own are kept verbatim', () => {
  const r = parseSeznamRequest(URL_, PURCHASE);
  assert.deepEqual(r.otherData, {
    content_type: 'product', value_tax: '210', delivery_type: 'CESKA_POSTA', delivery_price: '121', payment_type: 'card',
  });
});

test('a value without a currency is shown without guessing one', () => {
  const r = parseSeznamRequest(URL_, body({ event_name: 'Lead', event_data: { sem_id: SEM_ID, value: 100 } }));
  assert.deepEqual(r.revenue, { value: '100', currency: null });
});

// --- user data -------------------------------------------------------------
test('user_ids.user_data is reported field by field with its hash form', () => {
  const r = parseSeznamRequest(URL_, PURCHASE);
  assert.deepEqual(Object.keys(r.userData), ['em', 'ph', 'fn', 'ln']);
  assert.deepEqual(r.userData.em, { bucket: 'email', label: 'Email', hashed: true, algo: 'sha256' });
  assert.equal(r.flags.userData, true);
  assert.deepEqual(r.identifiers, { email: 1, phone: 1, name: 1, address: 0 });
});

test('plaintext and unknown user-data keys are shown as sent, not trusted', () => {
  const ud = flattenUserData({ em: 'test@example.com', zz: 'abc', ph: '', fn: [], ln: { v: 1 } });
  assert.deepEqual(ud, {
    em: { bucket: 'email', label: 'Email', hashed: false, algo: null },
    zz: { bucket: null, label: 'zz', hashed: false, algo: null },
  });
  assert.equal(flattenUserData({}), null);
  assert.equal(flattenUserData(null), null);
  assert.equal(flattenUserData(['a']), null);
  assert.equal(flattenUserData({ em: ['a'.repeat(64), 'b'.repeat(64)] }).em.list.length, 2);
  // A hash in one slot must not hide plaintext in another.
  assert.equal(flattenUserData({ em: ['a'.repeat(64), 'test@example.com'] }).em.hashed, false);
  assert.equal(flattenUserData({ em: [{}] }), null);
});

// --- consent ---------------------------------------------------------------
test('consent_mode is read purpose by purpose, as sent', () => {
  const r = parseSeznamRequest(URL_, PAGEVIEW);
  assert.deepEqual(r.consent, {
    adStorage: 'granted', adUserData: 'granted', adPersonalization: 'granted',
    analyticsStorage: 'granted', functionalityStorage: 'granted',
  });
  const denied = parseSeznamRequest(URL_, body({ consent_mode: { ad_storage: 'denied', analytics_storage: 'denied' } }));
  assert.deepEqual(denied.consent, { adStorage: 'denied', analyticsStorage: 'denied' });
});

test('a missing consent_mode stays null rather than a default', () => {
  const r = parseSeznamRequest(URL_, body({ consent_mode: undefined }));
  assert.equal(r.consent, null);
  assert.equal(readConsentMode({}), null);
  assert.equal(readConsentMode('granted'), null);
});

// --- nothing is hidden ------------------------------------------------------
test('fields without a row of their own are listed as sent', () => {
  const r = parseSeznamRequest(URL_, body({ event_data: { sem_id: SEM_ID, currency: 'CZK', contents: 'x', spent_time: 4766 } }));
  assert.equal(r.revenue, null);
  assert.equal(r.contents, null);
  assert.deepEqual(r.otherData, { currency: 'CZK', contents: 'x', spent_time: '4766' });
  assert.equal(parseSeznamRequest(URL_, body({ event_data: { sem_id: SEM_ID, contents: [null, 'x'] } })).flags.itemCount, 0);
});

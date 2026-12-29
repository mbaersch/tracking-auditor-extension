import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactBlocks } from '../lib/redact.js';
import { parseGa4Request } from '../lib/ga4.js';
import { parseMetaRequest } from '../lib/meta.js';
import { parseUetRequest } from '../lib/uet.js';
import { parseTiktokRequest } from '../lib/tiktok.js';
import { parsePinterestRequest } from '../lib/pinterest.js';
import { parseGoogleAdsRequest } from '../lib/googleads.js';
import { parseFloodlightRequest } from '../lib/floodlight.js';
import { parseLinkedInWaRequest } from '../lib/linkedin.js';
import { parseRedditRequest } from '../lib/reddit.js';
import { parseSnapchatRequest } from '../lib/snapchat.js';
import { parseHubspotRequest } from '../lib/hubspot.js';
import { parseCriteoRequest } from '../lib/criteo.js';
import { parseTaboolaRequest } from '../lib/taboola.js';
import { parseOutbrainRequest } from '../lib/outbrain.js';
import { parseAwinRequest } from '../lib/awin.js';
import { parseOpenAiRequest } from '../lib/openai.js';
import { parseJentisRequest } from '../lib/jentis.js';
import { parseSeznamRequest } from '../lib/seznam.js';
import { DEMO_BLOCKS } from '../scripts/fixtures-demo.js';

const PARSERS = [parseGa4Request, parseMetaRequest, parseUetRequest, parseTiktokRequest, parsePinterestRequest, parseGoogleAdsRequest,
  parseFloodlightRequest, parseRedditRequest, parseSnapchatRequest, parseHubspotRequest, parseCriteoRequest, parseTaboolaRequest,
  parseOutbrainRequest, parseAwinRequest, parseOpenAiRequest, parseSeznamRequest, parseJentisRequest];

const PAGE = 'https://www.example.com/checkout/done/CANARYORDER77?gclid=CANARYclick&mail=canary%40example.org';
// Without an order parameter the number in the path is just a path segment.
const PLAIN_PAGE = PAGE.replace('/CANARYORDER77', '');
const parse = (url, body) => {
  for (const p of PARSERS) {
    const r = p(url, body, PAGE);
    if (r) return (Array.isArray(r) ? r : [r]).map((x) => ({ ...x, _originalUrl: url, _search: 'canary', _source: 'devtools' }));
  }
  throw new Error('not parsed: ' + url);
};
const redact = (records) => redactBlocks([{ navUrl: PAGE, navTime: 1, events: records }])[0];

const HASH = 'ca'.repeat(32);
const q = encodeURIComponent;
// One request per service, planted with an order id, a user / click id, a hash and plaintext.
const CASES = {
  ga4: [`https://www.google-analytics.com/g/collect?v=2&tid=G-ABC1234567&cid=CANARY.123&en=purchase&dl=${q(PAGE)}&ep.transaction_id=CANARYORDER77&epn.value=99&em=tv.1~em.${HASH}&ep.user_data.phone_number=%2B49CANARY`],
  meta: [`https://www.facebook.com/tr/?id=123456789012345&ev=Purchase&dl=${q(PAGE)}&fbp=fb.1.CANARY&ud[em]=${HASH}&ud[ph]=49CANARY&cd[order_id]=CANARYORDER77&cd[value]=99`],
  uet: [`https://bat.bing.com/action/0?ti=12345678&evt=custom&ea=purchase&sid=CANARYsid&vid=CANARYvid&msclkid=CANARYms&p=${q(PLAIN_PAGE)}&pid=${q('em=canary@example.org&ph=' + HASH)}&gv=99`],
  tiktok: ['https://analytics.tiktok.com/api/v2/pixel', JSON.stringify({ event: 'CompletePayment', message_id: 'm', context: { ad: { callback: 'x', ttclid: 'CANARYtt' }, user: { email: HASH, anonymous_id: 'CANARYanon' }, pixel: { code: 'CTEST0000000000000' }, page: { url: PAGE } }, properties: { value: 99, currency: 'EUR', order_id: 'CANARYORDER77' } })],
  pinterest: [`https://ct.pinterest.com/v3/?event=checkout&tid=2612345678901&pd=${q(JSON.stringify({ em: HASH, external_id: 'CANARYx' }))}&ed=${q(JSON.stringify({ order_id: 'CANARYORDER77', value: '99' }))}&ad=${q(JSON.stringify({ loc: PAGE }))}`],
  googleads: [`https://www.googleadservices.com/pagead/conversion/123456789/?label=AbC&value=99&currency_code=EUR&oid=CANARYORDER77&auid=CANARYauid&url=${q(PAGE)}&em=tv.1~em.${HASH}`],
  floodlight: [`https://ad.doubleclick.net/activity;src=1234567;type=sales0;cat=purch0;ord=CANARYORDER77;cost=99;qty=1;u1=canary%40example.org;auiddc=CANARYau;~oref=${q(PAGE)}?`],
  reddit: [`https://alb.reddit.com/rp.gif?id=a2_test123&event=Purchase&uuid=CANARYuuid&em=${HASH}&external_id=CANARYext&m.transactionId=CANARYORDER77&m.value=99`],
  snapchat: [`https://tr.snapchat.com/p?pid=00000000-0000-0000-0000-000000000001&ev=PURCHASE&u_c1=CANARYc1&u_sclid=CANARYcl&u_scsid=CANARYss&u_hem=${HASH}&e_tid=CANARYORDER77&e_pr=99&pl=${q(PAGE)}`],
  hubspot: [`https://track.hubspot.com/__ptq.gif?a=99999999&v=1.1&vi=CANARYvi&u=99999999.CANARYvi&pu=${q(PLAIN_PAGE)}&i=${q('email=canary@example.org&firstname=Canary')}`],
  criteo: [`https://sslwidget.criteo.com/event?a=12345&v=5.0&p0=${q('e=ce&m=[canary%40example.org]')}&p1=${q('e=vc&id=CANARYORDER77&p=[i%3D1%26pr%3D99%26q%3D1]')}&fu=${q(q(PAGE))}`],
  outbrain: [`https://tr.outbrain.com/unifiedPixel?marketerId=${'00ab'.repeat(8)}&name=purchase&dl=${q(PAGE)}&orderId=CANARYORDER77&orderValue=99&currency=EUR`],
  awin: [`https://www.awin1.com/sread.php?a=11783&b=99.00&cr=EUR&c=CANARYORDER77&d=DEFAULT%3A99.00&vc=&t=0&ch=aw&cks=CANARYcks&l=${q(PAGE)}&tt=ns&tv=2`],
  openai: ['https://bzr.openai.com/v1/sdk/events?pid=pxtest&st=oaiq-web&sv=1&t=1&ec=1', JSON.stringify({ obref: 'CANARYob', oppref: 'CANARYop', user: { in: { em: HASH, ct: 'Canary City' } }, events: [{ type: 'order_created', id: 'e1', timestamp_ms: 1, source_url: PLAIN_PAGE, data: { type: 'contents', amount: 9900, currency: 'EUR' } }] })],
  seznam: ['https://sem.seznam.cz/rtgconv', JSON.stringify({ event_name: 'Purchase', event_url: PAGE, user_ids: { ids: { udid: 'CANARYudid', sid: 'id=CANARY|t=1' }, user_data: { em: HASH, fn: 'Canary' } }, event_data: { sem_id: 'abc123def456ghi789jkl012', value: 99, currency: 'CZK', order_id: 'CANARYORDER77' } })],
  jentis: ['https://abc123.example.com/', JSON.stringify({ client: { clientTimestamp: 1, domain: '.example.com' }, cmd: {}, requestType: 'XMLHttpRequest', data: [
    { _id: 'CANARYuserdoc', action: 'upd', account: 'example-com.live', documentType: 'user', property: { whatever: 'Canary' } },
    { _id: 'e1', action: 'new', account: 'example-com.live', documentType: 'event', pluginid: 'jts_push_submit', parent: { user: 'CANARYuserdoc' }, system: { href: PAGE }, property: { jtspushedcommands: ['order', 'submit'], order_id: 'CANARYORDER77', email: 'canary@example.org' } }] })],
};

for (const [provider, [url, body]] of Object.entries(CASES)) {
  test(`${provider}: no planted value survives, the hit stays readable`, () => {
    const records = parse(url, body);
    const before = JSON.stringify(records);
    const { events } = redact(records);
    const text = JSON.stringify(events);
    assert.equal(text.match(/.{0,60}(?:canary|(?:ca){20}).{0,20}/i)?.[0], undefined);
    assert.equal(JSON.stringify(records), before, 'the live capture is not modified');
    records.forEach((r, i) => {
      for (const k of ['provider', 'event', 'en', 'ev', 'eventName', 'revenue', 'consent', 'identifiers', 'flags', 'tid', 'id', 'ti', 'code', 'pixelId', 'accountId', 'account', 'merchantId', 'semId']) {
        assert.deepEqual(events[i][k], r[k], k);
      }
      for (const [k, f] of Object.entries(r.userData || r.piiFields || {})) {
        assert.equal((events[i].userData || events[i].piiFields)[k].algo, f.algo, `hash form of ${k}`);
      }
    });
  });
}

test('linkedin /wa/: the decoded payload is masked', async () => {
  const payload = { pids: [1234567], time: 1, domain: 'example.com', url: PLAIN_PAGE, hem: HASH, liFatId: 'CANARYfat', signalType: 'CLICK' };
  const r = await parseLinkedInWaRequest('https://px.ads.linkedin.com/wa/', btoa(JSON.stringify(payload)));
  assert.ok(r && r.hem);
  const { events: [out] } = redact([r]);
  assert.equal(JSON.stringify(out).match(/.{0,60}(?:canary|(?:ca){20}).{0,20}/i)?.[0], undefined);
  assert.equal(out.pid, r.pid);
});

test('the same value gets the same placeholder across hits and services', () => {
  const { events: [ga4, meta], navUrl } = redact([...parse(...CASES.ga4), ...parse(...CASES.meta)]);
  assert.match(ga4.transactionId, /^redacted-\d+$/);
  assert.equal(ga4.transactionId, meta.orderId);
  assert.ok(new URL(navUrl).pathname.endsWith('/' + ga4.transactionId), navUrl);
  assert.notEqual(ga4.queryParams.cid, ga4.transactionId);
});

test('tunnelled originals and taggrs ciphertext do not carry the hit along', () => {
  const [r] = parse(...CASES.ga4);
  const { events: [out] } = redact([{ ...r, _originalUrl: 'https://sst.example.com/abc?x=' + btoa('cid=CANARY.123&en=purchase'), _taggrs: { host: 't.example.com', endpoint: 'https://t.example.com/x', clientId: 'CANARY', cipherU: 'CANARY', cipherB: null } }]);
  assert.equal(out._originalUrl, 'https://sst.example.com/redacted');
  assert.equal(out._taggrs.cipherU, 'redacted');
  assert.equal(JSON.stringify(out).match(/.{0,60}canary.{0,20}/i)?.[0], undefined);
});

test('ordinary parameters are left alone', () => {
  const url = 'https://www.google-analytics.com/g/collect?v=2&tid=G-ABC1234567&en=view_item&gcs=G111&gcd=13r3r3r2r5l1&dl=https%3A%2F%2Fwww.example.com%2Fshop%3Fcolor%3Dred&dt=Fuel%20Rods&ep.item_name=Fuel&epn.value=42&pr1=id119~nmFuel';
  const [r] = parse(url);
  const { events: [out] } = redact([r]);
  assert.equal(out.effectiveUrl, url);
  assert.deepEqual(out.queryParams, r.queryParams);
});

test('demo capture: every service, no known identifier left', () => {
  const records = DEMO_BLOCKS.flatMap((b) => b.requests.flatMap((r) => { try { return parse(r.url, r.postData); } catch (e) { return []; } }));
  assert.ok(records.length > 10);
  assert.doesNotMatch(JSON.stringify(redact(records).events),
    /.{0,60}(?:ORD-1024|demo@example\.com|Demo User|demo1234visitortoken|oai-demo-click|a7f3c1d2-4e5b)/);
});

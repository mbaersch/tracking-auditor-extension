import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeByPageUrl } from '../lib/pageroute.js';
import { parseGa4Request } from '../lib/ga4.js';
import { parseUetRequest } from '../lib/uet.js';
import { docLocation } from '../lib/cardfields.js';

const A = 'https://shop.example.com/category/shoes?sort=price';
const B = 'https://shop.example.com/product/123';

test('late hit reporting the previous page goes to the previous block', () => {
  assert.equal(routeByPageUrl(A, B, A), 'previous');
});

test('hit reporting the current page stays', () => {
  assert.equal(routeByPageUrl(B, B, A), 'current');
});

test('reload of the same URL is ambiguous → current', () => {
  assert.equal(routeByPageUrl(A, A, A), 'current');
});

test('unknown / missing / unparsable URL or no previous block → current', () => {
  assert.equal(routeByPageUrl(null, B, A), 'current');
  assert.equal(routeByPageUrl('not a url', B, A), 'current');
  assert.equal(routeByPageUrl(A, B, null), 'current');
  assert.equal(routeByPageUrl(A, null, null), 'current');
  assert.equal(routeByPageUrl('https://other.example.org/', B, A), 'current');
});

test('hash and trailing slash are ignored', () => {
  assert.equal(routeByPageUrl('https://shop.example.com/category/shoes/?sort=price#top', B, A), 'previous');
});

test('hit without query string still matches by path', () => {
  assert.equal(routeByPageUrl('https://shop.example.com/category/shoes', B, A), 'previous');
});

test('path-only match on both pages (only query differs) stays current', () => {
  const p1 = 'https://shop.example.com/list?page=1';
  const p2 = 'https://shop.example.com/list?page=2';
  assert.equal(routeByPageUrl('https://shop.example.com/list', p2, p1), 'current');
  assert.equal(routeByPageUrl(p1, p2, p1), 'previous');            // exact query match wins
});

test('end-to-end: GA4 user_engagement dl routes to the previous page', () => {
  const url = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST123&cid=1.2&en=user_engagement&_et=5000&dl='
    + encodeURIComponent(A);
  const recs = parseGa4Request(url, null, B);
  const r = Array.isArray(recs) ? recs[0] : recs;
  assert.ok(r, 'GA4 parser should claim the hit');
  assert.equal(routeByPageUrl(docLocation(r), B, A), 'previous');
});

test('end-to-end: Bing pageHide p routes to the previous page', () => {
  const url = 'https://bat.bing.com/action/0?ti=12345678&evt=pageHide&p=' + encodeURIComponent(A);
  const r = parseUetRequest(url, null, B);
  assert.ok(r, 'UET parser should claim the hit');
  assert.equal(routeByPageUrl(docLocation(r), B, A), 'previous');
});

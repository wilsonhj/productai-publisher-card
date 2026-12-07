import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.ts';
import { createComparisonAdvisor } from '../src/comparison-ai.ts';
import { comparisonSettings } from '../src/comparison-settings.ts';
import type { ComparisonResult } from '../src/comparison.ts';
import { cards } from '../src/cards.ts';
import { fixtureDeals } from '../src/deals/fixture.ts';
import { readJson, startApp } from './fixtures/http.ts';

const cardId = 'scarlett-2i2';
const request = { cardId, prompt: 'Compare returns and pickup', zip: '00000' };
const empty = (mode: 'fixture' | 'live'): ComparisonResult => ({
  mode, options: [], evidence: [], notice: 'No listings were returned.',
});

test('comparison requires an explicit same-origin action for a known card', async t => {
  const calls: unknown[] = [];
  const logs = t.mock.method(console, 'info', () => {});
  const app = await startApp(t, {
    mode: 'fixture', deals: fixtureDeals, comparison: {
      mode: 'fixture',
      lookup: async (card, input) => { calls.push([card.id, input]); return empty('fixture'); },
    },
  });
  const page = await app.request(`/cards/${cardId}/compare`);
  assert.match(await page.text(), /Research buying options/i);
  assert.equal(calls.length, 0);
  await readJson(await app.request('/api/comparison'), 405);
  await readJson(await app.request('/api/comparison', {
    method: 'POST', headers: { Origin: 'https://example.net', 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  }), 403);
  const wrongHost = await app.raw('/api/comparison', {
    method: 'POST', headers: { Host: 'example.net', Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  assert.equal(wrongHost.status, 403);
  await readJson(await app.post('/api/comparison', { ...request, merchant: 'example.net' }), 400);
  await readJson(await app.post('/api/comparison', { ...request, zip: '12' }), 400);
  await readJson(await app.post('/api/comparison', { ...request, cardId: 'missing' }), 404);
  assert.equal(calls.length, 0);

  assert.equal((await readJson(await app.post('/api/comparison', request), 200)).mode, 'fixture');
  assert.deepEqual(calls, [[cardId, { prompt: request.prompt, zip: request.zip }]]);
  const logged = logs.mock.calls.flatMap(call => call.arguments).join(' ');
  assert.doesNotMatch(logged, /Compare returns|00000|scarlett-2i2/);
});

test('comparison mode protects hosted access and the fixture never enables an advisor', () => {
  assert.equal(comparisonSettings({}, 'fixture', true)?.mode, 'fixture');
  assert.equal(comparisonSettings({}, 'fixture', false), undefined);
  assert.equal(comparisonSettings({}, 'live', true), undefined);
  assert.equal(comparisonSettings({ COMPARISON_MODE: 'off' }, 'fixture', true), undefined);
  assert.throws(() => comparisonSettings({ COMPARISON_MODE: 'live' }, 'fixture', true), /matching DEALS_MODE/);
  assert.throws(() => comparisonSettings({ COMPARISON_MODE: 'live' }, 'live', true), /SERPER_API_KEY/);
  assert.throws(() => comparisonSettings({ COMPARISON_MODE: 'fixture' }, 'fixture', false), /loopback/);
  assert.throws(() => comparisonSettings({ COMPARISON_AI: 'claude' }, 'fixture', true), /requires COMPARISON_MODE=live/);
});

test('provider failures and incompatible results use a generic response', async t => {
  t.mock.method(console, 'info', () => {});
  let mismatch = false;
  const app = await startApp(t, {
    mode: 'fixture', deals: fixtureDeals, comparison: { mode: 'fixture', lookup: async () => {
      if (mismatch) return empty('live');
      throw new Error('provider details must never be returned');
    } },
  });
  assert.deepEqual(await readJson(await app.post('/api/comparison', request), 502), { mode: 'fixture', error: 'unavailable' });
  mismatch = true;
  assert.deepEqual(await readJson(await app.post('/api/comparison', request), 502), { mode: 'fixture', error: 'unavailable' });
});

test('local live comparison bounds concurrency and total actions and keeps results if the advisor fails', async t => {
  t.mock.method(console, 'info', () => {});
  const entered = Promise.withResolvers<void>();
  const first = Promise.withResolvers<ComparisonResult>();
  let calls = 0;
  const app = await startApp(t, {
    mode: 'live', deals: fixtureDeals, comparison: { mode: 'live', lookup: async () => {
      if (++calls === 1) { entered.resolve(); return first.promise; }
      return empty('live');
    }, recommend: async () => { throw new Error('advisor unavailable'); } },
  });
  const pending = app.post('/api/comparison', request);
  await entered.promise;
  // A run in progress clears on its own; the used-up allowance below lasts until restart. The reader words them differently.
  assert.deepEqual(await readJson(await app.post('/api/comparison', request), 429), { mode: 'live', error: 'busy' });
  first.resolve(empty('live'));
  const initial = await readJson(await pending, 200);
  assert(!('decision' in initial));
  for (let i = 1; i < 20; i++) await readJson(await app.post('/api/comparison', request), 200);
  assert.deepEqual(await readJson(await app.post('/api/comparison', request), 429), { mode: 'live', error: 'allowance_used' });
  assert.equal(calls, 20);
});

test('research is refused when it is off, for a non-JSON or oversized body, and on any public profile', async t => {
  t.mock.method(console, 'info', () => {});
  let calls = 0;
  const comparison = { mode: 'fixture' as const, lookup: async () => { calls += 1; return empty('fixture'); } };

  const off = await startApp(t, { mode: 'fixture', deals: fixtureDeals });
  await readJson(await off.post('/api/comparison', request), 404);
  assert.doesNotMatch(await (await off.request(`/cards/${cardId}/compare`)).text(), /Research buying options/i);

  const on = await startApp(t, { mode: 'fixture', deals: fixtureDeals, comparison });
  const send = (contentType: string, body: string) => on.request('/api/comparison', {
    method: 'POST', headers: { Origin: on.origin, 'Content-Type': contentType }, body,
  });
  await readJson(await send('text/plain', JSON.stringify(request)), 415);
  await readJson(await send('application/json', JSON.stringify({ ...request, prompt: 'x'.repeat(5000) })), 413);
  await readJson(await on.post('/api/comparison', { ...request, prompt: 'x'.repeat(601) }), 400);
  assert.equal(calls, 0);

  // Research spends the operator's own search allowance, so it may not be combined with any profile others can reach.
  const base = { mode: 'fixture' as const, deals: fixtureDeals, comparison };
  const hosted = { host: 'cards.example.com', token: 'a'.repeat(32) };
  assert.throws(() => createApp({ ...base, hosted }), /Buying-options research/);
  assert.throws(() => createApp({ ...base, fixturePreviewHost: 'preview.example.com' }), /Buying-options research/);
  assert.throws(() => createApp({ ...base, mode: 'live' }), /Buying-options research/);
  assert.throws(() => createApp({ ...base, comparison: { ...comparison, recommend: async () => undefined } }), /Buying-options research/);
});

test('Claude can select only provided listings and reason codes, and fixtures invoke no model', async () => {
  let called = 0;
  const advisor = createComparisonAdvisor(async () => {
    called++;
    return { picks: [
      { id: 'other', reason: 'compare_price' },
      { id: 'observed', reason: '<script>claim a discount</script>' },
      { id: 'observed', reason: 'matching_title' },
    ] };
  });
  const option: ComparisonResult['options'][number] = {
    id: 'observed', title: 'Listed product', priceCents: 10000, currency: 'USD',
    condition: 'unspecified', merchant: 'Example', relation: 'matching_title',
    url: 'https://example.com/listing', observedAt: '2026-12-06T00:00:00Z',
  };
  const fixture = await advisor(cards[0], request, { ...empty('fixture'), options: [option] });
  assert.equal(fixture, undefined);
  assert.equal(called, 0);
  const result = await advisor(cards[0], request, { ...empty('live'), options: [option] });
  assert.equal(called, 1);
  assert.deepEqual(result?.picks.map(pick => pick.id), ['observed']);
  assert.doesNotMatch(JSON.stringify(result), /script|discount/);
});

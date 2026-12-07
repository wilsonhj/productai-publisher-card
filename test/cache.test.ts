import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DealsError } from '../src/contract.ts';
import type { Card, Deals, Outcome, ProviderLookup } from '../src/contract.ts';
import { cachedDeals } from '../src/deals/cache.ts';
import { fixtureDeals } from '../src/deals/fixture.ts';
import { readJson, scarlett, startApp } from './fixtures/http.ts';

const start = Date.parse('2026-12-05T10:00:00.000Z');

// Each card's id differs from its merchant, so a test can tell which one the cache reported.
function cardFor(merchant: string, id = `card:${merchant}`): Card {
  return {
    id, productName: 'Example product', claim: 'Example editorial claim.',
    sourceUrl: 'https://example.com/source', retailerUrl: `https://${merchant}/product`, merchant,
  };
}

function answer(merchant: string, extra: Partial<ProviderLookup> = {}): ProviderLookup {
  return {
    mode: 'fixture', merchant, state: 'offers', capsule: 'Example capsule.', channels: ['web'], caveats: [],
    evidenceAt: '2026-12-01T00:00:00.000Z', freshness: 'measured', checkoutLink: `https://${merchant}/cart`,
    offers: [{
      title: 'Ten percent off', testStatus: 'green', testedAt: '2026-12-01T00:00:00.000Z',
      destination: `https://${merchant}/offer`, codeRef: 'ref-1', percentOff: 10, minimumSpendCents: null,
      endsOn: null,
    }],
    deals: [{
      title: 'Sale page', percentOff: null, amountOffCents: 500, minimumSpendCents: null, endsOn: null,
      destination: `https://${merchant}/sale`,
    }],
    ...extra,
  };
}

function clock() {
  let at = start;
  return { now: () => at, advance: (ms: number) => { at += ms; }, iso: () => new Date(at).toISOString() };
}

// A wrapped adapter that counts calls. `reply` decides each answer; the default is a fresh offers answer.
function adapter(reply: (card: Card, call: number) => ProviderLookup | Promise<ProviderLookup> = c => answer(c.merchant)) {
  const lookups: string[] = [];
  const reports: [string, string, Outcome][] = [];
  const deals: Deals = {
    async lookup(card) {
      lookups.push(card.merchant);
      return reply(card, lookups.length);
    },
    async report(merchant, codeRef, outcome) {
      reports.push([merchant, codeRef, outcome]);
    },
  };
  return { deals, lookups, reports };
}

// A promise the test settles by hand, to hold a provider call in flight.
function pending() {
  let resolve!: (value: ProviderLookup) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<ProviderLookup>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('a second lookup within the lifetime makes no provider call and keeps the first fetch time', async () => {
  const time = clock();
  const reused: string[] = [];
  const { deals, lookups } = adapter();
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });

  const first = await cached.lookup(cardFor('example.com'));
  assert.equal(first.checkedAt, '2026-12-05T10:00:00.000Z');
  assert.equal(first.reused, undefined);
  assert.deepEqual(reused, []);

  time.advance(600_000);
  const second = await cached.lookup(cardFor('example.com'));
  assert.deepEqual(lookups, ['example.com']);
  assert.deepEqual(second, { ...first, reused: true });
  assert.deepEqual(reused, ['card:example.com']);

  await cached.lookup(cardFor('example.com'));
  assert.deepEqual(lookups, ['example.com']);
  assert.deepEqual(reused, ['card:example.com', 'card:example.com']);
});

test('the merchant is matched without regard to case', async () => {
  const time = clock();
  const reused: string[] = [];
  const { deals, lookups } = adapter();
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });

  await cached.lookup(cardFor('Example.com'));
  await cached.lookup(cardFor('EXAMPLE.COM'));
  assert.deepEqual(lookups, ['Example.com']);
  assert.deepEqual(reused, ['card:EXAMPLE.COM']);
});

test('a card-aware adapter gets a fresh read for another retailer host and cannot return off-card links', async () => {
  const provider = adapter(card => answer(card.merchant, { checkoutLink: card.retailerUrl }));
  const cached = cachedDeals(provider.deals, { seconds: 900, now: () => start });
  const first = { ...cardFor('example.com'), retailerUrl: 'https://shop.example.com/product' };
  const second = { ...first, retailerUrl: 'https://outlet.example.com/product' };
  assert.equal((await cached.lookup(first)).checkoutLink, first.retailerUrl);
  const fresh = await cached.lookup(second);
  assert.equal(fresh.checkoutLink, second.retailerUrl);
  assert.equal(fresh.reused, undefined);
  assert.deepEqual(await cached.lookup(second), { ...fresh, reused: true });
  assert.deepEqual(provider.lookups, ['example.com', 'example.com']);

  const offCard = adapter(card => answer(card.merchant, { checkoutLink: first.retailerUrl }));
  assert.equal((await cachedDeals(offCard.deals, { seconds: 900 }).lookup(second)).checkoutLink, null);
});

test('the shipped fixture card exposes its offline offer and deal links with reuse enabled or disabled', async t => {
  for (const seconds of [0, 900]) {
    const app = await startApp(t, { mode: 'fixture', deals: cachedDeals(fixtureDeals, { seconds }) });
    const body = await readJson(await app.post('/api/offers/check', { cardId: scarlett }), 200);
    assert.deepEqual(body.offers.map(offer => [offer.destination, offer.linkKind, offer.feedbackToken]), [
      ['https://example.com/reveal?a=2&a=1&ref=x%2Fy', 'reveal_code', null],
      ['https://example.com/store', 'store_page', null],
    ]);
    assert.deepEqual(body.deals.map(deal => deal.destination), ['https://example.com/clearance']);
  }
});

test('an answer is reused up to the last millisecond of the lifetime and fetched again at the boundary', async () => {
  const time = clock();
  const reused: string[] = [];
  const { deals, lookups } = adapter();
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });

  await cached.lookup(cardFor('example.com'));
  time.advance(899_999);
  const late = await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 1);
  assert.equal(late.checkedAt, '2026-12-05T10:00:00.000Z');

  time.advance(1);
  const fresh = await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 2);
  assert.equal(fresh.checkedAt, '2026-12-05T10:15:00.000Z');
  assert.equal(reused.length, 1);

  // The new answer starts a new lifetime.
  time.advance(899_999);
  await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 2);
});

test('the lifetime runs from when the provider call resolved, not from when it began', async () => {
  const time = clock();
  const held = pending();
  const { deals, lookups } = adapter((card, call) => call === 1 ? held.promise : answer(card.merchant));
  const cached = cachedDeals(deals, { seconds: 10, now: time.now });

  const first = cached.lookup(cardFor('example.com'));
  time.advance(4_000);
  held.resolve(answer('example.com'));
  assert.equal((await first).checkedAt, '2026-12-05T10:00:04.000Z');

  time.advance(9_999);
  await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 1);
  time.advance(1);
  await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 2);
});

test('each merchant has its own answer and its own lifetime', async () => {
  const time = clock();
  const { deals, lookups } = adapter();
  const cached = cachedDeals(deals, { seconds: 900, now: time.now });

  const a = await cached.lookup(cardFor('a.example'));
  time.advance(600_000);
  const b = await cached.lookup(cardFor('b.example'));
  assert.deepEqual(lookups, ['a.example', 'b.example']);
  assert.equal(a.merchant, 'a.example');
  assert.equal(b.merchant, 'b.example');
  assert.equal(b.checkedAt, '2026-12-05T10:10:00.000Z');

  // a.example expires here; b.example is still inside its lifetime.
  time.advance(300_000);
  assert.equal((await cached.lookup(cardFor('b.example'))).checkedAt, '2026-12-05T10:10:00.000Z');
  assert.equal((await cached.lookup(cardFor('a.example'))).checkedAt, '2026-12-05T10:15:00.000Z');
  assert.deepEqual(lookups, ['a.example', 'b.example', 'a.example']);
});

test('every valid answer is cached whatever its state', async () => {
  const states: ProviderLookup['state'][] = ['offers', 'empty', 'scoped_negative', 'untested', 'withheld', 'unresolved'];
  for (const state of states) {
    const time = clock();
    const { deals, lookups } = adapter(card => answer(card.merchant, { state, offers: [], deals: [] }));
    const cached = cachedDeals(deals, { seconds: 900, now: time.now });
    await cached.lookup(cardFor('example.com'));
    const again = await cached.lookup(cardFor('example.com'));
    assert.equal(lookups.length, 1, state);
    assert.equal(again.state, state);
  }
});

test('an error is passed through unchanged, is not cached, and is not retried', async () => {
  const time = clock();
  const reused: string[] = [];
  const failure = new DealsError(429, 'rate_limited', 30);
  const { deals, lookups } = adapter((card, call) => {
    if (call === 1) throw failure;
    return answer(card.merchant);
  });
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });

  await assert.rejects(cached.lookup(cardFor('example.com')), error => error === failure);
  assert.equal(lookups.length, 1);

  const next = await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 2);
  assert.equal(next.state, 'offers');
  assert.deepEqual(reused, []);
});

test('a failed refetch after expiry is not papered over with the old answer, and is not remembered', async () => {
  const time = clock();
  const { deals, lookups } = adapter((card, call) => {
    if (call === 2) throw new DealsError(503, 'unavailable');
    return answer(card.merchant);
  });
  const cached = cachedDeals(deals, { seconds: 10, now: time.now });

  await cached.lookup(cardFor('example.com'));
  time.advance(10_000);
  await assert.rejects(cached.lookup(cardFor('example.com')), DealsError);
  // The expired answer is not served in place of the error, and the failure is not remembered.
  const third = await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 3);
  assert.equal(third.checkedAt, '2026-12-05T10:00:10.000Z');
});

test('concurrent lookups for one merchant share a single provider call', async () => {
  const time = clock();
  const reused: string[] = [];
  const held = pending();
  const { deals, lookups } = adapter(() => held.promise);
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });

  const all = [cached.lookup(cardFor('example.com')), cached.lookup(cardFor('Example.com')),
    cached.lookup(cardFor('example.com'))];
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(lookups, ['example.com']);

  time.advance(2_000);
  held.resolve(answer('example.com'));
  const [a, b, c] = await Promise.all(all);
  assert.deepEqual(lookups, ['example.com']);
  assert.equal(a.checkedAt, '2026-12-05T10:00:02.000Z');
  assert.equal(a.reused, undefined);
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.notEqual(b, a);
  assert.notEqual(b.offers, a.offers);
  // Each caller answered by a call it did not start counts as one reuse.
  assert.deepEqual(reused, ['card:Example.com', 'card:example.com']);
  assert.deepEqual(await cached.lookup(cardFor('example.com')), { ...a, reused: true });
  assert.deepEqual(lookups, ['example.com']);
  assert.deepEqual(reused, ['card:Example.com', 'card:example.com', 'card:example.com']);
});

test('a caller who joins an in-flight lookup gets the live answer, not one marked reused', async () => {
  const time = clock();
  const reused: string[] = [];
  const held = pending();
  const { deals, lookups } = adapter(() => held.promise);
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });

  const both = [cached.lookup(cardFor('example.com', 'first')), cached.lookup(cardFor('example.com', 'second'))];
  await new Promise(resolve => setImmediate(resolve));
  time.advance(2_000);
  held.resolve(answer('example.com'));
  const [a, b] = await Promise.all(both);
  assert.deepEqual(lookups, ['example.com']);
  assert.notEqual(a.reused, true);
  assert.notEqual(b.reused, true);
  assert.equal(a.checkedAt, '2026-12-05T10:00:02.000Z');
  assert.equal(b.checkedAt, a.checkedAt);
  // The joined call spent no provider request, so the reuse metric still counts it.
  assert.deepEqual(reused, ['second']);

  time.advance(60_000);
  const later = await cached.lookup(cardFor('example.com', 'later'));
  assert.equal(later.reused, true);
  assert.equal(later.checkedAt, a.checkedAt);
  assert.deepEqual(lookups, ['example.com']);
});

test('two cards that share a store share its answer, and each reuse names the card that asked', async () => {
  const time = clock();
  const reused: string[] = [];
  const held = pending();
  const { deals, lookups } = adapter((card, call) => call === 1 ? held.promise : answer(card.merchant));
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });
  const first = cardFor('example.com', 'first-card');
  const second = cardFor('example.com', 'second-card');

  // Overlapping: the first card starts the call, and both cards join it while it is in flight.
  const overlapping = [cached.lookup(first), cached.lookup(second), cached.lookup(first), cached.lookup(second)];
  await new Promise(resolve => setImmediate(resolve));
  held.resolve(answer('example.com'));
  await Promise.all(overlapping);
  assert.deepEqual(lookups, ['example.com']);
  assert.deepEqual(reused, ['second-card', 'first-card', 'second-card']);

  // Stored hits, asked by each card in turn.
  await cached.lookup(second);
  await cached.lookup(first);
  assert.deepEqual(lookups, ['example.com']);
  assert.deepEqual(reused, ['second-card', 'first-card', 'second-card', 'second-card', 'first-card']);
});

test('a call in flight for one merchant does not hold up or absorb another merchant', async () => {
  const time = clock();
  const held = pending();
  const { deals, lookups } = adapter(card => card.merchant === 'slow.example' ? held.promise : answer(card.merchant));
  const cached = cachedDeals(deals, { seconds: 900, now: time.now });

  const slow = cached.lookup(cardFor('slow.example'));
  const fast = await cached.lookup(cardFor('fast.example'));
  assert.equal(fast.merchant, 'fast.example');
  assert.deepEqual(lookups, ['slow.example', 'fast.example']);
  held.resolve(answer('slow.example'));
  assert.equal((await slow).merchant, 'slow.example');
});

test('when a shared call fails every waiting lookup rejects with it and nothing is stored', async () => {
  const time = clock();
  const reused: string[] = [];
  const held = pending();
  const failure = new DealsError(503, 'unavailable');
  const { deals, lookups } = adapter((card, call) => call === 1 ? held.promise : answer(card.merchant));
  const cached = cachedDeals(deals, { seconds: 900, now: time.now, onReuse: id => reused.push(id) });

  const all = [cached.lookup(cardFor('example.com')), cached.lookup(cardFor('example.com'))];
  await new Promise(resolve => setImmediate(resolve));
  held.reject(failure);
  const settled = await Promise.allSettled(all);
  assert.deepEqual(settled, [{ status: 'rejected', reason: failure }, { status: 'rejected', reason: failure }]);
  assert.equal(lookups.length, 1);

  const next = await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 2);
  assert.equal(next.state, 'offers');
  assert.deepEqual(reused, []);
});

test('zero or negative seconds turns caching off: every lookup calls the provider and none are shared', async () => {
  for (const seconds of [0, -5]) {
    const time = clock();
    const reused: string[] = [];
    const { deals, lookups } = adapter();
    const cached = cachedDeals(deals, { seconds, now: time.now, onReuse: id => reused.push(id) });

    const first = await cached.lookup(cardFor('example.com'));
    assert.equal(first.checkedAt, '2026-12-05T10:00:00.000Z');
    time.advance(1_000);
    const second = await cached.lookup(cardFor('example.com'));
    assert.equal(second.checkedAt, '2026-12-05T10:00:01.000Z');
    assert.equal(lookups.length, 2);

    await Promise.all([cached.lookup(cardFor('example.com')), cached.lookup(cardFor('example.com'))]);
    assert.equal(lookups.length, 4);
    assert.deepEqual(reused, []);
  }
});

test('changing a returned answer does not change what the next caller gets', async () => {
  const time = clock();
  const { deals, lookups } = adapter();
  const cached = cachedDeals(deals, { seconds: 900, now: time.now });
  const expected = { ...answer('example.com'), checkedAt: '2026-12-05T10:00:00.000Z' };

  const first = await cached.lookup(cardFor('example.com'));
  assert.deepEqual(first, expected);
  first.state = 'empty';
  first.offers[0]!.title = 'changed';
  first.offers.push({ ...first.offers[0]!, codeRef: 'injected' });
  first.deals[0]!.destination = 'https://elsewhere.example/';
  first.deals.length = 0;
  first.channels.push('changed');
  first.caveats.push('changed');

  const second = await cached.lookup(cardFor('example.com'));
  assert.deepEqual(second, { ...expected, reused: true });
  second.offers.length = 0;
  assert.deepEqual(await cached.lookup(cardFor('example.com')), { ...expected, reused: true });
  assert.equal(lookups.length, 1);
});

test('the adapter changing its own answer afterwards does not change the stored one', async () => {
  const time = clock();
  const shared = answer('example.com');
  const { deals } = adapter(() => shared);
  const cached = cachedDeals(deals, { seconds: 900, now: time.now });

  await cached.lookup(cardFor('example.com'));
  shared.offers.length = 0;
  shared.deals[0]!.title = 'changed';
  const second = await cached.lookup(cardFor('example.com'));
  assert.equal(second.offers.length, 1);
  assert.equal(second.deals[0]!.title, 'Sale page');
});

test('a fetch time the provider already gave is kept, and the lifetime still runs from the fetch', async () => {
  const time = clock();
  const given = '2026-12-05T09:30:00.000Z';
  const { deals, lookups } = adapter(card => answer(card.merchant, { checkedAt: given }));
  const cached = cachedDeals(deals, { seconds: 900, now: time.now });

  assert.equal((await cached.lookup(cardFor('example.com'))).checkedAt, given);
  time.advance(899_999);
  assert.equal((await cached.lookup(cardFor('example.com'))).checkedAt, given);
  assert.equal(lookups.length, 1);

  const off = cachedDeals(deals, { seconds: 0, now: time.now });
  assert.equal((await off.lookup(cardFor('example.com'))).checkedAt, given);
});

test('the clock defaults to the real time', async () => {
  const { deals } = adapter();
  const cached = cachedDeals(deals, { seconds: 900 });
  const before = Date.now();
  const result = await cached.lookup(cardFor('example.com'));
  const stamped = Date.parse(result.checkedAt!);
  assert.equal(new Date(stamped).toISOString(), result.checkedAt);
  assert.ok(stamped >= before && stamped <= Date.now());
});

test('storing a new answer clears out expired ones and leaves the fresh ones alone', async () => {
  const time = clock();
  const reused: string[] = [];
  const { deals, lookups } = adapter();
  const cached = cachedDeals(deals, { seconds: 10, now: time.now, onReuse: id => reused.push(id) });

  await cached.lookup(cardFor('old.example'));
  time.advance(6_000);
  await cached.lookup(cardFor('fresh.example'));
  time.advance(5_000);
  // old.example is past its lifetime when this answer is stored; fresh.example is not.
  await cached.lookup(cardFor('new.example'));
  assert.equal(lookups.length, 3);

  await cached.lookup(cardFor('fresh.example'));
  await cached.lookup(cardFor('new.example'));
  assert.equal(lookups.length, 3);
  assert.deepEqual(reused, ['card:fresh.example', 'card:new.example']);

  const again = await cached.lookup(cardFor('old.example'));
  assert.equal(lookups.length, 4);
  assert.equal(again.checkedAt, '2026-12-05T10:00:11.000Z');
});

test('reports pass straight through and do not clear the stored answer', async () => {
  const time = clock();
  const { deals, lookups, reports } = adapter();
  const cached = cachedDeals(deals, { seconds: 900, now: time.now });

  await cached.lookup(cardFor('example.com'));
  await cached.report('example.com', 'ref-1', 'worked');
  assert.deepEqual(reports, [['example.com', 'ref-1', 'worked']]);
  await cached.lookup(cardFor('example.com'));
  assert.equal(lookups.length, 1);

  const failure = new DealsError(503, 'unavailable');
  deals.report = async () => { throw failure; };
  await assert.rejects(cached.report('example.com', 'ref-1', 'failed'), error => error === failure);
});

test('close passes through when the adapter has one and is harmless when it does not', async () => {
  const { deals } = adapter();
  let closed = 0;
  deals.close = async () => { closed += 1; };
  await cachedDeals(deals, { seconds: 900 }).close?.();
  assert.equal(closed, 1);

  const bare = cachedDeals(adapter().deals, { seconds: 900 });
  await bare.close?.();
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DealsError } from '../src/contract.ts';
import type { Card } from '../src/contract.ts';
import { PilotBudget } from '../src/deals/budget.ts';
import { cachedDeals } from '../src/deals/cache.ts';
import { fixtureDeals } from '../src/deals/fixture.ts';
import { createLiveDeals } from '../src/deals/live.ts';
import { Feedback } from '../src/feedback.ts';
import { checkoutEnvelope, expectedCheckout, expectedLiveShape, liveShapeEnvelope, offerRef, storeUrl, verificationRecord } from './fixtures/checkout.ts';

const card: Card = {
  id: 'example', productName: 'Example product', claim: 'Example editorial claim.',
  sourceUrl: 'https://example.com/source', retailerUrl: 'https://example.com/product', merchant: 'example.com',
};
const lookupTool = 'axioms_resolve_checkout';
const reportTool = 'report_code_outcome';
const endpoint = 'https://mcp.axioms.ai/mcp/deals';

function checkout() {
  return structuredClone(checkoutEnvelope);
}

type ToolCall = { name: string; arguments: Record<string, unknown> };
type ToolResponse = { result: unknown; sse?: boolean } | { error: { code: number; message: string; data?: unknown } };

function transportStub(
  reply: (call: ToolCall, signal: AbortSignal | null | undefined) => ToolResponse | Response | Promise<ToolResponse | Response>,
  advertised = [lookupTool, reportTool],
) {
  const methods: string[] = [];
  const calls: ToolCall[] = [];
  const stream = Promise.withResolvers<void>();
  const fetch: typeof globalThis.fetch = async (url, init = {}) => {
    assert.equal(String(url), endpoint);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer example-only');
    assert.equal(init?.redirect, 'error');
    if (init.method === 'GET') {
      stream.resolve();
      return new Response(null, { status: 405 });
    }
    if (init.method === 'DELETE') {
      assert.equal(headers.get('mcp-session-id'), 'example-session');
      methods.push('DELETE');
      return new Response(null, { status: 204 });
    }
    const request = JSON.parse(String(init.body));
    methods.push(request.method);
    const send = (body: ToolResponse, opts?: { session?: boolean }) => {
      const reply = 'result' in body ? { result: body.result } : body;
      const res = JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply });
      const headers = new Headers({ 'content-type': 'application/json' });
      if (opts?.session) headers.set('mcp-session-id', 'example-session');
      if ('sse' in body && body.sse) {
        headers.set('content-type', 'text/event-stream');
        return new Response(`event: message\ndata: ${res}\n\n`, { headers });
      }
      return new Response(res, { headers });
    };
    if (request.method === 'initialize') {
      return send({ result: { protocolVersion: '2025-06-18', serverInfo: { name: 'example', version: '1' },
        capabilities: { tools: {} } } }, { session: true });
    }
    assert.equal(headers.get('mcp-session-id'), 'example-session');
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (request.method === 'tools/list') {
      return send({ result: { tools: advertised.map(name => ({ name, inputSchema: { type: 'object' },
        outputSchema: { type: 'object' } })) } });
    }
    assert.equal(request.method, 'tools/call');
    calls.push(request.params);
    const response = await reply(request.params, init?.signal);
    return response instanceof Response ? response : send(response);
  };
  return { fetch, calls, methods, streamStarted: stream.promise };
}

function structured(payload: Record<string, unknown>, isError = false): ToolResponse {
  return { result: { structuredContent: payload, content: [], isError } };
}

function failure(status: number, code: DealsError['code'], retryAfterSeconds?: number) {
  return (error: unknown) => error instanceof DealsError && error.status === status && error.code === code
    && error.retryAfterSeconds === retryAfterSeconds && error.message === code;
}

test('queries the discovered checkout tool once, retaining the full URL, order and per-row evidence', async () => {
  const stub = transportStub(() => structured(checkout()));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch });
  assert.deepEqual(stub.methods, []);
  assert.deepEqual(await deals.lookup(card), expectedCheckout);
  assert.deepEqual(stub.calls, [{ name: lookupTool, arguments: { merchant: 'example.com', limit: 3 } }]);
  assert.deepEqual(stub.methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  await deals.close?.();
  assert.equal(stub.methods.at(-1), 'DELETE');
});

test('uses the earlier of the provider generation-based deadline and the local reuse cap', async t => {
  const start = Date.parse('2026-12-05T10:00:00Z');
  const cases = [
    { name: 'remaining measured TTL', generatedAt: start - 105_000, ttl: 120, lifetime: 15_000 },
    { name: 'local cap', generatedAt: start - 10_000, ttl: 120, lifetime: 60_000 },
    { name: 'future generation cannot increase the cap', generatedAt: start + 90_000, ttl: 120, lifetime: 60_000 },
    { name: 'unmeasured configured fallback', generatedAt: start - 120_000, ttl: 'unmeasured', lifetime: 60_000 },
    { name: 'expired before receipt', generatedAt: start - 121_000, ttl: 120, lifetime: 0 },
  ];
  for (const { name, generatedAt, ttl, lifetime } of cases) {
    await t.test(name, async t => {
      let now = start;
      const body = checkout();
      Object.assign(body.simplycodes.meta, { generated_at: new Date(generatedAt).toISOString(), ttl_seconds: ttl });
      const stub = transportStub(() => structured(body));
      const deals = cachedDeals(createLiveDeals('example-only', { fetch: stub.fetch }), {
        seconds: 60, now: () => now,
      });
      t.after(() => deals.close?.());

      const first = await deals.lookup(card);
      assert.deepEqual(first, { ...expectedCheckout, checkedAt: new Date(start).toISOString() });
      if (lifetime > 0) {
        now += lifetime - 1;
        assert.deepEqual(await deals.lookup(card), { ...first, reused: true });
        assert.equal(stub.calls.length, 1);
        now++;
      }
      const fresh = await deals.lookup(card);
      assert.equal(stub.calls.length, 2);
      assert.equal(fresh.checkedAt, new Date(now).toISOString());
    });
  }
});

test('shares one merchant read and projects checkout, offer and deal links separately for each card', async t => {
  const first = { ...card, retailerUrl: 'https://shop.example.com/product' };
  const second = { ...card, id: 'another', retailerUrl: 'https://outlet.example.com/product' };
  const shop = 'https://shop.example.com/promo?b=2&a=%2F';
  const outlet = 'https://outlet.example.com/promo?code=example%2Bvalue';
  const body = withDeals([
    { title: 'Shop sale', deal_url: shop },
    { title: null, deal_url: outlet },
    { title: 'Unsafe sale link', deal_url: 'https://username@outlet.example.com/sale' },
  ]);
  body.checkout_link = outlet;
  body.simplycodes.offers[0].reveal_url = shop;
  body.simplycodes.offers[1].reveal_url = outlet;
  const stub = transportStub(() => structured(body));
  const deals = cachedDeals(createLiveDeals('example-only', { fetch: stub.fetch }), {
    seconds: 60, now: () => Date.parse('2026-11-30T18:16:00Z'),
  });
  t.after(() => deals.close?.());

  const [a, b] = await Promise.all([deals.lookup(first), deals.lookup(second)]);
  assert.equal(stub.calls.length, 1);
  assert.equal(a.reused, undefined);
  assert.equal(b.reused, undefined);
  assert.equal(a.checkoutLink, null);
  assert.equal(b.checkoutLink, outlet);
  assert.deepEqual(a.offers.map(offer => [offer.destination, offer.linkKind, offer.codeRef]), [
    [shop, 'reveal_code', offerRef], [null, null, null],
  ]);
  assert.deepEqual(b.offers.map(offer => [offer.destination, offer.linkKind, offer.codeRef]), [
    [null, null, offerRef], [outlet, 'reveal_code', null],
  ]);
  assert.deepEqual(a.deals.map(deal => [deal.title, deal.destination]), [['Shop sale', shop], ['Unsafe sale link', null]]);
  assert.deepEqual(b.deals.map(deal => [deal.title, deal.destination]), [
    ['Shop sale', null], ['Store deal', outlet], ['Unsafe sale link', null],
  ]);
  assert.deepEqual(await deals.lookup(second), { ...b, reused: true });
  assert.equal(stub.calls.length, 1);
});

test('decodes one JSON text result received over SSE and omits disallowed actions', async () => {
  const body = checkout();
  body.checkout_link = 'https:///example-user@example.com/checkout';
  body.simplycodes.offers[0].reveal_url = 'https://example.com.other.example/checkout';
  Object.assign(body.simplycodes.offers[1], { title: null, last_verified_at: undefined, reveal_url: undefined });
  body.simplycodes.capsule = '<em>Example store-level evidence.</em>';
  body.simplycodes.meta.freshness = 'stale';
  Object.assign(body.simplycodes.meta, { verified_at: undefined });
  const stub = transportStub(() => ({ result: { content: [{ type: 'text', text: JSON.stringify(body) }] }, sse: true }));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch });
  const result = await deals.lookup(card);
  assert.equal(result.checkoutLink, null);
  assert.deepEqual(result.offers, [
    { ...expectedCheckout.offers[0], destination: null, linkKind: null },
    { title: 'Store offer', testStatus: 'yellow', testedAt: null, destination: storeUrl, linkKind: 'store_page', codeRef: null, percentOff: null, minimumSpendCents: null, endsOn: null },
  ]);
  assert.equal(result.capsule, '<em>Example store-level evidence.</em>');
  assert.equal(result.freshness, 'stale');
  assert.equal(result.evidenceAt, null);
  await deals.close?.();
});

test('requires access and both discovered tools before attempting checkout', async () => {
  const stub = transportStub(() => structured(checkout()), [lookupTool]);
  await assert.rejects(createLiveDeals(undefined, { fetch: stub.fetch }).lookup(card), failure(403, 'access'));
  assert.deepEqual(stub.methods, []);
  await assert.rejects(createLiveDeals('example-only', { fetch: stub.fetch }).lookup(card), failure(403, 'access'));
  assert.deepEqual(stub.calls, []);
});

test('recognizes distinct evidence verdicts and rejects an unscoped or contradictory negative', async () => {
  const cases: [string, string[], boolean, string][] = [
    ['VERIFIED_OK', [], false, 'empty'], ['CONFIDENT_NO', ['web'], false, 'scoped_negative'],
    ['UNTESTED', [], false, 'untested'], ['WITHHELD', [], false, 'withheld'],
    ['CONFIDENT_NO', [], false, 'unavailable'], ['CONFIDENT_NO', ['web'], true, 'unavailable'],
    ['FUTURE_VERDICT', ['web'], false, 'unavailable'],
  ];
  for (const [verdict, channels, hasOffers, expected] of cases) {
    const body = checkout();
    Object.assign(body.simplycodes, { verdict, channels_observed: channels, offers: hasOffers ? body.simplycodes.offers : [] });
    const stub = transportStub(() => structured(body));
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    if (expected === 'unavailable') {
      await assert.rejects(deals.lookup(card), failure(502, 'unavailable'), verdict);
    } else {
      const result = await deals.lookup(card);
      assert.equal(result.state, expected, verdict);
      assert.equal(result.checkoutLink, null, verdict);
      assert.deepEqual(result.offers, [], verdict);
      assert.deepEqual(result.channels, channels, verdict);
    }
    await deals.close?.();
  }
});

test('exposes only sanitized access and rate-limit errors with no automatic tool retries', async () => {
  const cases: [ToolResponse | Response, number, DealsError['code'], number?][] = [
    [new Response(null, { status: 401 }), 403, 'access'],
    [structured({ reason: 'access_pending', apply_url: 'https://example.com/unused' }, true), 403, 'access'],
    [structured({ contract: 'axioms/1', status: 'refused', simplycodes: { reason: 'access_pending' } }, true), 403, 'access'],
    [structured({ ...checkout(), status: 'refused', simplycodes: null, reason: 'access_pending' }), 403, 'access'],
    [structured({ error: 'rate_limited', retry_after_seconds: 13 }, true), 429, 'rate_limited', 13],
    [new Response('sensitive context', { status: 429, headers: { 'Retry-After': '41' } }), 429, 'rate_limited', 41],
    [{ error: { code: -32001, message: 'developer_access_required' } }, 403, 'access'],
    [{ error: { code: -32603, message: 'sensitive context' } }, 502, 'unavailable'],
    [structured(checkout(), true), 502, 'unavailable'],
  ];
  for (const [response, status, code, delay] of cases) {
    const stub = transportStub(() => response);
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    await assert.rejects(deals.lookup(card), failure(status, code, delay));
    assert.equal(stub.calls.length, 1);
    await deals.close?.();
  }
});

test('resolves a merchant miss without actions and fails closed for unknown or malformed results', async () => {
  const unresolved = [
    structured({ ...checkout(), status: 'unresolved', simplycodes: null, checkout_link: null }),
    structured({ ...checkout(), status: 'refused', simplycodes: { reason: 'merchant_not_found' }, checkout_link: null }),
    structured({ reason: 'merchant_not_found' }, true),
    { error: { code: -32603, message: 'merchant_not_found' } },
  ];
  const invalid = [
    structured({ ...checkout(), contract: 'axioms/2' }),
    structured({ contract: 'axioms/1', status: 'unresolved', simplycodes: null, checkout_link: null }),
    structured({ ...checkout(), status: 'unresolved', simplycodes: null, reason: 'retrieval_failure' }),
    structured({ ...checkout(), status: 'unresolved', simplycodes: null, reason: 'future_refusal' }),
    structured({ ...checkout(), status: 'unresolved', simplycodes: { reason: 'future_refusal' } }),
    structured({ ...checkout(), status: 'unresolved', simplycodes: { error: { code: 'future_refusal' } } }),
    structured({ ...checkout(), status: 'unresolved', simplycodes: { status: 'refused' } }),
    structured({ ...checkout(), simplycodes: { ...checkout().simplycodes, merchant: { domain: 'other.example' } } }),
    structured({ ...checkout(), simplycodes: { ...checkout().simplycodes, offers: [{}] } }),
    { result: { content: [{ type: 'text', text: 'not JSON' }] } },
    { result: { content: [{ type: 'text', text: JSON.stringify(checkout()) }, { type: 'text', text: 'extra' }] } },
  ];
  for (const reply of [...unresolved, ...invalid]) {
    const stub = transportStub(() => reply);
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    if (unresolved.includes(reply)) {
      assert.deepEqual(await deals.lookup(card), {
        mode: 'live', merchant: 'example.com', state: 'unresolved', capsule: null, channels: [], caveats: [],
        evidenceAt: null, freshness: 'unmeasured', checkoutLink: null, offers: [], deals: [], store: null,
      });
    } else {
      await assert.rejects(deals.lookup(card), failure(502, 'unavailable'));
    }
    await deals.close?.();
  }
});

test('accepts the merchant domain the live provider writes as a URL, and still rejects other hosts', async () => {
  const withDomain = (domain: string) => {
    const reply = checkout();
    reply.simplycodes.merchant.domain = domain;
    return structured(reply);
  };
  // Shape observed from the live deals endpoint on December 4, 2026.
  for (const domain of ['http://www.example.com', 'https://example.com/', 'EXAMPLE.com', 'www.example.com']) {
    const stub = transportStub(() => withDomain(domain));
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    assert.equal((await deals.lookup(card)).state, 'offers', domain);
    await deals.close?.();
  }
  for (const domain of ['http://www.other.example', 'https://shop.example.com', 'http://example.com.evil.example', '', 'http://']) {
    const stub = transportStub(() => withDomain(domain));
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    await assert.rejects(deals.lookup(card), failure(502, 'unavailable'), domain);
    await deals.close?.();
  }
});

test('accepts only the reviewed spellings of the merchant domain', async () => {
  const lookupWith = async (domain: string) => {
    const stub = transportStub(() => {
      const reply = checkout();
      reply.simplycodes.merchant.domain = domain;
      return structured(reply);
    });
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    try {
      return (await deals.lookup(card)).state;
    } catch (error) {
      return error instanceof DealsError ? `${error.status} ${error.code}` : String(error);
    } finally {
      await deals.close?.();
    }
  };
  for (const domain of [' https://www.example.com/ ', 'HTTP://WWW.EXAMPLE.COM', 'Www.Example.Com/']) {
    assert.equal(await lookupWith(domain), 'offers', domain);
  }
  const lookalikes = [
    'example.com:8443', 'https://example.com:8443/', 'example.com/any/path?x=1', 'https://example.com/#top',
    'user:pass@example.com', 'http://evil@example.com', 'javascript://example.com', 'ftp://www.example.com',
    'example.com.', 'www.www.example.com', 'example.com//', 'example.com\\evil.example',
    '\uFF45xample.com', 'example\u3002com', 'exam\u00ADple.com', 'ex%61mple.com',
  ];
  const accepted = [];
  for (const domain of lookalikes) {
    if (await lookupWith(domain) !== '502 unavailable') accepted.push(domain);
  }
  assert.deepEqual(accepted, []);
});

test('rejects incomplete checkout envelopes and malformed required evidence', async () => {
  const { simplycodes } = checkout();
  const variants = [
    { ...checkout(), checkout_link: undefined },
    { ...checkout(), checkout_link: false },
    { ...checkout(), price: undefined },
    { ...checkout(), price: 25 },
    { ...checkout(), price_status: 'estimated' },
    { ...checkout(), status: 'unknown' },
    { ...checkout(), simplycodes: { ...simplycodes, capsule: null } },
    { ...checkout(), simplycodes: { ...simplycodes, tier: undefined } },
    { ...checkout(), simplycodes: { ...simplycodes, serving_mode: 'unknown' } },
    { ...checkout(), simplycodes: { ...simplycodes, merchant: { ...simplycodes.merchant, name: undefined } } },
    { ...checkout(), simplycodes: { ...simplycodes, meta: { ...simplycodes.meta, generated_at: undefined } } },
  ];
  for (const [index, body] of variants.entries()) {
    const stub = transportStub(() => structured(body));
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    await assert.rejects(deals.lookup(card), failure(502, 'unavailable'), `malformed response ${index}`);
    await deals.close?.();
  }
});

const recorded = {
  recorded: true, merchant: 'example.com', code_ref: offerRef, outcome: 'worked', issue: null,
  received_at: '2026-12-01T01:00:00Z', standing_note: 'Example receipt.',
};

test('binds feedback to the supplied merchant and reference and verifies the outcome acknowledgment', async () => {
  const stub = transportStub(({ name, arguments: args }) => name === lookupTool
    ? structured(checkout()) : structured({ ...recorded, merchant: args.merchant, code_ref: args.code_ref }));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch });
  const [offer] = (await deals.lookup(card)).offers;
  const { codeRef } = offer;
  assert.ok(codeRef);
  await deals.report(card.merchant, codeRef, 'worked');
  await assert.rejects(deals.report(card.merchant, codeRef, 'failed'), failure(502, 'unavailable'));
  assert.deepEqual(stub.calls.slice(1), [
    { name: reportTool, arguments: { merchant: 'example.com', code_ref: offerRef, outcome: 'worked' } },
    { name: reportTool, arguments: { merchant: 'example.com', code_ref: offerRef, outcome: 'failed' } },
  ]);
  assert.equal(stub.methods.filter(method => method === 'tools/list').length, 1);
  await deals.close?.();
});

test('rejects incomplete or mismatched report acknowledgments', async () => {
  const variants = [
    { ...recorded, recorded: false },
    { ...recorded, merchant: undefined },
    { ...recorded, merchant: 'other.example' },
    { ...recorded, code_ref: 'another-example-reference' },
    { ...recorded, issue: undefined },
    { ...recorded, received_at: 'recently' },
    { ...recorded, standing_note: undefined },
  ];
  for (const [index, receipt] of variants.entries()) {
    const stub = transportStub(() => structured(receipt));
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    await assert.rejects(deals.report(card.merchant, offerRef, 'worked'), failure(502, 'unavailable'),
      `malformed acknowledgment ${index}`);
    await deals.close?.();
  }
});

test('times out an operation with a single deadline and aborts its HTTP request', async () => {
  let providerAborted = false;
  const stub = transportStub((_, signal) => new Promise<Response>((_, reject) => {
    signal?.addEventListener('abort', () => {
      providerAborted = true;
      reject(signal.reason);
    }, { once: true });
  }));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 100 });
  await assert.rejects(deals.lookup(card), failure(504, 'unavailable'));
  assert.equal(providerAborted, true);
  assert.equal(stub.calls.length, 1);
  await deals.close?.();
});

test('a timed-out tool call with spare allowance sends no cancellation and spends nothing further', async t => {
  const operations = [
    { name: 'lookup', run: (deals: ReturnType<typeof createLiveDeals>) => deals.lookup(card), feedbackDispatched: 0 },
    { name: 'outcome report', run: (deals: ReturnType<typeof createLiveDeals>) => deals.report(card.merchant, offerRef, 'worked'),
      feedbackDispatched: 1 },
  ];
  for (const { name, run, feedbackDispatched } of operations) {
    await t.test(name, async () => {
      const stub = transportStub((_, signal) => new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      const outbound: string[] = [];
      const fetch: typeof globalThis.fetch = (url, init) => {
        outbound.push(init?.method === 'POST' ? JSON.parse(String(init.body)).method : String(init?.method));
        return stub.fetch(url, init);
      };
      const budget = new PilotBudget(20, 2);
      const deals = createLiveDeals('example-only', { fetch, budget, timeoutMs: 100 });
      await assert.rejects(run(deals), failure(504, 'unavailable'));
      await stub.streamStarted;
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.deepEqual(outbound, ['initialize', 'notifications/initialized', 'GET', 'tools/list', 'tools/call']);
      assert.deepEqual(budget.snapshot(), { limit: 20, dispatched: 5, remaining: 15, feedbackLimit: 2, feedbackDispatched });
      await deals.close?.();
      assert.deepEqual(outbound.slice(5), ['DELETE']);
      assert.equal(budget.snapshot().dispatched, 6);
    });
  }
});

test('a zero pilot request allowance prevents even initialization', async () => {
  const stub = transportStub(() => structured(checkout()));
  const budget = new PilotBudget(0, 0);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget });
  await assert.rejects(deals.lookup(card), failure(429, 'pilot_budget_exhausted'));
  await deals.close?.();
  assert.deepEqual(stub.methods, []);
  assert.deepEqual(budget.snapshot(), { limit: 0, dispatched: 0, remaining: 0, feedbackLimit: 0, feedbackDispatched: 0 });
});

test('a pilot charges for setup, discovery, lookup, standing GET, and DELETE', async () => {
  const stub = transportStub(() => structured(checkout()));
  const budget = new PilotBudget(6, 2);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget });
  await deals.lookup(card);
  await stub.streamStarted;
  assert.deepEqual(stub.methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  assert.deepEqual(budget.snapshot(), { limit: 6, dispatched: 5, remaining: 1, feedbackLimit: 2, feedbackDispatched: 0 });
  await deals.close?.();
  assert.equal(stub.methods.at(-1), 'DELETE');
  assert.equal(budget.snapshot().dispatched, 6);
});

test('concurrent lookups cannot overspend the last slot and a cached answer still works', async t => {
  const stub = transportStub(() => structured(checkout()));
  const budget = new PilotBudget(6, 1);
  const live = createLiveDeals('example-only', { fetch: stub.fetch, budget });
  const now = Date.parse('2026-11-30T18:16:00Z');
  const deals = cachedDeals(live, { seconds: 60, now: () => now });
  t.after(() => deals.close?.());
  const fresh = await deals.lookup(card);
  await stub.streamStarted;

  const results = await Promise.allSettled([live.lookup(card), live.lookup(card)]);
  const [success] = results.filter(result => result.status === 'fulfilled');
  const [denial] = results.filter(result => result.status === 'rejected');
  assert.equal(success?.value.state, 'offers');
  assert.ok(failure(429, 'pilot_budget_exhausted')(denial?.reason));
  assert.equal(stub.calls.length, 2);
  assert.deepEqual(await deals.lookup(card), { ...fresh, reused: true });
  await deals.close?.();
  assert.equal(stub.methods.includes('DELETE'), false);
  assert.equal(budget.snapshot().dispatched, 6);
});

test('provider throttling still returns its own retry delay and spends the attempt', async () => {
  const stub = transportStub(() => new Response(null, { status: 429, headers: { 'Retry-After': '41' } }));
  const budget = new PilotBudget(5, 1);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget });
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 41));
  await stub.streamStarted;
  await deals.close?.();
  assert.equal(stub.calls.length, 1);
  assert.equal(budget.snapshot().dispatched, 5);
});

test('after a provider rate limit, lookups inside its delay are answered locally and reports are unaffected', async () => {
  let throttle = true;
  const stub = transportStub(({ name, arguments: args }) => name === reportTool
    ? structured({ ...recorded, merchant: args.merchant, code_ref: args.code_ref })
    : throttle ? new Response(null, { status: 429, headers: { 'Retry-After': '41' } }) : structured(checkout()));
  let now = Date.parse('2026-12-07T12:00:00Z');
  const budget = new PilotBudget(20, 2);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget, now: () => now });
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 41));
  await stub.streamStarted;
  const methods = [...stub.methods];
  const dispatched = budget.snapshot().dispatched;

  throttle = false;
  now += 10_500;
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 31));
  assert.deepEqual(stub.methods, methods);
  assert.equal(budget.snapshot().dispatched, dispatched);

  // A shopper's stated outcome is not a retry of the lookup, so it is still sent.
  await deals.report(card.merchant, offerRef, 'worked');
  assert.equal(budget.snapshot().feedbackDispatched, 1);
  assert.equal(budget.snapshot().dispatched, dispatched + 1);
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 31));

  now += 30_500;
  assert.deepEqual(await deals.lookup(card), expectedCheckout);
  assert.equal(stub.calls.filter(call => call.name === lookupTool).length, 2);
  await deals.close?.();
});

test('a provider rate limit without a delay holds lookups for a fixed 30 seconds', async () => {
  let throttle = true;
  const stub = transportStub(() => throttle ? new Response(null, { status: 429 }) : structured(checkout()));
  let now = Date.parse('2026-12-07T12:00:00Z');
  const budget = new PilotBudget(20, 2);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget, now: () => now });
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited'));
  await stub.streamStarted;
  const dispatched = budget.snapshot().dispatched;

  throttle = false;
  now += 29_001;
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 1));
  assert.equal(budget.snapshot().dispatched, dispatched);
  assert.equal(stub.calls.length, 1);
  now += 999;
  assert.deepEqual(await deals.lookup(card), expectedCheckout);
  assert.equal(stub.calls.length, 2);
  await deals.close?.();
});

// Two checkouts for different stores can be in flight together. Whatever order their answers
// arrive in, the longest delay the provider asked for must keep holding lookups.
for (const [retryAfter, remaining, title] of [
  [null, 48, 'a later success from a lookup already in flight does not end a rate-limit hold'],
  [2, 48, 'a later, shorter rate limit does not shorten a rate-limit hold'],
  [55, 53, 'a later rate limit extends a hold when its absolute expiry is later'],
] as const) {
  test(title, async () => {
    const limited = (seconds: number) => new Response(null, { status: 429, headers: { 'Retry-After': String(seconds) } });
    const replies = new Map([['first.example', Promise.withResolvers<ToolResponse | Response>()],
      [card.merchant, Promise.withResolvers<ToolResponse | Response>()]]);
    const bothDispatched = Promise.withResolvers<void>();
    const stub = transportStub(({ arguments: args }) => {
      if (stub.calls.length === 2) bothDispatched.resolve();
      return replies.get(String(args.merchant))!.promise;
    });
    let now = Date.parse('2026-12-07T12:00:00Z');
    const budget = new PilotBudget(20, 2);
    const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget, now: () => now });
    const first = deals.lookupMerchant('first.example');
    const second = deals.lookupMerchant(card.merchant);
    first.catch(() => {});
    second.catch(() => {});
    await bothDispatched.promise;

    replies.get('first.example')!.resolve(limited(60));
    await assert.rejects(first, failure(429, 'rate_limited', 60));
    now += 10_000;
    if (retryAfter === null) {
      replies.get(card.merchant)!.resolve(structured(checkout()));
      assert.equal((await second).state, expectedCheckout.state);
    } else {
      replies.get(card.merchant)!.resolve(limited(retryAfter));
      await assert.rejects(second, failure(429, 'rate_limited', retryAfter));
    }
    const dispatched = budget.snapshot().dispatched;

    now += 2_500;
    await assert.rejects(deals.lookupMerchant(card.merchant), failure(429, 'rate_limited', remaining));
    assert.equal(stub.calls.length, 2);
    assert.equal(budget.snapshot().dispatched, dispatched);

    // The hold ends by time alone.
    now += remaining * 1000 - 500;
    const fresh = Promise.withResolvers<ToolResponse | Response>();
    fresh.resolve(structured(checkout()));
    replies.set(card.merchant, fresh);
    assert.equal((await deals.lookupMerchant(card.merchant)).state, expectedCheckout.state);
    assert.equal(stub.calls.length, 3);
    await deals.close?.();
  });
}

test('a zero feedback ceiling rejects before opening a provider session', async () => {
  const stub = transportStub(() => structured(recorded));
  const budget = new PilotBudget(7, 0);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget });
  await assert.rejects(deals.report(card.merchant, offerRef, 'worked'), failure(429, 'pilot_budget_exhausted'));
  assert.deepEqual(stub.methods, []);
  assert.equal(budget.snapshot().dispatched, 0);
});

test('feedback receipts stay not_sent when setup or the outcome request hits the request limit', async t => {
  for (const [limit, discoverySent] of [[2, false], [4, true]] as const) {
    await t.test(`allowance ${limit}`, async () => {
      const stub = transportStub(() => structured(recorded));
      const budget = new PilotBudget(limit, 1);
      const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget });
      const feedback = new Feedback(Date.now);
      const token = feedback.issue('reader', card.id, card.merchant, offerRef);
      const notSent = { status: 'not_sent', recordedFor: null };
      assert.deepEqual(await feedback.submit('reader', token, 'worked', deals), notSent);
      assert.deepEqual(await feedback.submit('reader', token, 'worked', deals), notSent);
      assert.deepEqual(await feedback.submit('reader', token, 'failed', deals), { status: 'conflict', recordedFor: null });
      await deals.close?.();
      assert.equal(stub.methods.includes('tools/list'), discoverySent);
      assert.deepEqual(stub.calls, []);
      assert.deepEqual(budget.snapshot(), { limit, dispatched: limit, remaining: 0, feedbackLimit: 1, feedbackDispatched: 0 });
    });
  }
});

test('concurrent feedback reserves the last feedback slot and a lost acknowledgment stays unknown', async () => {
  const entered = Promise.withResolvers<void>();
  const stub = transportStub((_, signal) => new Promise<Response>((_, reject) => {
    entered.resolve();
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const budget = new PilotBudget(5, 1);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget, timeoutMs: 100 });
  const feedback = new Feedback(Date.now);
  const firstToken = feedback.issue('reader', card.id, card.merchant, offerRef);
  const secondToken = feedback.issue('reader', card.id, card.merchant, offerRef);
  const first = feedback.submit('reader', firstToken, 'worked', deals);
  const second = feedback.submit('reader', secondToken, 'worked', deals);
  await entered.promise;
  await stub.streamStarted;
  assert.deepEqual(await second, { status: 'not_sent', recordedFor: null });
  assert.deepEqual(await first, { status: 'unknown', recordedFor: null });
  assert.deepEqual(await feedback.submit('reader', firstToken, 'worked', deals), { status: 'unknown', recordedFor: null });
  await deals.close?.();
  assert.equal(stub.calls.length, 1);
  assert.deepEqual(budget.snapshot(), { limit: 5, dispatched: 5, remaining: 0, feedbackLimit: 1, feedbackDispatched: 1 });
});

test('an initialization timeout releases the feedback reservation for a different report', async () => {
  const stub = transportStub(() => structured(recorded));
  let stalled = false;
  const fetch: typeof globalThis.fetch = (url, init) => {
    if (!stalled) {
      assert.equal(JSON.parse(String(init?.body)).method, 'initialize');
      stalled = true;
      const signal = init?.signal;
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return stub.fetch(url, init);
  };
  const budget = new PilotBudget(7, 1);
  const deals = createLiveDeals('example-only', { fetch, budget, timeoutMs: 100 });
  const feedback = new Feedback(Date.now);
  const first = feedback.issue('reader', card.id, card.merchant, offerRef);
  const second = feedback.issue('reader', card.id, card.merchant, offerRef);
  assert.deepEqual(await feedback.submit('reader', first, 'worked', deals), { status: 'unknown', recordedFor: null });
  assert.equal(budget.snapshot().dispatched, 1);
  assert.equal(budget.snapshot().feedbackDispatched, 0);
  assert.deepEqual(await feedback.submit('reader', first, 'worked', deals), { status: 'unknown', recordedFor: null });
  assert.deepEqual(await feedback.submit('reader', second, 'worked', deals), { status: 'recorded', recordedFor: card.id });
  await stub.streamStarted;
  await deals.close?.();
  assert.equal(stub.calls.length, 1);
  assert.equal(budget.snapshot().dispatched, 7);
  assert.equal(budget.snapshot().feedbackDispatched, 1);
});

test('a report that finds the last feedback place held by an unsent report waits for it and is sent once it is released', async () => {
  const stub = transportStub(() => structured(recorded));
  let stalled = false;
  const fetch: typeof globalThis.fetch = (url, init) => {
    if (!stalled) {
      stalled = true;
      const signal = init?.signal;
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return stub.fetch(url, init);
  };
  const budget = new PilotBudget(20, 1);
  const deals = createLiveDeals('example-only', { fetch, budget, timeoutMs: 300 });
  const feedback = new Feedback(Date.now);
  const first = feedback.submit('reader', feedback.issue('reader', card.id, card.merchant, offerRef), 'worked', deals);
  await new Promise(resolve => setTimeout(resolve, 150));
  const second = feedback.submit('reader', feedback.issue('reader', card.id, card.merchant, offerRef), 'worked', deals);
  assert.deepEqual(await first, { status: 'unknown', recordedFor: null });
  assert.deepEqual(await second, { status: 'recorded', recordedFor: card.id });
  await stub.streamStarted;
  await deals.close?.();
  assert.equal(stub.calls.length, 1);
  assert.equal(budget.snapshot().feedbackDispatched, 1);
});

test('a report waiting for a held feedback place ends as a pre-dispatch timeout when its deadline passes', async () => {
  const budget = new PilotBudget(5, 1);
  const held = Promise.withResolvers<void>();
  const holder = budget.withFeedback(() => held.promise);
  let waiterRan = false;
  await assert.rejects(budget.withFeedback(async () => { waiterRan = true; }, AbortSignal.timeout(50)),
    failure(504, 'unavailable'));
  assert.equal(waiterRan, false);
  held.resolve();
  await holder;
  assert.equal(await budget.withFeedback(async () => 'sent', AbortSignal.timeout(1000)), 'sent');
  assert.deepEqual(budget.snapshot(), { limit: 5, dispatched: 0, remaining: 5, feedbackLimit: 1, feedbackDispatched: 0 });
});

test('a provider session lost after an outcome dispatch opens afresh only for the next report', async () => {
  let outcomeAttempts = 0;
  const stub = transportStub(() => ++outcomeAttempts === 1 ? new Response(null, { status: 404 }) : structured(recorded));
  const secondStream = Promise.withResolvers<void>();
  let streams = 0;
  const fetch: typeof globalThis.fetch = (url, init) => {
    if (init?.method === 'GET' && ++streams === 2) secondStream.resolve();
    return stub.fetch(url, init);
  };
  const budget = new PilotBudget(10, 2);
  const deals = createLiveDeals('example-only', { fetch, budget });
  const feedback = new Feedback(Date.now);
  const first = feedback.issue('reader', card.id, card.merchant, offerRef);
  const second = feedback.issue('reader', card.id, card.merchant, offerRef);
  const unknown = { status: 'unknown', recordedFor: null };
  assert.deepEqual(await feedback.submit('reader', first, 'worked', deals), unknown);
  await stub.streamStarted;
  assert.deepEqual(await feedback.submit('reader', first, 'worked', deals), unknown);
  assert.deepEqual(budget.snapshot(), { limit: 10, dispatched: 5, remaining: 5, feedbackLimit: 2, feedbackDispatched: 1 });
  assert.deepEqual(await feedback.submit('reader', second, 'worked', deals), { status: 'recorded', recordedFor: card.id });
  await secondStream.promise;
  await deals.close?.();
  assert.equal(stub.methods.filter(method => method === 'initialize').length, 2);
  assert.equal(stub.calls.length, 2);
  assert.deepEqual(budget.snapshot(), { limit: 10, dispatched: 10, remaining: 0, feedbackLimit: 2, feedbackDispatched: 2 });
});

async function lookupOf(body: Record<string, unknown>) {
  const stub = transportStub(() => structured(body));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch });
  try {
    return await deals.lookup(card);
  } finally {
    await deals.close?.();
  }
}

function withOfferTerms(...terms: Record<string, unknown>[]) {
  const body = checkout();
  terms.forEach((term, index) => Object.assign(body.simplycodes.offers[index], term));
  return body;
}

test('identifies reveal and store actions while preserving the original permitted destination', async () => {
  const revealUrl = 'https://simplycodes.com/action?b=2&a=%2F';
  const terms = [
    ['reveal_code', revealUrl, 'reveal_code', revealUrl],
    ['reveal', revealUrl, 'reveal_code', revealUrl],
    ['store_page', revealUrl, 'store_page', revealUrl],
    ['visit', null, 'store_page', storeUrl],
    ['reveal_code', null, 'store_page', storeUrl],
    ['reveal', null, 'store_page', storeUrl],
    [undefined, null, 'store_page', storeUrl],
    ['future_action', revealUrl, null, revealUrl],
  ];
  for (const [action_kind, reveal_url, linkKind, destination] of terms) {
    const { offers: [offer] } = await lookupOf(withOfferTerms({ action_kind, reveal_url }));
    assert.deepEqual([offer.linkKind, offer.destination], [linkKind, destination], String(action_kind));
  }
});

function withDeals(deals: unknown, change: Record<string, unknown> = {}) {
  const body = checkout();
  Object.assign(body.simplycodes, { deals }, change);
  return body;
}

const dealRow = {
  action_kind: 'visit', deal_ref: null, title: 'Clearance page', offer_type: 'sale', percent_off: null,
  amount_off_cents: null, storewide: null, minimum_spend_cents: null, starts_on: null, ends_on: null,
  validity: 'unmeasured', verified: false, store_url: storeUrl, deal_url: 'https://example.com/clearance?ref=example',
};
const plainDeal = {
  title: 'Clearance page', percentOff: null, amountOffCents: null, minimumSpendCents: null, startsOn: null, endsOn: null,
  destination: 'https://example.com/clearance?ref=example',
};

test('B2 maps the percent, minimum spend and end date the provider states on an offer', async () => {
  const result = await lookupOf(withOfferTerms(
    { percent_off: 15, minimum_spend_cents: 19900 },
    { percent_off: 12.5, ends_on: '2026-12-31T23:59:59Z' },
  ));
  assert.deepEqual(result.offers, [
    { ...expectedCheckout.offers[0], percentOff: 15, minimumSpendCents: 19900, endsOn: null },
    { ...expectedCheckout.offers[1], percentOff: 12.5, minimumSpendCents: null, endsOn: '2026-12-31T23:59:59Z' },
  ]);
  const dated = await lookupOf(withOfferTerms({ percent_off: 100, ends_on: '2026-12-31' }));
  assert.deepEqual(dated.offers[0], { ...expectedCheckout.offers[0], percentOff: 100, endsOn: '2026-12-31' });
});

test('B2 drops a malformed optional offer term and keeps the offer and the lookup', async () => {
  const malformed: [string, unknown[]][] = [
    ['percent_off', [0, -5, 100.5, '15', Number.NaN, true, {}, null]],
    ['minimum_spend_cents', [0, -1, 199.5, '19900', 2 ** 53, [], null]],
    ['ends_on', ['soon', '2026-02-30', '2026-12-31T10:00:00', 20261231, '', {}, null]],
  ];
  for (const [field, values] of malformed) {
    for (const value of values) {
      const result = await lookupOf(withOfferTerms({ percent_off: 15, minimum_spend_cents: 19900, ends_on: '2026-12-31', [field]: value }));
      const expected = { ...expectedCheckout.offers[0], percentOff: 15, minimumSpendCents: 19900, endsOn: '2026-12-31' };
      const key = { percent_off: 'percentOff', minimum_spend_cents: 'minimumSpendCents', ends_on: 'endsOn' }[field];
      assert.deepEqual(result.offers, [{ ...expected, [key!]: null }, expectedCheckout.offers[1]], `${field} ${String(value)}`);
      assert.equal(result.state, 'offers');
    }
  }
});

test('B2 keeps failing closed for malformed required offer evidence beside valid terms', async () => {
  for (const broken of [{ status: 'blue' }, { last_verified_at: 'recently' }, { store_url: null }, { code_ref: '' }]) {
    await assert.rejects(lookupOf(withOfferTerms({ percent_off: 15, minimum_spend_cents: 19900, ...broken })),
      failure(502, 'unavailable'), JSON.stringify(broken));
  }
});

test('B3 maps code-free deals in provider order, capped at five, without any code reference', async () => {
  const rows = [
    dealRow,
    { ...dealRow, title: 'Example sale', percent_off: 25, amount_off_cents: 2000, minimum_spend_cents: 10000,
      ends_on: '2026-12-24', deal_url: null, deal_ref: 'synthetic-deal-ref', code_ref: 'synthetic-deal-code' },
    ...[3, 4, 5, 6, 7].map(n => ({ ...dealRow, title: `Example deal ${n}` })),
  ];
  const result = await lookupOf(withDeals(rows));
  assert.equal(result.state, 'offers');
  assert.deepEqual(result.offers, expectedCheckout.offers);
  assert.deepEqual(result.deals, [
    plainDeal,
    { title: 'Example sale', percentOff: 25, amountOffCents: 2000, minimumSpendCents: 10000, startsOn: null, endsOn: '2026-12-24', destination: storeUrl },
    ...[3, 4, 5].map(n => ({ ...plainDeal, title: `Example deal ${n}` })),
  ]);
  assert.doesNotMatch(JSON.stringify(result.deals), /synthetic-deal/);

  const empty = await lookupOf(withDeals([dealRow], { offers: [] }));
  assert.equal(empty.state, 'empty');
  assert.deepEqual(empty.deals, [plainDeal]);
});

test('B3 retains useful null-title deals and drops unusable or malformed deal rows', async () => {
  const offsite = { ...dealRow, title: null, deal_url: 'https://offsite.example/deal' };
  const result = await lookupOf(withDeals([
    { ...dealRow, title: null },
    { ...offsite, percent_off: 15 },
    { ...offsite, minimum_spend_cents: 2000 },
    { ...offsite, ends_on: '2026-12-31' },
    { ...offsite, amount_off_cents: 1200 },
    offsite,
    { ...dealRow, title: '   ' }, { ...dealRow, title: 7 }, null, 'Clearance page', [dealRow],
    { ...dealRow, percent_off: 150, amount_off_cents: 19.5, minimum_spend_cents: '100', ends_on: 'soon' },
    { ...dealRow, title: 'Example deal B', amount_off_cents: 0, percent_off: 30 },
  ]));
  assert.deepEqual(result.deals, [
    { ...plainDeal, title: 'Store deal' },
    { ...plainDeal, title: 'Store deal', percentOff: 15, destination: null },
    { ...plainDeal, title: 'Store deal', minimumSpendCents: 2000, destination: null },
    { ...plainDeal, title: 'Store deal', endsOn: '2026-12-31', destination: null },
    plainDeal,
  ]);
  assert.equal(result.state, 'offers');
});

test('B3 keeps an untitled deal without a permitted link when its only term is a start date', async () => {
  const offsite = { ...dealRow, title: null, deal_url: 'https://offsite.example/deal' };
  const result = await lookupOf(withDeals([
    { ...offsite, starts_on: '2027-01-01' },
    { ...offsite, starts_on: 'soon' },
    { ...offsite, amount_off_cents: 1200 },
  ]));
  assert.deepEqual(result.deals, [
    { ...plainDeal, title: 'Store deal', startsOn: '2027-01-01', destination: null },
  ]);
});

test('B3 holds deal links to the offer host rules and keeps a deal whose link is not allowed', async () => {
  const links: [unknown, unknown, string | null][] = [
    ['https://simplycodes.com/store/example.com?ref=example', storeUrl, 'https://simplycodes.com/store/example.com?ref=example'],
    [null, storeUrl, storeUrl],
    [undefined, storeUrl, storeUrl],
    ['https://example.com.other.example/clearance', storeUrl, null],
    ['http://example.com/clearance', storeUrl, null],
    ['https://example-user@example.com/clearance', storeUrl, null],
    [42, storeUrl, storeUrl],
    [null, 'https://other.example/store', null],
    [null, null, null],
  ];
  const result = await lookupOf(withDeals(links.map(([deal_url, store_url]) => ({ ...dealRow, deal_url, store_url })).slice(0, 5)));
  assert.deepEqual(result.deals, links.slice(0, 5).map(([, , destination]) => ({ ...plainDeal, destination })));
  const rest = await lookupOf(withDeals(links.map(([deal_url, store_url]) => ({ ...dealRow, deal_url, store_url })).slice(5)));
  assert.deepEqual(rest.deals, links.slice(5).map(([, , destination]) => ({ ...plainDeal, destination })));
});

test('B3 keeps code-free deals for a store whose codes are untested', async () => {
  // Shape seen live for target.com on December 5: verdict UNTESTED, no offers, deals present.
  const result = await lookupOf(withDeals([dealRow], { verdict: 'UNTESTED', channels_observed: [], offers: [] }));
  assert.equal(result.state, 'untested');
  assert.deepEqual(result.deals, [plainDeal]);
  assert.deepEqual(result.offers, []);
  assert.equal(result.checkoutLink, null);
});

test('B3 treats absent or non-array deals as none and drops deals for negative and withheld answers', async () => {
  for (const deals of [undefined, null, 'Clearance page', 3, { 0: dealRow, length: 1 }, dealRow]) {
    const result = await lookupOf(withDeals(deals));
    assert.equal(result.state, 'offers');
    assert.deepEqual(result.deals, [], JSON.stringify(deals));
  }
  const states: [string, string[], string][] = [
    ['CONFIDENT_NO', ['web'], 'scoped_negative'], ['WITHHELD', [], 'withheld'],
  ];
  for (const [verdict, channels, state] of states) {
    const result = await lookupOf(withDeals([dealRow], { verdict, channels_observed: channels, offers: [] }));
    assert.equal(result.state, state);
    assert.deepEqual(result.deals, [], verdict);
  }
});

test('maps the full answer shape observed live on December 5 to offers with terms and deals', async () => {
  const result = await lookupOf(structuredClone(liveShapeEnvelope));
  assert.equal(result.state, 'offers');
  assert.deepEqual(result, expectedLiveShape);
  assert.deepEqual(Object.keys(result.deals[0]).sort(),
    ['amountOffCents', 'destination', 'endsOn', 'minimumSpendCents', 'percentOff', 'startsOn', 'title']);
});

test('a deal keeps its start date and uses the store link only when it has no link of its own', async () => {
  const envelope = structuredClone(liveShapeEnvelope);
  const [template] = envelope.simplycodes.deals;
  const store = 'https://example.com/store?ref=example';
  envelope.simplycodes.deals = [
    { ...template, title: 'Starts later', starts_on: '2027-01-01', ends_on: '2027-01-31' },
    { ...template, title: 'Malformed start', starts_on: 'soon' },
    { ...template, title: 'Link is not text', deal_url: 7, store_url: store },
    { ...template, title: 'Link on another host', deal_url: 'https://example.org/sale', store_url: store },
    { ...template, title: 'No usable link', deal_url: 7, store_url: 'https://example.org/store' },
  ] as typeof envelope.simplycodes.deals;
  const { deals } = await lookupOf(envelope);
  assert.deepEqual(deals.map(({ title, startsOn, endsOn, destination }) => ({ title, startsOn, endsOn, destination })), [
    { title: 'Starts later', startsOn: '2027-01-01', endsOn: '2027-01-31', destination: 'https://example.com/clearance?ref=example' },
    { title: 'Malformed start', startsOn: null, endsOn: null, destination: 'https://example.com/clearance?ref=example' },
    { title: 'Link is not text', startsOn: null, endsOn: null, destination: store },
    { title: 'Link on another host', startsOn: null, endsOn: null, destination: null },
    { title: 'No usable link', startsOn: null, endsOn: null, destination: null },
  ]);
});

test('the offline preview states offer terms and one code-free deal on example.com', async () => {
  const preview = await fixtureDeals.lookup(card);
  assert.deepEqual(preview.offers.map(({ title, percentOff, minimumSpendCents, endsOn }) => ({ title, percentOff, minimumSpendCents, endsOn })), [
    { title: 'Example offer A', percentOff: 15, minimumSpendCents: 19900, endsOn: null },
    { title: 'Example offer B', percentOff: null, minimumSpendCents: null, endsOn: '2026-12-31' },
  ]);
  assert.equal(preview.deals.length, 1);
  const [deal] = preview.deals;
  assert.ok(deal.title.trim());
  assert.match(deal.destination ?? '', /^https:\/\/example\.com\//);
});

// get_merchant_verification: an optional second tool, called beside the checkout on the same session.
const verificationTool = 'get_merchant_verification';
const withVerification = [lookupTool, reportTool, verificationTool];
const expectedStore = { verdict: 'VERIFIED_OK', workingCount: 3, lastTestedAt: '2026-12-05T15:00:20.790Z', stale: false };

function verification(overrides: Record<string, unknown> = {}) {
  return { ...structuredClone(verificationRecord), ...overrides };
}

function storeStub(verify: (signal: AbortSignal | null | undefined) => ToolResponse | Response | Promise<Response>) {
  return transportStub((call, signal) => call.name === verificationTool ? verify(signal) : structured(checkout()),
    withVerification);
}

test('a listed verification tool is called once beside the checkout and its record is mapped onto the answer', async () => {
  const stub = storeStub(() => structured(verification()));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch });
  assert.deepEqual(await deals.lookup(card), { ...expectedCheckout, store: expectedStore });
  assert.deepEqual(stub.calls, [
    { name: lookupTool, arguments: { merchant: 'example.com', limit: 3 } },
    { name: verificationTool, arguments: { merchant: 'example.com' } },
  ]);
  assert.deepEqual(stub.methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'tools/call']);
  await deals.close?.();
});

test('a verification record read from the JSON text fallback, or marked stale, is still mapped', async () => {
  const text = { result: { content: [{ type: 'text', text: JSON.stringify(verification()) }] } };
  const stale = structured(verification({ freshness: 'stale', verdict: 'UNTESTED', working_count: null, last_verified_at: null }));
  const expected = [expectedStore, { verdict: 'UNTESTED', workingCount: null, lastTestedAt: null, stale: true }];
  for (const [index, reply] of [text, stale].entries()) {
    const deals = createLiveDeals('example-only', { fetch: storeStub(() => reply).fetch });
    assert.deepEqual((await deals.lookup(card)).store, expected[index]);
    await deals.close?.();
  }
});

test('a malformed, withheld or mismatched verification record becomes null and leaves the checkout answer intact', async () => {
  const record = verificationRecord;
  const malformed = [
    verification({ verdict: 'WITHHELD' }),
    verification({ verdict: 'LIKELY_OK' }),
    verification({ merchant: { ...record.merchant, domain: 'https://other.example/' } }),
    verification({ merchant: { ...record.merchant, domain: null } }),
    verification({ working_count: -1 }),
    verification({ working_count: '3' }),
    verification({ working_count: 2.5 }),
    verification({ last_verified_at: 'yesterday' }),
    verification({ last_verified_at: '2026-02-30' }),
    verification({ freshness: 'fresh' }),
    verification({ caveats: ['merchant_mismatch'] }),
    verification({ caveats: ['not_yet_materialized'] }),
    verification({ caveats: 'none' }),
    verification({ meta: { ...record.meta, source: 'elsewhere' } }),
    verification({ meta: undefined }),
    { simplycodes: verification() },
  ];
  const replies: ToolResponse[] = [
    ...malformed.map(body => structured(body)),
    { result: { content: [{ type: 'text', text: 'not JSON' }] } },
    { result: { content: [] } },
  ];
  for (const reply of replies) {
    const stub = storeStub(() => reply);
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    assert.deepEqual(await deals.lookup(card), expectedCheckout, JSON.stringify(reply));
    await deals.close?.();
  }
});

test('a refused, throttled or failing verification call becomes null without a retry and the checkout stands', async () => {
  const replies: (() => ToolResponse | Response)[] = [
    () => structured({ reason: 'rate_limited', retry_after_seconds: 30 }, true),
    () => structured({ reason: 'rate_capped' }, true),
    () => structured({ reason: 'insufficient_scope' }, true),
    () => ({ error: { code: -32603, message: 'merchant_not_found' } }),
    () => ({ error: { code: -32603, message: 'rate_capped: daily cap reached' } }),
    () => new Response(null, { status: 429, headers: { 'retry-after': '30' } }),
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 500 }),
    () => { throw new Error('connection reset'); },
  ];
  for (const reply of replies) {
    const stub = storeStub(reply);
    const deals = createLiveDeals('example-only', { fetch: stub.fetch });
    assert.deepEqual(await deals.lookup(card), expectedCheckout, String(reply));
    assert.deepEqual(stub.calls.map(call => call.name), [lookupTool, verificationTool]);
    // The session survives: the next lookup reuses it and calls each tool once more.
    assert.deepEqual((await deals.lookup(card)).state, 'offers');
    assert.equal(stub.methods.filter(method => method === 'initialize').length, 1);
    await deals.close?.();
  }
});

test('a verification call that hangs cannot fail the checkout or hold it past its deadline', async () => {
  let verificationAborted = false;
  const stub = storeStub(signal => new Promise<Response>((_, reject) => {
    signal?.addEventListener('abort', () => {
      verificationAborted = true;
      reject(signal.reason);
    }, { once: true });
  }));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 200 });
  const started = performance.now();
  assert.deepEqual(await deals.lookup(card), expectedCheckout);
  assert.ok(performance.now() - started < 400, 'the answer must arrive by the checkout deadline');
  assert.equal(verificationAborted, true);
  await deals.close?.();
});

test('a checkout failure is reported as before when the verification succeeds', async () => {
  const stub = transportStub(call => call.name === verificationTool
    ? structured(verification()) : structured({ reason: 'rate_limited', retry_after_seconds: 7 }, true), withVerification);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch });
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 7));
  await deals.close?.();
});

test('inside a rate-limit hold neither the checkout nor the store check is sent', async () => {
  let throttle = true;
  const stub = transportStub(call => call.name === verificationTool ? structured(verification())
    : throttle ? structured({ reason: 'rate_limited', retry_after_seconds: 7 }, true) : structured(checkout()), withVerification);
  let now = Date.parse('2026-12-07T12:00:00Z');
  const budget = new PilotBudget(20, 2);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget, now: () => now });
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 7));
  await stub.streamStarted;
  // The store check that ran beside the refused checkout may still be settling.
  await new Promise(resolve => setTimeout(resolve, 20));
  const sent = stub.calls.length;
  const dispatched = budget.snapshot().dispatched;

  throttle = false;
  now += 2_500;
  await assert.rejects(deals.lookup(card), failure(429, 'rate_limited', 5));
  assert.equal(stub.calls.length, sent);
  assert.equal(budget.snapshot().dispatched, dispatched);

  now += 5_000;
  assert.deepEqual((await deals.lookup(card)).store, expectedStore);
  assert.deepEqual(stub.calls.slice(sent).map(call => call.name), [lookupTool, verificationTool]);
  await deals.close?.();
});

test('a lookup that times out with its store check sends no cancellation for either call', async () => {
  const stub = transportStub((_, signal) => new Promise<Response>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), withVerification);
  const outbound: string[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    outbound.push(init?.method === 'POST' ? JSON.parse(String(init.body)).method : String(init?.method));
    return stub.fetch(url, init);
  };
  const budget = new PilotBudget(20, 2);
  const deals = createLiveDeals('example-only', { fetch, budget, timeoutMs: 100 });
  await assert.rejects(deals.lookup(card), failure(504, 'unavailable'));
  await stub.streamStarted;
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(outbound, ['initialize', 'notifications/initialized', 'GET', 'tools/list', 'tools/call', 'tools/call']);
  assert.equal(budget.snapshot().dispatched, 6);
  await deals.close?.();
  assert.deepEqual(outbound.slice(6), ['DELETE']);
});

test('an unlisted verification tool is never called and the answer has no store check', async () => {
  const stub = transportStub(call => {
    assert.notEqual(call.name, verificationTool);
    return structured(checkout());
  });
  const deals = createLiveDeals('example-only', { fetch: stub.fetch });
  const answer = await deals.lookup(card);
  assert.equal(answer.store, null);
  assert.deepEqual(stub.calls.map(call => call.name), [lookupTool]);
  assert.deepEqual(stub.methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  await deals.close?.();
});

test('a pilot counts the verification request, and a budget refusal for it becomes null', async () => {
  const stub = storeStub(() => structured(verification()));
  const budget = new PilotBudget(7, 1);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget });
  assert.deepEqual((await deals.lookup(card)).store, expectedStore);
  await stub.streamStarted;
  // initialize, initialized, standing GET, tools/list and both tool calls.
  assert.equal(budget.snapshot().dispatched, 6);

  // One request left: the checkout call is sent first and takes it.
  assert.deepEqual(await deals.lookup(card), expectedCheckout);
  assert.equal(budget.snapshot().dispatched, 7);
  assert.deepEqual(stub.calls.map(call => call.name), [lookupTool, verificationTool, lookupTool]);
  await deals.close?.();
});

test('a reused answer carries the same store check with its original test date', async () => {
  // Within the checkout envelope's measured provider TTL.
  let now = Date.parse('2026-11-30T18:16:00Z');
  const stub = storeStub(() => structured(verification()));
  const deals = cachedDeals(createLiveDeals('example-only', { fetch: stub.fetch }), { seconds: 60, now: () => now });
  const first = await deals.lookup(card);
  assert.deepEqual(first.store, expectedStore);
  now += 30_000;
  assert.deepEqual(await deals.lookup(card), { ...first, reused: true });
  assert.equal(stub.calls.length, 2);
  await deals.close?.();
});

test('the offline preview carries a store check only as example data', async () => {
  const preview = await fixtureDeals.lookup(card);
  assert.equal(preview.mode, 'fixture');
  assert.deepEqual(preview.store, { verdict: 'VERIFIED_OK', workingCount: 2, lastTestedAt: '2026-11-29T12:00:00Z', stale: false });
});

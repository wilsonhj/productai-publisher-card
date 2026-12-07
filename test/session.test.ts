import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { DealsError } from '../src/contract.ts';
import type { Card } from '../src/contract.ts';
import { PilotBudget } from '../src/deals/budget.ts';
import { createLiveDeals } from '../src/deals/live.ts';
import { checkoutEnvelope, expectedCheckout } from './fixtures/checkout.ts';

// The MCP session is shared by every call. These tests cover calls that arrive
// while it is being opened, and requests the SDK makes on it afterwards.

const card: Card = {
  id: 'example', productName: 'Example product', claim: 'Example editorial claim.',
  sourceUrl: 'https://example.com/source', retailerUrl: 'https://example.com/product', merchant: 'example.com',
};
const tools = ['axioms_resolve_checkout', 'report_code_outcome'];

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

function untilAborted(signal: AbortSignal | null | undefined) {
  return new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

function json(id: unknown, result: unknown, session = false) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (session) headers.set('mcp-session-id', 'example-session');
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers });
}

const lookupResult = { structuredContent: structuredClone(checkoutEnvelope), content: [], isError: false };

type Hooks = {
  initialize?: (signal: AbortSignal) => Promise<void>;
  toolsList?: (signal: AbortSignal) => Promise<string[]>;
  toolsCall?: (signal: AbortSignal) => Promise<void>;
  get?: (signal: AbortSignal) => Response;
  terminate?: (signal: AbortSignal) => Promise<Response>;
};

function providerStub(hooks: Hooks) {
  const methods: string[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init = {}) => {
    const signal = init.signal!;
    if (init.method === 'GET') return hooks.get?.(signal) ?? new Response(null, { status: 405 });
    if (init.method === 'DELETE') {
      methods.push('DELETE');
      return hooks.terminate?.(signal) ?? new Response(null, { status: 204 });
    }
    const request = JSON.parse(String(init.body));
    methods.push(request.method);
    if (request.method === 'initialize') {
      await hooks.initialize?.(signal);
      return json(request.id, { protocolVersion: '2025-06-18', serverInfo: { name: 'example', version: '1' },
        capabilities: { tools: {} } }, true);
    }
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (request.method === 'tools/list') {
      const advertised = await hooks.toolsList?.(signal) ?? tools;
      return json(request.id, { tools: advertised.map(name => ({ name, inputSchema: { type: 'object' } })) });
    }
    assert.equal(request.method, 'tools/call');
    await hooks.toolsCall?.(signal);
    return json(request.id, lookupResult);
  };
  return { fetch, methods };
}

function failure(status: number) {
  return (error: unknown) => error instanceof DealsError && error.status === status && error.code === 'unavailable';
}

async function settle<T>(promise: Promise<T>) {
  return promise.then(value => ({ value }), (error: unknown) => ({
    error: error instanceof DealsError ? `${error.status} ${error.code}` : String(error),
  }));
}

test('a call that joins an in-flight session open is not failed by the opener\'s deadline', async t => {
  // The two deadlines are driven by a mocked clock, so a slow machine cannot let the opener's
  // deadline pass before the second call has joined the open.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const initializeArrived = deferred();
  const releaseInitialize = deferred();
  let initializeAborted = false;
  const stub = providerStub({
    initialize: signal => {
      signal.addEventListener('abort', () => { initializeAborted = true; }, { once: true });
      initializeArrived.resolve();
      return Promise.race([releaseInitialize.promise, untilAborted(signal)]);
    },
  });
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 300 });

  const first = settle(deals.lookup(card));
  await initializeArrived.promise;
  t.mock.timers.tick(150);
  const second = settle(deals.lookup(card));
  await nextTurn();

  // The opener's own deadline expires while the shared open is still in flight.
  t.mock.timers.tick(150);
  assert.deepEqual(await first, { error: '504 unavailable' });
  assert.equal(initializeAborted, false, 'the shared open must outlive the deadline of the call that started it');

  // The open then completes inside the second call's deadline.
  releaseInitialize.resolve();
  assert.deepEqual(await second, { value: expectedCheckout });
  assert.deepEqual(stub.methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  await deals.close?.();
});

test('each waiting call times out on its own deadline and the open is abandoned after the last one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const initializeArrived = deferred();
  let initializeAborted = false;
  const stub = providerStub({
    initialize: signal => {
      signal.addEventListener('abort', () => { initializeAborted = true; }, { once: true });
      initializeArrived.resolve();
      return untilAborted(signal);
    },
  });
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 200 });

  const first = settle(deals.lookup(card));
  await initializeArrived.promise;
  t.mock.timers.tick(100);
  const second = settle(deals.lookup(card));

  t.mock.timers.tick(100);
  assert.deepEqual(await first, { error: '504 unavailable' });
  assert.equal(initializeAborted, false);
  t.mock.timers.tick(99);
  await nextTurn();
  assert.equal(initializeAborted, false, 'the shared open must survive until the second call reaches its deadline');
  t.mock.timers.tick(1);
  assert.deepEqual(await second, { error: '504 unavailable' });
  assert.equal(initializeAborted, true, 'the open must be aborted once no call waits on it');
  assert.deepEqual(stub.methods, ['initialize']);
  await deals.close?.();
});

test('the session\'s standing SSE stream is not cut off when the opening call later times out', async () => {
  let streamSignal: AbortSignal | undefined;
  let toolCalls = 0;
  const stub = providerStub({
    get: signal => {
      streamSignal = signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    },
    // The first tool call hangs past its deadline; later ones answer.
    toolsCall: signal => (++toolCalls === 1 ? untilAborted(signal) : Promise.resolve()),
  });
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 100 });

  assert.deepEqual(await settle(deals.lookup(card)), { error: '504 unavailable' });
  assert.ok(streamSignal, 'the SDK opens its standing GET stream after initialization');
  assert.equal(streamSignal.aborted, false, 'the opener\'s deadline must not reach requests made later on the session');

  assert.deepEqual(await settle(deals.lookup(card)), { value: expectedCheckout });
  assert.equal(stub.methods.filter(method => method === 'initialize').length, 1);
  await deals.close?.();
  assert.equal(streamSignal.aborted, true, 'close() still ends the stream');
  assert.equal(stub.methods.at(-1), 'DELETE');
});

test('a call made just after the last waiter gives up on an open starts a fresh session', async () => {
  let initializes = 0;
  const stub = providerStub({
    // The first open hangs until it is abandoned; the next one answers.
    initialize: signal => (++initializes === 1 ? untilAborted(signal) : Promise.resolve()),
  });
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 100 });

  // The next call starts in the same microtask flush that delivers the first call's timeout.
  let next!: Promise<Awaited<ReturnType<typeof settle>>>;
  const first = deals.lookup(card).catch((error: unknown) => {
    next = settle(deals.lookup(card));
    throw error;
  });

  assert.deepEqual(await settle(first), { error: '504 unavailable' });
  assert.deepEqual(await next, { value: expectedCheckout });
  assert.deepEqual(stub.methods, ['initialize', 'initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  await deals.close?.();
});

test('a call made while an abandoned open is being aborted does not join it', async () => {
  let initializes = 0;
  let deals!: ReturnType<typeof createLiveDeals>;
  let duringAbort: ReturnType<typeof settle> | undefined;
  const stub = providerStub({
    initialize: signal => {
      if (++initializes > 1) return Promise.resolve();
      signal.addEventListener('abort', () => { duringAbort = settle(deals.lookup(card)); }, { once: true });
      return untilAborted(signal);
    },
  });
  deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 100 });

  assert.deepEqual(await settle(deals.lookup(card)), { error: '504 unavailable' });
  assert.ok(duringAbort, 'the abandoned open was aborted');
  assert.deepEqual(await duringAbort, { value: expectedCheckout });
  assert.equal(stub.methods.filter(method => method === 'initialize').length, 2);
  await deals.close?.();
});

test('failed discovery keeps the original access error and bounds cleanup even if DELETE stalls', { timeout: 3000 }, async t => {
  const deleteArrived = deferred<AbortSignal>();
  const releaseDelete = deferred<Response>();
  const getClosed = deferred();
  const stub = providerStub({
    toolsList: async () => [tools[0]],
    get: signal => new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => {
          controller.error(signal.reason);
          getClosed.resolve();
        }, { once: true });
      },
    }), { headers: { 'content-type': 'text/event-stream' } }),
    terminate: signal => {
      deleteArrived.resolve(signal);
      return releaseDelete.promise; // This stub deliberately ignores cancellation.
    },
  });
  t.after(() => releaseDelete.resolve(new Response(null, { status: 204 })));
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, timeoutMs: 200 });
  t.after(() => deals.close?.());

  assert.deepEqual(await settle(deals.lookup(card)), { error: '403 access' });
  const signal = await deleteArrived.promise;
  assert.equal(signal.aborted, false);
  await getClosed.promise;
  assert.equal(signal.aborted, true);
  assert.deepEqual(stub.methods, ['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
});

test('an abandoned discovery can still terminate its negotiated remote session', { timeout: 3000 }, async t => {
  const deleteArrived = deferred<AbortSignal>();
  const stub = providerStub({
    toolsList: signal => untilAborted(signal),
    terminate: async signal => {
      deleteArrived.resolve(signal);
      return new Response(null, { status: 204 });
    },
  });
  const budget = new PilotBudget(20, 2);
  const deals = createLiveDeals('example-only', { fetch: stub.fetch, budget, timeoutMs: 100 });
  t.after(() => deals.close?.());

  assert.deepEqual(await settle(deals.lookup(card)), { error: '504 unavailable' });
  const signal = await deleteArrived.promise;
  assert.equal(signal.aborted, false);
  assert.deepEqual(stub.methods, ['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
  // The cleanup is the one request a timed-out call can still cause, and a pilot is charged for
  // it: the three setup requests, the standing stream and the DELETE.
  assert.equal(budget.snapshot().dispatched, 5);
});

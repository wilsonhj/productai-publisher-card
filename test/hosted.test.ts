import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import { DealsError, type Deals } from '../src/contract.ts';
import { expectedCheckout } from './fixtures/checkout.ts';
import { rawRequest, scarlett, startApp } from './fixtures/http.ts';

const host = 'cards.example.com';
const token = 'synthetic-access-token-0123456789';
const origin = `https://${host}`;
const start = Date.parse('2026-12-05T09:00:00Z');
const hours = 60 * 60_000;

function recordCalls(mode: 'fixture' | 'live' = 'fixture') {
  const lookups: string[] = [];
  const deals: Deals = {
    async lookup(card) {
      lookups.push(card.merchant);
      return { ...expectedCheckout, mode };
    },
    async report() {},
  };
  return { deals, lookups };
}

async function startHosted(t: TestContext, options: Partial<Parameters<typeof createApp>[0]> = {}) {
  const calls = recordCalls(options.mode);
  const clock = { time: start };
  const lines: string[] = [];
  t.mock.method(console, 'info', (line: string) => { lines.push(line); });
  const app = await startApp(t, { mode: 'fixture', deals: calls.deals, now: () => clock.time, hosted: { host, token }, ...options });
  const get = (path: string, headers: Record<string, string> = {}) => app.raw(path, { headers: { Host: host, ...headers } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.raw(path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { Host: host, Origin: origin, 'Content-Type': 'application/json', ...headers },
  });
  async function grant(path = '/') {
    const response = await get(`${path}?access=${token}`);
    assert.equal(response.status, 303);
    const cookies = response.headers['set-cookie'];
    assert(cookies && cookies.length === 1);
    return { response, setCookie: cookies[0], cookie: cookies[0].split(';', 1)[0] };
  }
  return { ...calls, app, clock, lines, get, post, grant };
}

test('B6 hosted mode accepts only the configured host, without a port', async (t) => {
  const { app, get, grant, lookups } = await startHosted(t);
  const { cookie } = await grant();
  for (const wrong of [`127.0.0.1:${app.port}`, `localhost:${app.port}`, `${host}:${app.port}`, `${host}:443`, `evil.${host}`, `${host}.evil.example`, 'example.com']) {
    for (const path of ['/', '/health', `/?access=${token}`]) {
      const response = await get(path, { Host: wrong, Cookie: cookie });
      assert.equal(response.status, 403, `${wrong} ${path}`);
      assert.equal(response.headers['set-cookie'], undefined);
    }
  }
  assert.equal((await get('/', { Host: 'CARDS.Example.COM', Cookie: cookie })).status, 200);
  assert.deepEqual(lookups, []);
});

test('B6 a configured host written in capitals still matches the browser\'s lowercase host and origin', async (t) => {
  const calls = recordCalls();
  const app = await startApp(t, { mode: 'fixture', deals: calls.deals, hosted: { host: 'Cards.Example.COM', token } });
  const granted = await app.raw(`/?access=${token}`, { headers: { Host: host } });
  assert.equal(granted.status, 303);
  const cookie = granted.headers['set-cookie']![0].split(';', 1)[0];
  const click = await app.raw('/api/events', {
    method: 'POST', body: JSON.stringify({ cardId: scarlett, event: 'retailer_click' }),
    headers: { Host: host, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
  });
  assert.equal(click.status, 204);
});

test('B6 the access link sets a strict, secure, script-hidden grant and redirects without the query', async (t) => {
  const { get, grant } = await startHosted(t);
  const { response, setCookie, cookie } = await grant('/cards/scarlett-2i2');
  assert.equal(response.headers.location, '/cards/scarlett-2i2');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['strict-transport-security'], 'max-age=31536000');
  assert.equal(response.body, '');
  assert.match(setCookie, /^access=[0-9a-f]{64}; /);
  assert.match(setCookie, /;\s*HttpOnly(?:;|$)/);
  assert.match(setCookie, /;\s*Secure(?:;|$)/);
  assert.match(setCookie, /;\s*SameSite=Strict(?:;|$)/);
  assert.match(setCookie, /;\s*Path=\/(?:;|$)/);
  assert(!setCookie.includes(token), 'the cookie holds a grant, never the token');

  const page = await get('/cards/scarlett-2i2', { Cookie: cookie });
  assert.equal(page.status, 200);
  assert.match(page.body, /Scarlett 2i2/);
  assert.doesNotMatch(page.body, /data-pilot/, 'outside the pilot an expired grant points to the access link');
  assert.equal(page.headers['strict-transport-security'], 'max-age=31536000');
  const reader = page.headers['set-cookie'];
  assert(reader && reader.length === 1);
  assert.match(reader[0], /^reader=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  for (const path of ['/style.css', '/client.js']) assert.equal((await get(path, { Cookie: cookie })).status, 200);

  const another = await grant();
  assert.equal(another.response.headers.location, '/');
  assert.notEqual(another.cookie, cookie, 'each access link visit gets its own grant');
  // A redirect target is always a path on this site.
  for (const path of ['//evil.example/', '/\\evil.example', '/%0d%0aSet-Cookie:x=1']) {
    const { response } = await grant(path);
    assert.equal(response.headers.location, '/', path);
  }
});

test('B6 without a grant every page and API route answers 401 and gives no hint', async (t) => {
  const { get, post, lines, lookups } = await startHosted(t);
  for (const path of ['/', '/cards/scarlett-2i2', '/cards/missing', '/style.css', '/client.js', '/missing']) {
    const response = await get(path);
    assert.equal(response.status, 401, path);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['set-cookie'], undefined);
    assert.doesNotMatch(response.body, /Scarlett|token|\?access/i);
  }
  const wrong = [
    `/?access=${token.slice(0, -1)}`, `/?access=${token}x`, '/?access=', '/?access', `/?access=${token.toUpperCase()}`,
    `/?access=${'x'.repeat(token.length)}`,
  ];
  const bodies = new Set<string>();
  for (const path of wrong) {
    const response = await get(path);
    assert.equal(response.status, 401, path);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.headers.location, undefined);
    bodies.add(response.body);
  }
  bodies.add((await get('/')).body);
  assert.equal(bodies.size, 1, 'a wrong token looks exactly like no token');
  for (const cookie of ['access=' + '0'.repeat(64), `access=${token}`, 'access=', 'reader=' + '0'.repeat(64)]) {
    assert.equal((await get('/', { Cookie: cookie })).status, 401, cookie);
  }

  const denied = { mode: 'fixture', error: 'access' };
  const metrics = await get('/api/metrics');
  assert.equal(metrics.status, 401);
  assert.equal(metrics.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(metrics.body), denied);
  for (const [path, body] of [
    ['/api/offers/check', { cardId: scarlett }],
    ['/api/outcomes', { feedbackToken: 'unissued', outcome: 'worked' }],
    ['/api/events', { cardId: scarlett, event: 'retailer_click' }],
  ] as const) {
    const response = await post(path, body);
    assert.equal(response.status, 401, path);
    assert.match(String(response.headers['content-type']), /^application\/json\b/);
    assert.deepEqual(JSON.parse(response.body), denied);
  }
  // The token in a POST query or a body never grants access.
  assert.equal((await post(`/api/events?access=${token}`, { cardId: scarlett, event: 'retailer_click' })).status, 401);
  assert.deepEqual(lookups, []);
  assert(!lines.join('\n').includes(token.slice(0, 12)), 'the token must not be logged');
});

test('B6 a grant opens the API over the https origin only', async (t) => {
  const { app, get, post, grant, lookups, lines } = await startHosted(t);
  const { cookie } = await grant();
  const reader = (await get('/', { Cookie: cookie })).headers['set-cookie']![0].split(';', 1)[0];
  const cookies = { Cookie: `${cookie}; ${reader}` };

  for (const bad of [`http://${host}`, `https://${host}:443`, `http://127.0.0.1:${app.port}`, 'https://example.com', 'null']) {
    const response = await post('/api/offers/check', { cardId: scarlett }, { ...cookies, Origin: bad });
    assert.equal(response.status, 403, bad);
    assert.deepEqual(JSON.parse(response.body), { mode: 'fixture', error: 'invalid_request' });
    assert.equal((await post('/api/events', { cardId: scarlett, event: 'offer_click' }, { ...cookies, Origin: bad })).status, 403);
  }
  assert.deepEqual(lookups, []);

  const check = await post('/api/offers/check', { cardId: scarlett }, cookies);
  assert.equal(check.status, 200);
  assert.equal(check.headers['strict-transport-security'], 'max-age=31536000');
  assert.equal(JSON.parse(check.body).state, 'offers');
  assert.equal((await post('/api/events', { cardId: scarlett, event: 'offer_click' }, cookies)).status, 204);
  const metrics = await get('/api/metrics', cookies);
  assert.equal(metrics.status, 200);
  assert.deepEqual(JSON.parse(metrics.body).cards, { [scarlett]: { check: 1, offer_click: 1 } });
  assert.deepEqual(lookups, ['guitarcenter.com']);

  // A check without an earlier page visit still gets a Secure session cookie.
  const fresh = await post('/api/offers/check', { cardId: scarlett }, { Cookie: cookie });
  assert.match(fresh.headers['set-cookie']![0], /^reader=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  const logged = lines.join('\n');
  for (const secret of [token, cookie.split('=')[1], reader.split('=')[1]]) assert(!logged.includes(secret));
});

test('B6 a grant expires after 12 hours and the access link issues a new one', async (t) => {
  const { clock, get, post, grant } = await startHosted(t);
  const { cookie } = await grant();
  clock.time = start + 12 * hours - 1;
  assert.equal((await get('/', { Cookie: cookie })).status, 200);
  clock.time = start + 12 * hours;
  assert.equal((await get('/', { Cookie: cookie })).status, 401);
  assert.equal((await get('/api/metrics', { Cookie: cookie })).status, 401);
  assert.equal((await post('/api/events', { cardId: scarlett, event: 'offer_click' }, { Cookie: cookie })).status, 401);
  const renewed = await grant();
  assert.equal((await get('/', { Cookie: renewed.cookie })).status, 200);
  assert.equal((await get('/', { Cookie: cookie })).status, 401);
});

test('B6 /health stays open in hosted mode and takes no access token', async (t) => {
  const { get } = await startHosted(t);
  const health = await get('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });
  assert.equal(health.headers['strict-transport-security'], 'max-age=31536000');
  const withToken = await get(`/health?access=${token}`);
  assert.equal(withToken.status, 200);
  assert.equal(withToken.headers['set-cookie'], undefined);
});

test('B6 local mode is unchanged: loopback host, http origin, no Secure, no HSTS, no access gate', async (t) => {
  const calls = recordCalls();
  const app = await startApp(t, { mode: 'fixture', deals: calls.deals });
  const page = await app.request(`/?access=${token}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('strict-transport-security'), null);
  assert.equal(page.headers.get('set-cookie')?.replace(/=[^;]+/, '=x'), 'reader=x; Path=/; HttpOnly; SameSite=Strict');
  await page.text();
  assert.equal((await app.request('/api/metrics')).status, 200);
  assert.equal((await app.raw('/', { headers: { Host: host } })).status, 403);
  assert.equal((await app.raw('/', { headers: { Host: `localhost:${app.port}` } })).status, 200);
  const https = await app.raw('/api/events', {
    method: 'POST', body: JSON.stringify({ cardId: scarlett, event: 'offer_click' }),
    headers: { Host: `127.0.0.1:${app.port}`, Origin: `https://127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
  });
  assert.equal(https.status, 403);
});

test('B6 an unusable hosted configuration is refused without echoing the token', () => {
  const calls = recordCalls();
  const refuse = (hosted: { host: string; token: string }, message: RegExp) => assert.throws(
    () => createApp({ mode: 'fixture', deals: calls.deals, hosted }),
    (error: Error) => message.test(error.message) && !error.message.includes(hosted.token || 'never'),
  );
  refuse({ host, token: 'short-token-of-23-chars' }, /ACCESS_TOKEN.*24/);
  refuse({ host, token: '' }, /ACCESS_TOKEN/);
  for (const bad of ['https://cards.example.com', 'cards.example.com/', 'cards.example.com:443', 'cards.example.com/path', '', ' cards.example.com', 'user@cards.example.com']) {
    refuse({ host: bad, token }, /PUBLIC_HOST/);
  }
});

test('B6 the server refuses to start on half a hosted configuration or a bad cache lifetime', { timeout: 20_000 }, async () => {
  const cases: [Record<string, string>, RegExp][] = [
    [{ PUBLIC_HOST: host }, /PUBLIC_HOST and ACCESS_TOKEN/],
    [{ ACCESS_TOKEN: token }, /PUBLIC_HOST and ACCESS_TOKEN/],
    [{ PUBLIC_HOST: host, ACCESS_TOKEN: '' }, /PUBLIC_HOST and ACCESS_TOKEN/],
    [{ PUBLIC_HOST: host, ACCESS_TOKEN: 'short-token-of-23-chars' }, /ACCESS_TOKEN.*24/],
    [{ PUBLIC_HOST: `https://${host}`, ACCESS_TOKEN: token }, /PUBLIC_HOST/],
    [{ PUBLIC_HOST: `${host}:8443`, ACCESS_TOKEN: token }, /PUBLIC_HOST/],
    [{ LOOKUP_CACHE_SECONDS: '-1' }, /LOOKUP_CACHE_SECONDS/],
    [{ LOOKUP_CACHE_SECONDS: '1.5' }, /LOOKUP_CACHE_SECONDS/],
    [{ LOOKUP_CACHE_SECONDS: 'soon' }, /LOOKUP_CACHE_SECONDS/],
  ];
  await Promise.all(cases.map(([env, message]) => new Promise<void>((resolve, reject) => {
    // Port 1 cannot be bound without privileges; a configuration that is wrongly accepted still exits.
    execFile(process.execPath, ['src/server.ts'], { env: { PATH: process.env.PATH, PORT: '1', ...env }, timeout: 15_000 }, (error, stdout, stderr) => {
      try {
        assert(error, `${JSON.stringify(Object.keys(env))} must not start`);
        assert.match(stderr, message);
        assert.doesNotMatch(stdout, /Listening/);
        if (env.ACCESS_TOKEN) assert(!(stdout + stderr).includes(env.ACCESS_TOKEN), 'the token must not be printed');
        resolve();
      } catch (failure) {
        reject(failure);
      }
    });
  })));
});

test('B6 the access page stays 401, styles itself inline and tells the visitor what to do without the token', async (t) => {
  const { get } = await startHosted(t);
  for (const path of ['/', `/cards/${scarlett}?access=${token.slice(0, -1)}`]) {
    const response = await get(path);
    assert.equal(response.status, 401, path);
    assert.match(String(response.headers['content-type']), /^text\/html\b/);
    assert.match(response.body, /Open the access link you were sent\. If you just did, choose Try again\./);
    assert.match(response.body, /<a [^>]*href=""[^>]*>Try again<\/a>/);
    assert.match(response.body, /<style>[^<]+<\/style>/, 'the stylesheet is gated, so the page carries its own');
    assert.doesNotMatch(response.body, /<link\b|\/style\.css|<script\b/);
    assert(!response.body.includes(token.slice(0, 12)), 'the token never appears in the page');
    assert.doesNotMatch(response.body, /scarlett|\?access|cards\//i, 'the requested address is not echoed');
  }
});

const cardPath = `/cards/${scarlett}`;
const operatorToken = 'synthetic-operator-token-0123456789';
const pilotBudget = { limit: 10, dispatched: 2, remaining: 8, feedbackLimit: 3, feedbackDispatched: 1 };

async function startPilot(t: TestContext, options: Partial<Parameters<typeof createApp>[0]> = {}) {
  const hosted = await startHosted(t, {
    pilot: { operatorToken, grantLimit: 2, feedbackEnabled: true, budgetSnapshot: () => pilotBudget },
    ...options,
  });
  function enter(passphrase = token, returnTo = cardPath, headers: Record<string, string> = {}) {
    return hosted.app.raw('/pilot/access', {
      method: 'POST', body: new URLSearchParams({ passphrase, returnTo }).toString(),
      headers: { Host: host, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    });
  }
  async function admit() {
    const response = await enter();
    assert.equal(response.status, 303);
    return response.headers['set-cookie']![0].split(';', 1)[0];
  }
  return { ...hosted, enter, admit };
}

test('C1 a clean pilot card visit shows a private passphrase form and ignores query access', async (t) => {
  const { get, lines } = await startPilot(t);
  for (const path of [cardPath, `${cardPath}?access=${token}`]) {
    const page = await get(path);
    assert.equal(page.status, 401);
    assert.equal(page.headers['referrer-policy'], 'same-origin');
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.equal(page.headers['set-cookie'], undefined);
    assert.equal(page.headers.location, undefined);
    assert.match(page.body, /<form method="post" action="\/pilot\/access">/);
    assert.match(page.body, /<label for="passphrase">(?:Pilot )?Passphrase<\/label>/i);
    assert.match(page.body, /name="returnTo" value="\/cards\/scarlett-2i2"/);
    const field = /<input [^>]*name="passphrase"[^>]*>/.exec(page.body)?.[0] ?? '';
    for (const attribute of ['autocapitalize="off"', 'autocorrect="off"', 'spellcheck="false"']) {
      assert(field.includes(attribute), attribute);
    }
    assert.doesNotMatch(page.body, /<script\b/);
    assert(!page.body.includes(token));
    assert(!page.body.includes(operatorToken));
  }
  assert(!lines.join('\n').includes(token));
});

test('C1 pilot entry rejects invalid submissions without spending a grant', async (t) => {
  const { enter, post, admit } = await startPilot(t, {
    pilot: { operatorToken, grantLimit: 1, feedbackEnabled: true },
  });
  const invalid = await enter('incorrect passphrase');
  assert.equal(invalid.status, 401);
  assert.match(invalid.body, /passphrase/i);
  assert.equal(invalid.headers['referrer-policy'], 'same-origin');
  assert(!invalid.body.includes('incorrect passphrase'));
  assert.equal(invalid.headers['set-cookie'], undefined);
  for (const origin of ['null', 'https://other.example']) {
    const response = await enter(token, cardPath, { Origin: origin });
    assert.equal(response.status, 403);
    assert.equal(response.headers['set-cookie'], undefined);
  }
  assert.equal((await enter(token, cardPath, { Host: 'other.example' })).status, 403);
  for (const path of ['https://other.example', '//other.example', '/\\other.example', '/%2fother.example', '/cards/missing', `${cardPath}?access=${token}`]) {
    const response = await enter(token, path);
    assert.equal(response.status, 400, path);
    assert.equal(response.headers.location, undefined);
    assert.equal(response.headers['set-cookie'], undefined);
    assert(!response.body.includes(path));
  }
  assert.equal((await post('/pilot/access', { passphrase: token, returnTo: cardPath })).status, 415);
  assert.equal((await enter('x'.repeat(4096))).status, 413);
  await admit();
});

test('C1 pilot grants are secure and Lax, expire, and count toward a process-wide issuance cap', async (t) => {
  const { clock, enter, get, post, lines } = await startPilot(t);
  const entry = await enter(`  ${token}  `);
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.location, cardPath);
  assert.equal(entry.body, '');
  const cookies = entry.headers['set-cookie'];
  assert(cookies && cookies.length === 1);
  assert.match(cookies[0], /^access=[0-9a-f]{64}; Path=\/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax$/);
  const grant = cookies[0].split(';', 1)[0];
  const page = await get(cardPath, { Cookie: grant });
  assert.equal(page.status, 200);
  assert.match(page.body, /Scarlett 2i2/);
  assert.match(page.body, /data-pilot="true"/, 'a pilot guest whose grant expires is asked for the passphrase');
  const reader = page.headers['set-cookie']![0];
  assert.match(reader, /^reader=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  for (const path of ['/style.css', '/client.js']) assert.equal((await get(path, { Cookie: grant })).status, 200);
  assert.equal((await post('/api/events', { cardId: scarlett, event: 'retailer_click' }, { Cookie: grant, Origin: 'https://other.example' })).status, 403);
  assert.equal((await enter('wrong')).status, 401);
  const second = await enter(token, '/');
  assert.equal(second.status, 303);
  assert.equal(second.headers.location, '/');
  assert.notEqual(second.headers['set-cookie']![0], cookies[0]);
  clock.time = start + 12 * hours - 1;
  assert.equal((await get(cardPath, { Cookie: grant })).status, 200);
  clock.time++;
  const expired = await get(cardPath, { Cookie: grant });
  assert.equal(expired.status, 401);
  assert.match(expired.body, /<form\b/);
  assert.deepEqual(JSON.parse((await post('/api/offers/check', { cardId: scarlett }, { Cookie: grant })).body), { mode: 'fixture', error: 'access' });
  const full = await enter();
  assert.equal(full.status, 503);
  assert.match(full.body, /session is full/i);
  assert.equal(full.headers['set-cookie'], undefined);
  assert.equal((await enter('wrong')).status, 401);
  for (const secret of [token, grant.split('=')[1], reader.match(/^reader=([^;]+)/)![1]]) {
    assert(!lines.join('\n').includes(secret));
  }
});

test('C1 an admitted guest who submits the passphrase again keeps their grant and spends no other', async (t) => {
  const { clock, enter, get, admit } = await startPilot(t, {
    pilot: { operatorToken, grantLimit: 3, feedbackEnabled: true },
  });
  const cookie = await admit();
  for (const returnTo of [cardPath, cardPath, '/', cardPath]) {
    const again = await enter(token, returnTo, { Cookie: cookie });
    assert.equal(again.status, 303, returnTo);
    assert.equal(again.headers.location, returnTo);
    assert.equal(again.headers['cache-control'], 'no-store');
    assert.equal(again.headers['set-cookie'], undefined);
    assert.equal(again.body, '');
  }
  assert.equal((await get(cardPath, { Cookie: cookie })).status, 200);
  const wrong = await enter('incorrect passphrase', cardPath, { Cookie: cookie });
  assert.equal(wrong.status, 401);
  assert.match(wrong.body, /did not match/);
  assert.equal(wrong.headers['set-cookie'], undefined);

  // An unknown or expired grant is no grant: each of these spends one.
  const unknown = await enter(token, cardPath, { Cookie: 'access=' + '0'.repeat(64) });
  assert.equal(unknown.status, 303);
  assert.match(unknown.headers['set-cookie']![0], /^access=[0-9a-f]{64}; /);
  clock.time = start + 12 * hours;
  assert.equal((await get(cardPath, { Cookie: cookie })).status, 401);
  const renewed = await enter(token, cardPath, { Cookie: cookie });
  assert.equal(renewed.status, 303);
  const fresh = renewed.headers['set-cookie']![0].split(';', 1)[0];
  assert.notEqual(fresh, cookie);
  assert.equal((await get(cardPath, { Cookie: fresh })).status, 200);
  for (const stale of [cookie, 'access=not-a-grant', '']) {
    assert.equal((await enter(token, cardPath, stale ? { Cookie: stale } : {})).status, 503, stale);
  }
});

test('C1 reopening the pilot entry address goes back through the gate instead of a method error', async (t) => {
  const { app, get, admit } = await startPilot(t);
  for (const method of ['GET', 'HEAD']) {
    const response = await app.raw('/pilot/access', { method, headers: { Host: host } });
    assert.equal(response.status, 303, method);
    assert.equal(response.headers.location, '/');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.body, '');
  }
  const cookie = await admit();
  const admitted = await get('/pilot/access', { Cookie: cookie });
  assert.equal(admitted.status, 303);
  assert.equal(admitted.headers.location, '/');
  assert.equal((await get('/pilot/access', { Host: 'other.example' })).status, 403);
  for (const method of ['PUT', 'DELETE']) {
    const response = await app.raw('/pilot/access', { method, headers: { Host: host } });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'GET, HEAD, POST');
  }
});

test('B6 outside the pilot the entry address is an ordinary unknown page', async (t) => {
  const { app, get, grant } = await startHosted(t);
  const denied = await get('/pilot/access');
  assert.equal(denied.status, 401);
  assert.match(denied.body, /Open the access link you were sent/);
  const { cookie } = await grant();
  assert.equal((await get('/pilot/access', { Cookie: cookie })).status, 404);
  const posted = await app.raw('/pilot/access', { method: 'POST', headers: { Host: host, Origin: origin, Cookie: cookie } });
  assert.equal(posted.status, 405);
  assert.equal(posted.headers.allow, 'GET, HEAD');
  const local = await startApp(t, { mode: 'fixture', deals: recordCalls().deals });
  assert.equal((await local.request('/pilot/access')).status, 404);
});

test('C1 pilot metrics accept only the operator bearer and leave health public', async (t) => {
  const { get, post, admit, lines, lookups } = await startPilot(t);
  const cookie = await admit();
  assert.equal((await post('/api/events', { cardId: scarlett, event: 'retailer_click' }, { Cookie: cookie })).status, 204);
  for (const headers of [{ Cookie: cookie }, { Authorization: `Bearer ${token}` }, { Authorization: operatorToken }]) {
    assert.equal((await get('/api/metrics', headers)).status, 401);
  }
  const metrics = await get('/api/metrics', { Authorization: `Bearer ${operatorToken}` });
  assert.equal(metrics.status, 200);
  assert.equal(metrics.headers['set-cookie'], undefined);
  assert.deepEqual(JSON.parse(metrics.body), { since: new Date(start).toISOString(), cards: { [scarlett]: { retailer_click: 1 } }, pilotBudget });
  assert.equal((await get('/api/metrics', { Host: 'other.example', Authorization: `Bearer ${operatorToken}` })).status, 403);
  const health = await get('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });
  assert.equal(health.headers['set-cookie'], undefined);
  assert.deepEqual(lookups, []);
  assert(!lines.join('\n').includes(operatorToken));
});

test('C1 pilot write limits follow each grant across routes and reset after one minute', async (t) => {
  const { post, admit, clock, lookups } = await startPilot(t);
  const first = { Cookie: await admit() };
  const second = { Cookie: await admit() };
  const event = { cardId: scarlett, event: 'retailer_click' };
  const research = { cardId: scarlett, prompt: 'Compare listings' };
  assert.equal((await post('/api/comparison', research)).status, 401);
  assert.equal((await post('/api/comparison', research, { ...first, Origin: 'https://example.net' })).status, 403);
  assert.equal((await post('/api/comparison', research, first)).status, 404);
  const writes = await Promise.all(Array.from({ length: 30 }, () => post('/api/events', event, first)));
  assert(writes.every((response) => response.status === 204));
  assert.equal((await post('/api/comparison', research, first)).status, 404, 'the disabled route bypasses the write limit');
  clock.time += 15_001;
  const limited = await post('/api/offers/check', { cardId: scarlett }, first);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '45');
  assert.deepEqual(JSON.parse(limited.body), { mode: 'fixture', error: 'too_many_requests', retryAfterSeconds: 45 });
  assert.deepEqual(lookups, []);
  assert.equal((await post('/api/events', event, second)).status, 204);
  clock.time = start + 60_000;
  assert.equal((await post('/api/events', event, first)).status, 204);
});

test('C2 a zero pilot feedback ceiling issues no feedback tokens for a live offer', async (t) => {
  const { admit, post } = await startPilot(t, {
    mode: 'live', pilot: { operatorToken, grantLimit: 1, feedbackEnabled: false },
  });
  const check = await post('/api/offers/check', { cardId: scarlett }, { Cookie: await admit() });
  assert.equal(check.status, 200);
  const offers = JSON.parse(check.body).offers;
  assert.equal(offers[0].title, expectedCheckout.offers[0].title);
  assert.deepEqual(offers.map((offer: { feedbackToken: unknown }) => offer.feedbackToken), [null, null]);
});

test('C2 a locally exhausted feedback receipt returns 429, suppresses replay, and leaves confirmed counts unchanged', async (t) => {
  let reports = 0;
  const deals: Deals = {
    async lookup() { return expectedCheckout; },
    async report() {
      reports++;
      throw new DealsError(429, 'pilot_budget_exhausted');
    },
  };
  const { admit, get, post } = await startPilot(t, { mode: 'live', deals });
  const access = await admit();
  const page = await get(cardPath, { Cookie: access });
  const reader = page.headers['set-cookie']![0].split(';', 1)[0];
  const headers = { Cookie: `${access}; ${reader}` };
  const lookup = await post('/api/offers/check', { cardId: scarlett }, headers);
  assert.equal(lookup.status, 200);
  const { feedbackToken } = JSON.parse(lookup.body).offers[0];
  assert.equal(typeof feedbackToken, 'string');
  for (let attempt = 0; attempt < 2; attempt++) {
    const receipt = await post('/api/outcomes', { feedbackToken, outcome: 'worked' }, headers);
    assert.equal(receipt.status, 429);
    assert.equal(receipt.headers['retry-after'], undefined);
    assert.deepEqual(JSON.parse(receipt.body), { status: 'not_sent' });
  }
  assert.equal(reports, 1);
  const metrics = await get('/api/metrics', { Authorization: `Bearer ${operatorToken}` });
  assert.deepEqual(JSON.parse(metrics.body).cards, { [scarlett]: { check: 1 } });
});

test('HTTPS example preview accepts only its assigned host and origin and hides metrics', async t => {
  const { deals } = recordCalls('fixture');
  const options = { mode: 'fixture' as const, deals, fixturePreviewHost: host };
  assert.throws(() => createApp({ ...options, mode: 'live' }));
  assert.throws(() => createApp({ ...options, hosted: { host, token } }));
  const app = await startApp(t, options);
  assert.equal((await app.raw('/health', { headers: { Host: 'other.example' } })).status, 403);
  assert.equal((await app.raw('/api/metrics', { headers: { Host: host } })).status, 404);
  const body = JSON.stringify({ cardId: scarlett });
  for (const [source, status] of [[origin, 200], ['https://other.example', 403]] as const) {
    const res = await app.raw('/api/offers/check', {
      method: 'POST', headers: { Host: host, Origin: source, 'Content-Type': 'application/json' }, body,
    });
    assert.equal(res.status, status);
  }
});

test('pilot comparison keeps the requested card through admission and makes no provider calls', async t => {
  const pilot = await startPilot(t);
  const path = cardPath + '/compare';
  const gate = await pilot.get(path);
  assert.equal(gate.status, 401);
  assert.ok(gate.body.includes(`value="${path}"`));
  const grant = await pilot.enter(token, path);
  assert.equal(grant.status, 303);
  assert.equal(grant.headers.location, path);
  const headers = { Cookie: grant.headers['set-cookie']![0].split(';')[0] };
  const page = await pilot.get(path, headers);
  assert.equal(page.status, 200);
  assert.match(page.body, /Compare buying options for Focusrite Scarlett 2i2/);
  assert.equal((await pilot.get('/cards/missing/compare', headers)).status, 404);
  assert.deepEqual(pilot.lookups, []);
});

const pilotEnv = { PUBLIC_HOST: host, ACCESS_TOKEN: token, PILOT_MODE: '1', PILOT_OPERATOR_TOKEN: operatorToken };
const providerKey = 'synthetic-provider-key-0123456789';

async function freePort() {
  const probe = createNetServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// Runs src/server.ts as the pilot runs it, configured only through the environment.
async function startServer(t: TestContext, env: Record<string, string>) {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.ts'], { env: { PATH: process.env.PATH, PORT: String(port), ...env } });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, 'exit');
  });
  let output = '';
  await new Promise<void>((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      if (output.includes('Listening')) resolve();
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
    child.once('exit', (code) => reject(new Error(`the server exited with ${code}: ${output}`)));
  });
  const request = (path: string, { method = 'GET', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    rawRequest(port, path, { method, body, headers: { Host: host, ...headers } });
  const enter = (passphrase = token) => request('/pilot/access', {
    method: 'POST', body: new URLSearchParams({ passphrase, returnTo: cardPath }).toString(),
    headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  return { request, enter };
}

test('C1 the server started with PILOT_MODE=1 asks for the passphrase and applies the pilot settings', { timeout: 20_000 }, async (t) => {
  const { request, enter } = await startServer(t, { ...pilotEnv, PILOT_GRANT_LIMIT: '1' });
  for (const path of [cardPath, `${cardPath}?access=${token}`]) {
    const page = await request(path);
    assert.equal(page.status, 401, path);
    assert.match(page.body, /<form method="post" action="\/pilot\/access">/);
    assert.equal(page.headers['set-cookie'], undefined);
  }
  assert.equal((await enter('incorrect passphrase')).status, 401);
  const entry = await enter();
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.location, cardPath);
  assert.match(entry.headers['set-cookie']![0], /; SameSite=Lax$/);
  const cookie = entry.headers['set-cookie']![0].split(';', 1)[0];
  const card = await request(cardPath, { headers: { Cookie: cookie } });
  assert.equal(card.status, 200);
  assert.match(card.body, /data-pilot="true"/);
  assert.equal((await request('/api/metrics', { headers: { Authorization: `Bearer ${operatorToken}` } })).status, 200);
  assert.equal((await enter()).status, 503, 'PILOT_GRANT_LIMIT reaches the app');
});

test('C2 the server gives the live adapter the pilot request ceiling, so a zero allowance sends nothing', { timeout: 20_000 }, async (t) => {
  // Outbound requests from the server process go to this local proxy, which only counts them.
  let outbound = 0;
  const trap = createNetServer((socket) => { outbound++; socket.destroy(); }).listen(0, '127.0.0.1');
  await once(trap, 'listening');
  t.after(() => new Promise((resolve) => trap.close(resolve)));
  const proxy = `http://127.0.0.1:${(trap.address() as AddressInfo).port}`;
  const { request, enter } = await startServer(t, {
    ...pilotEnv, DEALS_MODE: 'live', AXIOMS_API_KEY: providerKey, PILOT_REQUEST_LIMIT: '0',
    NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxy, HTTP_PROXY: proxy,
  });
  const cookie = (await enter()).headers['set-cookie']![0].split(';', 1)[0];
  const check = await request('/api/offers/check', {
    method: 'POST', body: JSON.stringify({ cardId: scarlett }),
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
  });
  assert.equal(check.status, 429);
  assert.deepEqual(JSON.parse(check.body), { mode: 'live', error: 'pilot_budget_exhausted' });
  const metrics = await request('/api/metrics', { headers: { Authorization: `Bearer ${operatorToken}` } });
  assert.deepEqual(JSON.parse(metrics.body).pilotBudget, { limit: 0, dispatched: 0, remaining: 0, feedbackLimit: 0, feedbackDispatched: 0 });
  assert.equal(outbound, 0);
});

test('C1 the server refuses to start a pilot or Vercel run it cannot keep safe', { timeout: 20_000 }, async () => {
  const preview = { VERCEL: '1', VERCEL_URL: 'preview.example' };
  const cases: [Record<string, string>, RegExp][] = [
    [{ PILOT_MODE: 'yes' }, /PILOT_MODE must be 0 or 1/],
    [{ PILOT_MODE: '1', PILOT_OPERATOR_TOKEN: operatorToken }, /Pilot mode requires PUBLIC_HOST and ACCESS_TOKEN/],
    [{ ...pilotEnv, PILOT_OPERATOR_TOKEN: token }, /PILOT_OPERATOR_TOKEN must be distinct/],
    [{ ...pilotEnv, DEALS_MODE: 'live' }, /Live pilot requires a separate AXIOMS_API_KEY/],
    [{ ...pilotEnv, DEALS_MODE: 'live', AXIOMS_API_KEY: providerKey }, /PILOT_REQUEST_LIMIT/],
    [{ ...preview, DEALS_MODE: 'live', AXIOMS_API_KEY: providerKey }, /fixture preview only/],
    [{ ...preview, PUBLIC_HOST: host, ACCESS_TOKEN: token }, /fixture preview only/],
    [{ ...preview, ...pilotEnv }, /fixture preview only/],
    [{ VERCEL: '1', VERCEL_URL: 'https://preview.example' }, /isolated HTTPS fixture host/],
  ];
  await Promise.all(cases.map(([env, message]) => new Promise<void>((resolve, reject) => {
    execFile(process.execPath, ['src/server.ts'], { env: { PATH: process.env.PATH, PORT: '1', ...env }, timeout: 15_000 }, (error, stdout, stderr) => {
      try {
        assert(error, `${JSON.stringify(Object.keys(env))} must not start`);
        assert.match(stderr, message);
        assert.doesNotMatch(stdout, /Listening/);
        for (const secret of [token, operatorToken, providerKey]) assert(!(stdout + stderr).includes(secret), 'no secret is printed');
        resolve();
      } catch (failure) {
        reject(failure);
      }
    });
  })));
});

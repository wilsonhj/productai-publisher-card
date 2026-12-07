import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { TestContext } from 'node:test';
import { createApp } from '../../src/app.ts';
import { cards as shippedCards } from '../../src/cards.ts';

export async function startApp(t: TestContext, options: Parameters<typeof createApp>[0]) {
  // Tests that do not name a catalog get the first shipped card alone, so they do not depend on how many cards ship.
  const server = createApp({ cards: [shippedCards[0]], ...options });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const request = (path: string, init?: RequestInit) => fetch(`${origin}${path}`, init);

  async function visit() {
    const response = await request('/');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/i);
    const cookie = response.headers.get('set-cookie');
    assert(cookie, 'opening the reader must set a session cookie');
    assert.match(cookie, /;\s*HttpOnly(?:;|$)/i);
    assert.match(cookie, /;\s*SameSite=(?:Strict|Lax)(?:;|$)/i);
    return { cookie: cookie.split(';', 1)[0], html: await response.text() };
  }

  function post(path: string, body: unknown, cookie?: string) {
    const headers = new Headers({ Origin: origin, 'Content-Type': 'application/json' });
    if (cookie) headers.set('Cookie', cookie);
    return request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  }

  const raw = (path: string, init?: RawInit) => rawRequest(address.port, path, init);

  return { origin, port: address.port, request, visit, post, raw };
}

type RawInit = { method?: string; headers?: Record<string, string>; body?: string };

// Sends a request to a local port with any Host header, which fetch does not allow.
export function rawRequest(port: number, path: string, { method = 'GET', headers = {}, body }: RawInit = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

export const scarlett = 'scarlett-2i2';
export const secondCard = {
  id: 'example-speaker',
  productName: 'Example Speaker',
  claim: 'An illustrative second recommendation.',
  sourceUrl: 'https://example.com/speaker',
  retailerUrl: 'https://example.net/speaker',
  merchant: 'example.net',
};

export async function readJson(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

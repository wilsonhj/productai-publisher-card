import { AsyncLocalStorage } from 'node:async_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, ErrorCode, ListToolsResultSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { DealsError } from '../contract.ts';
import type { StoreCheck } from '../contract.ts';
import type { PilotBudget } from './budget.ts';
import { decodeResult, mapCheckout, mapVerification, projectCheckout, refusal, refusalError, retryDelay, verifyReceipt } from './result.ts';
import type { MerchantDeals } from './result.ts';

const endpoint = new URL('https://mcp.axioms.ai/mcp/deals');
const lookupTool = 'axioms_resolve_checkout';
const reportTool = 'report_code_outcome';
// Optional: called only when discovery saw it. Its answer never decides the checkout answer.
const verificationTool = 'get_merchant_verification';
// Without a provider delay, 30 seconds stops a burst of checks from spending the allowance on a
// throttled provider, yet a reader who waits a moment before checking again still reaches it.
const defaultRateHoldSeconds = 30;
type Session = { client: Client; transport: StreamableHTTPClientTransport; tools: Set<string> };

export function createLiveDeals(
  apiKey: string | undefined,
  { fetch: fetchProvider = globalThis.fetch, timeoutMs = 10_000, budget, now = Date.now }:
    { fetch?: typeof fetch; timeoutMs?: number; budget?: PilotBudget; now?: () => number } = {},
): MerchantDeals {
  const credential = apiKey?.trim();
  // After the provider rate-limits a lookup, no lookup is sent before this time.
  let lookupsHeldUntil = 0;
  const deadlines = new AsyncLocalStorage<AbortSignal>();
  const feedbackDispatch = new AsyncLocalStorage<() => void>();
  let connection: Promise<Session> | undefined;
  let closed = false;

  // SDK request cancellation and the HTTP request need the same deadline. The
  // transport's own signal also aborts all HTTP requests when its session closes.
  // The timer starts inside the deadline's context, so the cancellation notice
  // the SDK sends from its abort handler sees the expired deadline and is never
  // dispatched: a timed-out tool call spends nothing further. An open abandoned after the
  // session is negotiated still sends its one DELETE, under releaseSession's own deadline.
  async function withDeadline<T>(milliseconds: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await deadlines.run(controller.signal, () => {
        timer = setTimeout(() => controller.abort(), milliseconds);
        return run(controller.signal);
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
      if (signal.aborted) abort();
    });
  }

  async function releaseSession({ client, transport }: Omit<Session, 'tools'>): Promise<void> {
    try {
      if (transport.sessionId) {
        await withDeadline(1000, signal => untilAborted(transport.terminateSession(), signal));
      }
    } catch {
      // Release local resources even if the remote session can't be terminated.
    } finally {
      await client.close().catch(() => {});
    }
  }

  async function openSession(signal: AbortSignal): Promise<Session> {
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: `Bearer ${credential}` } },
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 },
      fetch: async (url, init) => {
        const deadline = deadlines.getStore();
        // Every request must run under a deadline. One made outside any is refused unsent.
        if (!deadline) throw new DealsError(504, 'unavailable');
        const requestSignal = AbortSignal.any(init?.signal ? [deadline, init.signal] : [deadline]);
        requestSignal.throwIfAborted();
        // Attribute the outcome POST to its reservation. Other SDK requests
        // in this context, such as cancellation, use only the general limit.
        const markDispatched = feedbackDispatch.getStore();
        const message = markDispatched && init?.method === 'POST' && typeof init.body === 'string'
          ? JSON.parse(init.body) : undefined;
        budget?.dispatch();
        if (message?.method === 'tools/call' && message.params?.name === reportTool) markDispatched?.();
        const response = await fetchProvider(url, { ...init, signal: requestSignal, redirect: 'error' });
        if (response.ok || (response.status === 405 && init?.method !== 'POST')) return response;
        void response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) throw new DealsError(403, 'access');
        if (response.status === 429) {
          throw new DealsError(429, 'rate_limited', retryDelay(response.headers.get('retry-after')));
        }
        if (response.status === 408 || response.status === 504) throw new DealsError(504, 'unavailable');
        if (response.status === 404 && init?.method === 'POST') throw new StreamableHTTPError(404, 'Session unavailable');
        throw new DealsError(502, 'unavailable');
      },
    });
    const client = new Client({ name: 'productai-commerce', version: '0.1.0' });
    try {
      await client.connect(transport, { signal });
      if (!transport.sessionId) throw new DealsError(502, 'unavailable');
      const tools = new Set<string>();
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await client.request({ method: 'tools/list', params: cursor ? { cursor } : undefined },
          ListToolsResultSchema, { signal });
        for (const tool of page.tools) tools.add(tool.name);
        if (tools.has(lookupTool) && tools.has(reportTool)) return { client, transport, tools };
        cursor = page.nextCursor;
        if (cursor && seenCursors.has(cursor)) throw new DealsError(502, 'unavailable');
        if (cursor) seenCursors.add(cursor);
      } while (cursor);
      throw new DealsError(403, 'access');
    } catch (error) {
      // Use a separate deadline so an abandoned discovery can still send DELETE.
      // Return the discovery failure even if cleanup is slow or fails.
      void releaseSession({ client, transport });
      throw error;
    }
  }

  // The session is shared, so it opens under its own signal rather than the
  // deadline of whichever call started it: the SDK keeps using that signal (and
  // the deadline store) for requests it makes later, such as the standing GET
  // stream. Each call waits for the open only until its own deadline, and the
  // open is abandoned once no call is waiting for it.
  type Open = { controller: AbortController; waiters: number; session?: Promise<Session> };
  let opening: Open | undefined;

  function startOpen(): Promise<Session> {
    const open: Open = { controller: new AbortController(), waiters: 0 };
    opening = open;
    open.session = deadlines.run(open.controller.signal, openSession, open.controller.signal).finally(() => {
      if (opening === open) opening = undefined;
    }).catch(error => {
      if (connection === open.session) connection = undefined;
      throw error;
    });
    return open.session;
  }

  // A call that does not keep the open alive (track = false) still waits through this same
  // function, so calls resume in the order they started and their requests go out in that order.
  async function waitForSession(session: Promise<Session>, signal: AbortSignal, track = true): Promise<Session> {
    const open = track ? opening : undefined;
    if (open) open.waiters++;
    try {
      return await untilAborted(session, signal);
    } finally {
      if (open && --open.waiters === 0 && opening === open) {
        // Detach the abandoned open before aborting it, so any call made from
        // here on, even one made while the abort is handled, opens afresh.
        opening = undefined;
        if (connection === open.session) connection = undefined;
        open.controller.abort();
      }
    }
  }

  // An optional tool that discovery did not list is never called: the call fails before any request.
  // The caller starts the required call first, so `connection` is set when an optional call starts.
  async function call(name: string, args: Record<string, unknown>, markFeedbackDispatched?: () => void,
    optional = false, deadline?: AbortSignal) {
    if (!credential) throw new DealsError(403, 'access');
    const attempt = async (signal: AbortSignal) => {
      if (closed) throw new DealsError(502, 'unavailable');
      // An optional call rides on the session a required call already opened or is opening.
      // It neither opens one nor keeps an open alive: when the required call gives up, so does it.
      const session = optional ? connection : connection ??= startOpen();
      try {
        if (!session) throw new DealsError(502, 'unavailable');
        const { client, tools } = await waitForSession(session, signal, !optional);
        signal.throwIfAborted();
        if (closed) throw new DealsError(502, 'unavailable');
        if (optional && !tools.has(name)) throw new DealsError(502, 'unavailable');
        // Validate the application payload locally, including the documented
        // JSON-text fallback when structuredContent is absent.
        const request = () => client.request({ method: 'tools/call', params: { name, arguments: args } },
          CallToolResultSchema, { signal });
        const result = await (markFeedbackDispatched ? feedbackDispatch.run(markFeedbackDispatched, request) : request());
        return { payload: decodeResult(result), isError: result.isError === true };
      } catch (error) {
        if (signal.aborted) {
          throw new DealsError(504, 'unavailable');
        }
        if (error instanceof DealsError) throw error;
        if (error instanceof McpError) {
          const detail = refusal(error.data) ?? refusal(error.message);
          if (name === lookupTool && detail?.reason === 'merchant_not_found') {
            return { payload: detail, isError: true };
          }
          if (detail) throw refusalError(detail);
          // The provider also uses the SDK's timeout code for named access refusals.
          if (error.code === ErrorCode.RequestTimeout && error.message.endsWith(': Request timed out')) {
            throw new DealsError(504, 'unavailable');
          }
        }
        if (error instanceof StreamableHTTPError && error.code === 404 && connection === session) {
          connection = undefined;
          const expired = await session!.catch(() => undefined);
          await expired?.client.close().catch(() => {});
        }
        throw new DealsError(502, 'unavailable');
      }
    };
    return deadline ? attempt(deadline) : withDeadline(timeoutMs, attempt);
  }

  // Fails soft: a refusal, a pilot budget refusal, a timeout or a malformed record is null.
  async function verifyStore(merchant: string): Promise<StoreCheck | null> {
    try {
      const result = await call(verificationTool, { merchant }, undefined, true);
      return mapVerification(merchant, result.payload, result.isError);
    } catch {
      return null;
    }
  }

  async function lookupMerchant(merchant: string) {
    const held = lookupsHeldUntil - now();
    if (held > 0) throw new DealsError(429, 'rate_limited', Math.ceil(held / 1000));
    // Both run on the same session under their own deadlines, so the store check can delay
    // the answer only up to the checkout's own deadline. The checkout call is started first,
    // so its request goes out first. A checkout failure is reported at once.
    const checkout = call(lookupTool, { merchant, limit: 3 });
    const store = verifyStore(merchant);
    let answer;
    try {
      // The provider reports a rate limit either as an HTTP 429 or as a refusal inside the tool
      // result, which mapCheckout raises. Both start the hold.
      const result = await checkout;
      answer = mapCheckout(merchant, result.payload, result.isError);
    } catch (error) {
      if (error instanceof DealsError && error.code === 'rate_limited') {
        // Lookups for other stores can be in flight together and answer in any order. The hold
        // keeps the longest delay the provider asked for and ends by time alone: neither a later
        // success nor a later, shorter delay may end it early.
        lookupsHeldUntil = Math.max(lookupsHeldUntil, now() + 1000 * (error.retryAfterSeconds ?? defaultRateHoldSeconds));
      }
      throw error;
    }
    return { ...answer, store: await store };
  }

  return {
    lookupMerchant,
    async lookup(card) { return projectCheckout(card, await lookupMerchant(card.merchant)); },
    async report(merchant, codeRef, outcome) {
      async function submit(markDispatched?: () => void, deadline?: AbortSignal) {
        const { payload: receipt, isError } = await call(reportTool, { merchant, code_ref: codeRef, outcome },
          markDispatched, false, deadline);
        if (isError) throw refusalError(refusal(receipt));
        verifyReceipt(receipt, merchant, codeRef, outcome);
      }
      // One deadline covers both any wait for a feedback place and the outcome call.
      return budget
        ? withDeadline(timeoutMs, deadline => budget.withFeedback(mark => submit(mark, deadline), deadline))
        : submit();
    },
    async close() {
      closed = true;
      const pending = connection;
      connection = undefined;
      const session = await pending?.catch(() => undefined);
      if (session) await releaseSession(session);
    },
  };
}

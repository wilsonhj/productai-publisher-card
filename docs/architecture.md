# Architecture

The publisher card serves a sourced recommendation, a store-savings check and a buying-options worksheet. One Node process serves HTML and browser scripts, applies the access profile and handles provider calls. Node 24 runs the TypeScript directly, and server state lives in memory until restart.

Read the [API reference](api.md) for routes and responses, the [configuration guide](configuration.md) for settings, the [deployment guide](deployment.md) for setup and the [product rules](product-rules.md) for shopper-facing guarantees.

## Shopper flows

Opening either page serves HTML and browser assets without contacting the provider. **Check store savings** sends the card ID to the server, which resolves the merchant and returns a store-level answer. **Compare buying options** opens a worksheet that calculates totals entirely in the browser.

```mermaid
flowchart LR
    card["Recommendation"]
    card -->|"Check store savings"| check["POST /api/offers/check"]
    check --> adapter["Deals adapter"]
    adapter --> fixture["Example answer"]
    adapter --> live["SimplyCodes over MCP"]
    card -->|"Compare buying options"| compare["GET /cards/:id/compare"]
    compare --> worksheet["Browser quote ranking"]
```

| Follow the flow | Source |
|---|---|
| Serve the recommendation and worksheet through shared route and access handling | [HTTP app](../src/app.ts), [page templates](../src/reader/page.ts) |
| Check savings using the fixture adapter or the live adapter, with answer reuse when enabled | [Server wiring](../src/server.ts), [cache](../src/deals/cache.ts), [live MCP adapter](../src/deals/live.ts) |
| Rank confirmed checkout quotes for the selected coverage | [Worksheet script](../src/reader/compare.js), [comparison tests](../test/compare.test.ts) |

The server defaults to labelled example data in `DEALS_MODE=fixture`. Set `DEALS_MODE=live` to use SimplyCodes. The [access profile](#access-profiles) controls who can open the pages and call their routes.

## Module map

| File | Responsibility | Depends on |
|---|---|---|
| [`../src/server.ts`](../src/server.ts) | Entry point. Reads environment variables, refuses bad settings, builds the adapter chain, picks the listen address, starts the server, closes it on `SIGINT` or `SIGTERM`. | `app.ts`, `pilot.ts`, `metrics.ts`, `deals/cache.ts`, `deals/fixture.ts`, `deals/live.ts` |
| [`../src/app.ts`](../src/app.ts) | `createApp`: the HTTP server. Host check, method check, access gate, routing, body parsing, the three POST handlers, error mapping and the request log line. Also renders the access and passphrase pages. | `node:http`, `node:crypto`, `node:fs`, `cards.ts`, `contract.ts`, `feedback.ts`, `metrics.ts`, `reader/page.ts`. Reads the browser assets once at load. |
| [`../src/contract.ts`](../src/contract.ts) | Shared types (`Card`, `Offer`, `Deal`, `Lookup`, `ProviderLookup`, `Deals`, `Outcome`, `SourceMode`) and the `DealsError` class. | Nothing |
| [`../src/cards.ts`](../src/cards.ts) | The catalog: the cards the server can show. Two cards ship, both for the same store. | `contract.ts` (types) |
| [`../src/feedback.ts`](../src/feedback.ts) | `Feedback`: issues feedback tokens, binds them to a reader session, and makes sure each token leads to at most one provider write. | `node:crypto`, `contract.ts` |
| [`../src/metrics.ts`](../src/metrics.ts) | `Metrics`: counts per card and event. Exports the list of click event names. | Nothing |
| [`../src/pilot.ts`](../src/pilot.ts) | `pilotSettings`: validates the pilot environment variables and builds the pilot options and the request budget. | `deals/budget.ts`, types from `app.ts` and `contract.ts` |
| [`../src/deals/fixture.ts`](../src/deals/fixture.ts) | The fixture adapter. Returns one fixed example answer. Its `report` always throws. | `contract.ts` (types) |
| [`../src/deals/live.ts`](../src/deals/live.ts) | The live adapter. An MCP client over Streamable HTTP: one shared session, a deadline per call, HTTP status mapping, budget counting. | `node:async_hooks`, `@modelcontextprotocol/sdk`, `contract.ts`, `deals/result.ts`, `deals/budget.ts` (type) |
| [`../src/deals/result.ts`](../src/deals/result.ts) | Decodes and validates provider results. Maps the checkout envelope to a lookup, maps refusals to errors, validates link destinations, projects links per card, verifies report receipts. | `contract.ts`, SDK types only |
| [`../src/deals/cache.ts`](../src/deals/cache.ts) | `cachedDeals`: wraps an adapter. Reuses the last answer per store, shares in-flight calls, stamps `checkedAt`, marks `reused`. | `deals/result.ts`, `contract.ts` (types) |
| [`../src/deals/budget.ts`](../src/deals/budget.ts) | `PilotBudget`: counts outbound provider requests and feedback reports against fixed limits. | `contract.ts` |
| [`../src/reader/page.ts`](../src/reader/page.ts) | Server-side HTML for the card page, the card index and the buying-options worksheet. | `reader/client.js` (`escapeHtml`), `contract.ts` (types) |
| [`../src/reader/client.js`](../src/reader/client.js) | The browser script. Runs the check, renders the answer, sends feedback and click events. Also imported by the server and the tests for `escapeHtml` and the render functions. It touches the DOM only when `document` exists. | Browser APIs only |
| [`../src/reader/compare.js`](../src/reader/compare.js) | Reads worksheet inputs, ranks eligible quotes in integer cents, shows missing evidence and records retailer-link clicks. | `reader/client.js` (`onFollow`, `sendClick`) |
| [`../src/reader/style.css`](../src/reader/style.css) | The stylesheet for the card, index and worksheet, with light and dark themes. | Nothing |

The only runtime dependency in `package.json` is `@modelcontextprotocol/sdk`.

## Request lifecycle

### Local buying-options research

The comparison page adds a separate explicit `POST /api/comparison` when enabled on a loopback listener. The route uses the same host, origin, method and JSON checks as the existing card actions. It resolves the product from the server catalog. The server-side research adapter uses fixed Serper endpoints and returns bounded listing and retailer-evidence fields. The optional local Claude advisor selects from those listing IDs and validated reasons. It can fail independently of the research response.

The fixture mode calls neither Serper nor Claude. A live action runs up to two Shopping queries and one published-policy search across up to three eligible retailers. Live research is disabled in the hosted and preview profiles, limited to one concurrent action and 20 actions per server start. Neither the input nor provider payload is logged. The manual worksheet continues to compute shopper-entered checkout totals in the browser. [Comparison validation guide](comparison-validation.md)

### The pipeline

Every request passes the same checks in the same order. The order below is the order in `createApp` in [`../src/app.ts`](../src/app.ts).

| Step | Check | Applies to | Result when it stops the request |
|---|---|---|---|
| 1 | **Host.** The `Host` header must be the allowed host for the profile. | All requests | `403` JSON `invalid_request`. This response is sent before step 2, so it carries no security headers. |
| 2 | **Response headers.** Sets `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. Adds `Strict-Transport-Security: max-age=31536000` in the hosted and pilot profiles. | All requests that pass step 1 | Does not stop a request. |
| 3 | **Method.** In a pilot, a `GET` or `HEAD` to `/pilot/access` is answered first: `303` to `/` with `Cache-Control: no-store`. The API POST routes, and `/pilot/access` in a pilot, otherwise accept only `POST`. Every other path accepts only `GET` and `HEAD`. | All | `405` with an `Allow` header. JSON `invalid_request` for a POST route, the text `Method not allowed` otherwise. |
| 4 | **Health.** `/health` answers here. | `/health` | `200 {"status":"ok"}`. Never gated. |
| 5 | **Pilot entry.** `POST /pilot/access` is handled here. A correct passphrase from a browser that already holds a valid grant keeps that grant and uses no place under `PILOT_GRANT_LIMIT`. | Pilot only | See [API: `POST /pilot/access`](api.md#post-pilotaccess). |
| 6 | **Pilot metrics.** `/api/metrics` needs the operator bearer. | Pilot only | `401` JSON `access`, or `200` with the counts. |
| 7 | **Gate.** First the access link exchange (hosted only), then the grant cookie check. | Hosted and pilot | `303` with a new grant, or `401`. See [Access profiles](#access-profiles). |
| 8 | **Metrics.** `/api/metrics` answers here. | Local, hosted, fixture preview | `200` with the counts. `404` with an empty body in the Vercel preview. |
| 9 | **Page or asset.** A card, index or worksheet page sets the reader cookie if the request has none, then returns HTML. `/style.css`, `/client.js` and `/compare.js` return the requested asset. | `GET`, `HEAD` | `200`, or `404` with the text `Not found`. |
| 10 | **Origin.** The `Origin` header must equal the expected origin exactly. A missing header fails. | `POST` | `403` JSON `invalid_request`. |
| 11 | **Write limit.** At most 30 accepted POSTs per grant in any 60 seconds, across store checks, outcomes and events. | Pilot only | `429` JSON `too_many_requests` with `Retry-After`. |
| 12 | **Body.** `Content-Type` must be `application/json`. The body must be at most 4096 bytes and parse as a JSON object. | `POST` | `415`, `413` or `400` JSON `invalid_request`. |
| 13 | **Handler.** `checkOffers`, `researchOptions`, `recordOutcome` or `countClick`. Each first checks that the object has exactly the expected keys and types. | `POST` | `400` or `404` JSON `invalid_request`, or the handler's own response. |
| 14 | **Error mapping.** Anything thrown is mapped to a fixed code. | All | `InputError` becomes `invalid_request` with its status. `DealsError` becomes its own code and status, with `Retry-After` when it carries a delay. Anything else becomes `502 unavailable`. |

Notes on the order:

- When research is disabled, a comparison POST that passes step 10 returns `404` before the pilot write limit or body checks.
- The host check runs first, so a request with the wrong `Host` learns nothing else, not even `/health`.
- The method check runs before the gate. A `GET` to a POST route answers `405` even without a grant.
- In a pilot, step 6 runs before the gate. The operator reads metrics with the bearer alone and needs no cookie.
- The write limit runs before body parsing. A request with a bad body still uses one of the 30 slots. A request refused with `429` does not.
- `HEAD` follows the same path as `GET`. Node sends the headers without the body. A `HEAD` to a page still sets the reader cookie.

### A page view

1. The browser sends `GET /` or `GET /cards/<id>`.
2. Steps 1 to 4 pass. Steps 5 and 6 do not apply to this path.
3. Step 7 applies in the hosted and pilot profiles. Without a valid grant the visitor gets the `401` access page or the passphrase form, and nothing about the card.
4. Step 9 finds the page. `/` is the single card when the catalog holds one card, and the index when it holds several. `/cards/<id>` is looked up in the catalog after URL-decoding the id.
5. If the request has no `reader` cookie the server creates a random UUID and sets it. The server does not store reader ids.
6. The server returns the HTML with `Cache-Control: no-store`. The card page links `/style.css` and `/client.js`. The index links the stylesheet only.
7. In the browser, `client.js` enables the "Check store savings" button. The button is rendered `disabled`, and a `<noscript>` note covers browsers without JavaScript.

No provider call is made. The page shows the recommendation, the source link and the retailer link without one.

### A buying-options comparison

1. **Compare buying options** opens `/cards/<id>/compare`. The app resolves the same catalog entry and renders the worksheet with the product name and retailer link. [Routing](../src/app.ts), [worksheet template](../src/reader/page.ts)
2. The browser starts with two quote rows. The shopper enters the seller, checkout total in USD and their assessment of the offer. **Include extra protection** reveals a plan-quote field and makes that amount part of the comparison. [Worksheet script](../src/reader/compare.js)
3. **Compare quotes** runs locally and ranks confirmed, complete entries in integer cents. It reports the lowest total, a tie or a single confirmed total, and explains why other entries could not be ranked. Quotes stay on the current page. Following the retailer link sends only the card ID and `retailer_click` event. [Worksheet script](../src/reader/compare.js), [click handling](../src/reader/client.js)

The worksheet and the Codex skill have separate calculators. Use the browser walkthrough for the worksheet and the purchase-decision guide for the skill's research and quote workflow. [Browser walkthrough](testing-and-validation.md#46-buying-options-worksheet), [purchase-decision guide](purchase-decisions.md)

### A store check

1. The shopper selects "Check store savings". `client.js` sends `POST /api/offers/check` with `{"cardId": "<id>"}`.
2. Steps 1 to 3, 7 and 10 to 12 apply.
3. `checkOffers` requires exactly one key, `cardId`, with a string value (`400` otherwise) and a card with that id (`404` otherwise). The browser never names the store. The server takes the merchant from the catalog.
4. The server reads the reader session, creating the cookie if the request has none. It counts one `check` for the card. This happens before the lookup, so a check that the provider fails is still counted.
5. The server calls `deals.lookup(card)`. See [The Deals adapter](#the-deals-adapter).
6. If the result's `mode` differs from the server's mode the server answers `502 unavailable`.
7. For each offer the server removes the provider's code reference. It replaces it with a feedback token when feedback is allowed, and with `null` otherwise. See [Feedback tokens](#feedback-tokens).
8. The server answers `200` with the `Lookup` object. `checkedAt` is the time the adapter chain recorded, or the current time if it recorded none.
9. `client.js` renders the answer. It refuses a response whose `mode` differs from the page's `data-mode`.

A sequence diagram of the live case is under [A live store check](#a-live-store-check).

### An outcome report

1. The shopper opens "Share checkout outcome" under an offer, picks one of four outcomes and selects "Send feedback". `client.js` sends `POST /api/outcomes` with `{"feedbackToken": "<token>", "outcome": "<outcome>"}`.
2. Steps 1 to 3, 7 and 10 to 12 apply.
3. `recordOutcome` requires exactly the two keys, a string token and one of the four outcome values (`400` otherwise).
4. `Feedback.submit` checks the token against the request's `reader` cookie and the clock. It then makes at most one provider write for the token. See [Feedback tokens](#feedback-tokens).
5. The receipt status is mapped to an HTTP status: `recorded` 200, `access` 403, `unavailable` 404, `conflict` 409, `not_sent` 429, `unknown` 502. The body is `{"status": "<status>"}`.
6. If this call recorded the outcome, the server counts one `feedback` for the card. A replayed receipt is not counted again.

This route does not create a reader cookie. A request without the cookie that issued the token gets `404`.

### A click event

1. The shopper follows a link that carries a `data-event` attribute: the retailer link, an offer link, a code-free deal link or the store offers link. A middle click counts too.
2. `client.js` calls `navigator.sendBeacon('/api/events', ...)` with `{"cardId": "<id>", "event": "<event>"}` as `application/json`. It does not wait for the answer and never blocks the navigation.
3. Steps 1 to 3, 7 and 10 to 12 apply.
4. `countClick` requires exactly the two keys, a string `cardId` and one of the four click event names (`400` otherwise) and a known card (`404` otherwise).
5. The server adds one to the count for that card and event and answers `204` with no body. It sets no cookie.

The browser can report only the four click events. `check`, `cache_reuse` and `feedback` are counted by the server alone, and the events route refuses them.

## The Deals adapter

### The interface

`Deals` in [`../src/contract.ts`](../src/contract.ts) is the only way the server reaches savings data.

| Member | Purpose |
|---|---|
| `lookup(card)` | Returns a `ProviderLookup` for the card's store. This is a `Lookup` whose offers carry the provider's `codeRef` instead of a `feedbackToken`, and whose `checkedAt` is optional. |
| `report(merchant, codeRef, outcome)` | Sends one checkout outcome to the provider. Resolves only when the provider acknowledged it. |
| `close()` | Optional. Releases provider resources at shutdown. |

An adapter signals failure by throwing a `DealsError` with a status, a code (`access`, `rate_limited`, `unavailable` or `pilot_budget_exhausted`) and an optional `retryAfterSeconds`.

`server.ts` builds the chain once at startup:

```text
app.ts  ->  cachedDeals (cache.ts)  ->  fixtureDeals (fixture.ts)        when DEALS_MODE=fixture
                                    ->  createLiveDeals (live.ts)        when DEALS_MODE=live
```

### Layer 1: the fixture adapter

`fixtureDeals` returns the same answer for every card: mode `fixture`, merchant `example.com`, state `offers`, two example offers and one code-free deal, all on `example.com`. No offer has a code reference, so no feedback token is ever issued in fixture mode. `report` throws.

### Layer 2: the live MCP client

`createLiveDeals(apiKey, { fetch, timeoutMs, budget })` talks to one endpoint and two tools. All three names are constants in [`../src/deals/live.ts`](../src/deals/live.ts).

| Item | Value |
|---|---|
| Endpoint | `https://mcp.axioms.ai/mcp/deals` |
| Transport | MCP Streamable HTTP, through `StreamableHTTPClientTransport` from the SDK |
| Lookup tool | `axioms_resolve_checkout` |
| Report tool | `report_code_outcome` |
| Credential | `AXIOMS_API_KEY`, trimmed, sent as `Authorization: Bearer <key>` |
| Client name sent at initialization | `productai-commerce`, version `0.1.0` |

**No key.** If the key is missing or blank, every call fails with `403 access` before any request is sent. Outside a pilot the server still starts in this state.

**Session reuse.** The adapter keeps one MCP session for the whole process. Nothing is sent at startup. The first lookup or report opens the session, and every later call reuses it.

- The open runs under its own abort signal, not under the deadline of the call that started it. A second call that arrives during the open waits for the same open.
- Each waiting call gives up at its own deadline. When the last waiter gives up, the open is aborted and the next call starts a fresh one.
- Opening means: connect, require a session id from the provider (`502 unavailable` without one), then page through `tools/list` until both tools are seen. If the list ends without both tools the call fails with `403 access`. A repeated cursor fails with `502 unavailable`.
- A failed open releases the session it negotiated: one `DELETE`, bounded by one second, then a local close.
- If the provider answers `404` to a POST, the session is treated as lost. That call fails with `502 unavailable` and the next call opens a new session. Nothing is retried.
- `close()` ends the session with one `DELETE`, bounded by one second.

**Timeouts.** Each lookup and each report has one deadline, 10 seconds by default. `server.ts` does not change it. The deadline covers waiting for the session and the tool call itself. When it passes, the HTTP request is aborted and the call fails with `504 unavailable`. No MCP `notifications/cancelled` request follows, so a timed-out tool call sends nothing further. The one exception is a session that is still being opened when the deadline passes: once the provider has issued a session id, the server ends that session with one `DELETE`, under its own one-second deadline, and in a pilot that `DELETE` counts against the allowance. Every outbound request runs under a deadline: one made outside any deadline is refused unsent with `504 unavailable`. In a live pilot, a report's one deadline also covers any wait for a feedback place. The SDK's own reconnection is turned off (`maxRetries: 0`).

**What a cold lookup sends.** On the first check after startup the tests record these requests to the endpoint:

| Order | Request | Carries |
|---|---|---|
| 1 | `POST` `initialize` | Client name and version |
| 2 | `POST` `notifications/initialized` | Nothing else |
| 3 | `GET` standing stream | Opened by the SDK once the provider accepts request 2 with `202`. A `405` answer is accepted. |
| 4 | `POST` `tools/list` | A cursor on later pages |
| 5 | `POST` `tools/call` | `name: axioms_resolve_checkout`, `arguments: { merchant, limit: 3 }` |
| 6 | `POST` `tools/call` | `name: get_merchant_verification`, `arguments: { merchant }`. Sent only when discovery listed the tool, and always after request 5. |

A warm lookup sends requests 5 and 6. Shutdown adds one `DELETE`. The merchant is the card's `merchant` field from the catalog. The lookup sends nothing about the shopper, the card or the product.

The SDK starts request 3 without waiting for it, so it can overlap request 4. The tests do not assert their relative order. The request list rests on tests that run SDK version 1.32.2 against a stub. It has not been confirmed against the live provider in this guide. See [provider access](provider-access.md) for observed costs.

**Every request is sent with `redirect: 'error'`.** A provider redirect fails the call.

**HTTP status mapping.**

| Provider response | Result |
|---|---|
| `2xx` | Passed to the SDK |
| `405` to a non-POST request | Passed to the SDK (the provider offers no standing stream) |
| `401`, `403` | `403 access` |
| `429` | `429 rate_limited`, with the delay from `Retry-After` when it is whole seconds or an HTTP date. On a lookup it also starts the hold described below. |
| `408`, `504` | `504 unavailable` |
| `404` to a POST | Session lost, then `502 unavailable` |
| Anything else | `502 unavailable` |

**Result mapping.** `mapCheckout` in [`../src/deals/result.ts`](../src/deals/result.ts) validates the provider's envelope and fails closed. A result that does not match the expected contract becomes `502 unavailable`. It never becomes a partial answer.

- The envelope must have `contract: "axioms/1"`, `price: null` and `price_status: "no_live_price_source"`.
- The returned merchant domain must be a reviewed spelling of the card's merchant: an optional `http://` or `https://`, an optional `www.`, the domain, an optional single trailing `/`.
- The verdict sets the state: `VERIFIED_OK` gives `offers` or, with no offers, `empty`. `CONFIDENT_NO` gives `scoped_negative` and must name at least one channel. `UNTESTED` gives `untested`. `WITHHELD` gives `withheld`. Any other verdict is refused.
- A merchant the provider does not know gives the state `unresolved`.
- Named access refusals become `403 access`. Named rate refusals become `429 rate_limited`.
- Required offer evidence (test status, code reference shape, dates, store URL) must be well formed or the whole result is refused. Optional display terms (percent, minimum spend, end date) fail soft: a malformed value becomes `null`.
- Code-free deals are read only for the states `offers`, `empty` and `untested`.

`lookup(card)` then calls `projectCheckout`, which applies the per-card link rules described under [Security properties](#security-properties) and keeps at most five deals.

**Hold after a rate limit.** When the provider rate-limits a lookup, as an HTTP `429` or as a named rate refusal in the tool result, `lookupMerchant` holds later lookups until the provider's delay has passed, or for 30 seconds when the provider gave none. A held lookup fails at once with `429 rate_limited` and `retryAfterSeconds` set to the remaining whole seconds. It sends neither the checkout call nor the store check, so it reserves nothing from a pilot budget. The hold keeps the longest delay the provider asked for and ends by time alone: a lookup that was already in flight and then succeeds, or a later rate limit with a shorter delay, does not end it early. The hold is in memory, per process, and covers every store. Reports are not held. Other failures, such as `unavailable` or a timeout, start no hold. A stored answer in the cache is still served during a hold, because it never reaches the live adapter.

**Reports.** `report` calls `report_code_outcome` with `{ merchant, code_ref, outcome }`. The receipt must echo the same merchant, code reference and outcome with `recorded: true`, a valid `received_at` and a `standing_note`. Anything else is `502 unavailable`.

### The store check

`lookupMerchant` starts `axioms_resolve_checkout` and then `get_merchant_verification` on the same session, each under its own deadline started at the same moment. Discovery still requires only the lookup and report tools; the store check tool is called only if discovery saw it. The store check never opens a session and never keeps an opening session alive.

It fails soft. `mapVerification` in [`../src/deals/result.ts`](../src/deals/result.ts) returns `store: null` for a refusal, a rate or pilot budget refusal, a timeout, a malformed record, a `WITHHELD` verdict, a record for another merchant, a caveat saying nothing is asserted, or a `meta.source` other than `simplycodes_scssl`. A checkout failure is reported at once and mapped as before. A successful answer waits for the store check at most until that call's deadline, which ends with the checkout's.

Only three fields are shown: the verdict, `working_count` and `last_verified_at` (plus a "May be out of date" note when the record says it is stale). `working_rate`, `tested_count`, coverage and the capsule are left out, because the tool's own schema says the rate is not a redemption rate and the count's unit is ambiguous. The store check travels with the stored answer, so a reused answer keeps its date. Cache lifetime still comes only from the checkout answer.

### Layer 3: the cache wrapper

`cachedDeals` wraps either adapter. It is described under [Answer reuse](#answer-reuse). It passes `report` and `close` straight through. A report does not clear a stored answer.

### The pilot budget

A live pilot gives the live adapter a `PilotBudget(limit, feedbackLimit)` built from `PILOT_REQUEST_LIMIT` and `PILOT_FEEDBACK_LIMIT`. Fixture pilots and non-pilot servers have no budget.

- **What is counted.** Every outbound HTTP request to the provider, counted just before it is sent: `initialize`, the initialized notification, the standing `GET`, `tools/list`, each `tools/call`, the closing `DELETE` and any other request the SDK makes. A cold lookup therefore costs six and a warm one two, or one fewer each when the provider does not list the store check tool. The checkout request is always dispatched first, so with one request left the checkout gets it and the store check becomes `store: null`.
- **When it is exhausted.** The request is not sent and the call fails with `429 pilot_budget_exhausted`. A limit of zero prevents even initialization.
- **A failed request still counts.** A request the provider throttles has been sent, so it is spent.
- **A reused answer costs nothing.** It never reaches the live adapter.
- **Feedback has its own ceiling inside the total.** `withFeedback` refuses a report when the request budget is spent or when sent reports have reached `feedbackLimit`. When sent plus pending reports have reached `feedbackLimit` and at least one of them is still pending, the report waits, within its own 10-second deadline, for a pending report to be sent or released, and then checks again: it is refused with `pilot_budget_exhausted` if the place was spent, and goes ahead if it was released. A wait that outlasts the deadline ends as a timeout before dispatch, with `504 unavailable` and the receipt `unknown`. It reserves one feedback slot, and the slot becomes spent at the moment the `report_code_outcome` request is dispatched. If the call fails before that request is sent, the reservation is released.
- **There is no refill.** The counters only go up. They reset when the process restarts.
- The operator reads the counters as `pilotBudget` in `GET /api/metrics`.

### A live store check

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser client.js
    participant A as app.ts
    participant C as cache.ts
    participant L as live.ts
    participant P as SimplyCodes MCP endpoint

    B->>A: POST /api/offers/check with cardId
    Note over A: Host, method, gate, Origin, write limit, body
    A->>A: Find card, read reader session, count check
    A->>C: lookup(card)
    alt Stored answer is still valid
        C->>C: Count cache_reuse for this card
        C-->>A: Copy of stored answer with reused true
    else No stored answer for this store
        C->>L: lookupMerchant(merchant)
        opt No open MCP session
            L->>P: POST initialize
            P-->>L: Session id
            L->>P: POST notifications/initialized
            L->>P: GET standing stream
            L->>P: POST tools/list
            P-->>L: Tool names
        end
        L->>P: POST tools/call axioms_resolve_checkout with merchant and limit 3
        P-->>L: Checkout envelope
        L->>L: Validate and map within the 10 second deadline
        L-->>C: Merchant answer
        C->>C: Stamp checkedAt and store until expiry
        C-->>A: Answer with links projected for this card
    end
    A->>A: Drop code references, issue feedback tokens
    A-->>B: 200 Lookup JSON
    Note over A: Log operation, durationMs, state, status
```

In a live pilot each request to the provider is first counted against the budget.

## Answer reuse

`cachedDeals` in [`../src/deals/cache.ts`](../src/deals/cache.ts) keeps the last answer for each store so that repeated checks do not repeat provider calls.

| Rule | Behaviour |
|---|---|
| Setting | `LOOKUP_CACHE_SECONDS`, default 900. `0` turns reuse off: every check calls the adapter and concurrent checks are not shared. |
| Key, live adapter | The card's merchant in lower case. Cards for the same store share one provider read. |
| Key, other adapters | The lower-case merchant plus the host name of the card's retailer URL. This applies to the fixture adapter, which has no merchant-level read. |
| What is stored | Every valid answer, whatever its state, including `unresolved`. Errors are never stored. |
| Lifetime | From the moment the provider call resolves, for `LOOKUP_CACHE_SECONDS`, or until the provider's own expiry if that is earlier. The provider's expiry is `generated_at` plus `ttl_seconds` and applies only when the provider reports a numeric TTL. An answer that is already past that expiry on receipt is not stored. |
| Boundary | An answer is reused up to the last millisecond of its lifetime and fetched again at the boundary. |
| In-flight sharing | Concurrent checks for the same key share one provider call. The check that started the call and the checks that joined it all get the same fresh answer. None of them is marked `reused`. |
| Failure | A failed call rejects every check waiting on it. Nothing is stored and nothing is retried. An expired answer is never served in place of an error. |
| Isolation | Each caller gets its own deep copy. Changing a returned answer does not change the stored one. |
| Cleanup | Each time an answer is stored, expired answers for other stores are removed. |

**Per-card projection.** With the live adapter the stored answer is the store-level read. Links are filtered for the asking card each time, so two cards with different retailer hosts can share one read and still get different links.

**The `reused` flag.** Only an answer served from the stored entries carries `reused: true`. A fresh answer has no `reused` field, and neither has an answer a check got by joining another check's in-flight call. The reader then shows "Previous answer reused." and the original check time.

**`checkedAt`.** The cache stamps each answer with the time the provider call resolved, unless the adapter already supplied a time. A reused answer keeps the original `checkedAt`, so it is older than the request.

**The `cache_reuse` metric.** `server.ts` gives the cache an `onReuse` hook that counts `cache_reuse` for the card that asked. It fires once for each check answered from a stored answer and once for each check that joined a call that then succeeded, although a joined check's answer is not marked `reused`. `check` is counted for every accepted check, reused or not.

**Feedback tokens are not reused.** `app.ts` issues new tokens on every check, including a check answered from a stored answer.

## Feedback tokens

A feedback token lets a shopper report a checkout outcome without the browser ever seeing the provider's code reference. The logic is in [`../src/feedback.ts`](../src/feedback.ts).

### Issue

`checkOffers` issues a token for an offer only when all of these hold:

- the server is in `live` mode;
- the pilot has not turned feedback off (it is off in a fixture pilot and in a live pilot whose feedback limit is zero);
- the lookup state is `offers`;
- the offer has a code reference.

Every other offer gets `feedbackToken: null`. Code-free deals never carry one.

### Binding and expiry

A token is a random UUID. The server stores, per token: the reader session id, the card id, the card's merchant, the code reference, the expiry time and a state.

- The token works only with the `reader` cookie of the session that ran the check. Another reader, or a request with no cookie, gets `unavailable`.
- The token expires 30 minutes after issue. An expired token gets `unavailable`, even if its outcome was recorded.
- Expired entries are deleted by a sweep that runs every 60 seconds.

### States and receipts

| Entry state | Meaning | Receipt status | HTTP |
|---|---|---|---|
| `ready` | Issued, nothing submitted | (none until a submission) | |
| `sending` | A provider write is in progress | `conflict` for any second submission | 409 |
| `recorded` | The provider acknowledged the outcome | `recorded` | 200 |
| `access` | The provider refused access | `access` | 403 |
| `not_sent` | The pilot budget stopped the report before it was sent | `not_sent` | 429 |
| `unknown` | No confirmed acknowledgment: a timeout, a provider failure or an invalid receipt. Also a live pilot report whose deadline passed while it waited for a feedback place. | `unknown` | 502 |
| (no usable entry) | Unissued, expired, or bound to another reader | `unavailable` | 404 |

Rules:

- The first valid submission moves the entry from `ready` to `sending`, stores the outcome and makes the one provider write.
- The entry never returns to `ready`. Each token leads to at most one provider write.
- A later submission with the **same** outcome replays the stored receipt without contacting the provider.
- A later submission with a **different** outcome gets `conflict`.
- An `unknown` outcome is never retried, because the provider may have recorded it.
- A receipt names the card only on the call that recorded the outcome. That is what makes the `feedback` metric count once per recorded outcome and not once per attempt.

## Access profiles

A profile is chosen by environment variables at startup. The gate itself is `createGate` and the request handler in [`../src/app.ts`](../src/app.ts). Startup validation is in [`../src/server.ts`](../src/server.ts) and [`../src/pilot.ts`](../src/pilot.ts). [Configuration](configuration.md) lists every variable.

### Comparison

| | Local | Hosted | Pilot | Fixture preview |
|---|---|---|---|---|
| Selected by | Default | `PUBLIC_HOST` and `ACCESS_TOKEN` | Hosted settings plus `PILOT_MODE=1` and `PILOT_OPERATOR_TOKEN` | Container: `FIXTURE_LISTEN_ALL=1`. Vercel: `VERCEL=1` and `VERCEL_URL`. |
| Modes | `fixture` or `live` | `fixture` or `live` | `fixture` or `live` | `fixture` only |
| Listen address | `127.0.0.1` | `0.0.0.0` | `0.0.0.0` | `0.0.0.0` when `FIXTURE_LISTEN_ALL=1` in fixture mode, which the `Dockerfile` sets. Otherwise `127.0.0.1`. |
| Allowed `Host` | `127.0.0.1:<port>` or `localhost:<port>`, where `<port>` is the port the server listens on. The port may be left out only on port 80. | `PUBLIC_HOST` exactly, in any letter case, with no port | Same as hosted | Container: same as local. Vercel: `VERCEL_URL` exactly, with no port. |
| Expected `Origin` on POST | `http://` plus the request's `Host` header | `https://<PUBLIC_HOST>` | `https://<PUBLIC_HOST>` | Container: same as local. Vercel: `https://<VERCEL_URL>`. |
| `reader` cookie | `HttpOnly; SameSite=Strict` | `HttpOnly; SameSite=Strict; Secure` | `HttpOnly; SameSite=Lax; Secure` | Container: same as local. Vercel: `HttpOnly; SameSite=Strict; Secure`. |
| `access` cookie | None | `Max-Age=43200; HttpOnly; Secure; SameSite=Strict` | `Max-Age=43200; HttpOnly; Secure; SameSite=Lax` | None |
| `Strict-Transport-Security` | No | Yes | Yes | No |
| How a visitor gets in | Opens the URL | Opens any page address with `?access=<token>` once. The server sets a grant cookie and redirects to the same path without the query. | Enters the passphrase (the value of `ACCESS_TOKEN`) in the form the server shows. The form posts to `/pilot/access`. `?access=` is ignored. | Opens the URL |
| Limit on visitors | None | None. Each access link visit issues a new grant. | `PILOT_GRANT_LIMIT` grants per process, default 25. A correct passphrase from a browser that already holds a valid grant uses none. After that the form answers `503` to a browser without a valid grant. | None |
| Who reads metrics | Anyone who can reach the loopback address | Anyone holding a valid grant | Only a request with `Authorization: Bearer <operator token>`. A grant cookie is not accepted. | Container: same as local. Vercel: nobody, the route answers `404`. |
| Per-grant write limit | No | No | 30 POSTs per 60 seconds | No |
| Provider request budget | No | No | Live pilot only | No |
| Feedback tokens | Live mode | Live mode | Live mode with `PILOT_FEEDBACK_LIMIT` above zero | Never |
| Refused at startup, beyond the common checks | Nothing | Half of the host and token pair, a malformed `PUBLIC_HOST`, a short `ACCESS_TOKEN`, `VERCEL=1` | The hosted refusals, plus bad pilot secrets or limits | `VERCEL=1` with live mode or hosted settings, a malformed `VERCEL_URL` |

The last row is spelled out below. All profiles refuse to start on a bad `PORT`, a `DEALS_MODE` other than `fixture` or `live`, a `LOOKUP_CACHE_SECONDS` that is not a whole number of zero or more, or a catalog with a repeated card id. When `PILOT_MODE` is unset, every profile also refuses to start if `PILOT_REQUEST_LIMIT`, `PILOT_FEEDBACK_LIMIT`, `PILOT_GRANT_LIMIT` or `PILOT_OPERATOR_TOKEN` is set to a non-empty value. With `PILOT_MODE=0` they are ignored. Each profile adds its own refusals:

| Profile | Also refused at startup |
|---|---|
| Local | Nothing more. Live mode without `AXIOMS_API_KEY` starts, and every check then answers `403 access`. |
| Hosted | Only one of `PUBLIC_HOST` and `ACCESS_TOKEN` set (an empty value counts as unset). A `PUBLIC_HOST` that is not a host name alone: a scheme, port, path, space or user part is refused. An `ACCESS_TOKEN` shorter than 24 characters. `VERCEL=1`. |
| Pilot | Everything hosted refuses, plus: `PILOT_MODE` other than `0` or `1`. No hosted settings. An `ACCESS_TOKEN` with surrounding whitespace. A `PILOT_OPERATOR_TOKEN` that is missing, shorter than 24 characters, has surrounding whitespace or equals `ACCESS_TOKEN`. A `PILOT_GRANT_LIMIT` that is not a whole number of at least 1. In live mode also: an `AXIOMS_API_KEY` that is missing, blank or equal to either other secret, a missing or invalid `PILOT_REQUEST_LIMIT`, and a `PILOT_FEEDBACK_LIMIT` that is invalid or larger than `PILOT_REQUEST_LIMIT`. |
| Fixture preview | `VERCEL=1` with live mode or with hosted settings. A `VERCEL_URL` that is not a bare host name. |

Startup error messages name the setting and never print its value.

Points that are easy to miss:

- **Hosted expects a TLS-terminating proxy in front.** The server itself speaks plain HTTP. It sets `Secure` cookies, sends HSTS and requires an `https://` origin on every POST. The server never reads `X-Forwarded-*` headers.
- **The grant cap in a pilot counts grants issued, not people present.** It is never reduced. A visitor who enters the passphrase again in a browser that holds a valid grant keeps that grant and uses no more. A visitor who enters it on two devices, or after the grant has expired, uses two grants.
- **A wrong passphrase is checked before the cap.** When the pilot is full, a wrong passphrase still answers `401`, whatever the cookie. A correct one answers `503`, unless the browser already holds a valid grant, which is redirected.
- **The container preview keeps the loopback host rule.** The `Host` header must name the port the process listens on. Publishing the container port on a different host port makes every request fail the host check.
- **`VERCEL=1` without `VERCEL_URL` falls back to the local host rule.** The code does not refuse this combination.
- The reason the pilot uses `SameSite=Lax` and the other profiles use `Strict` is not stated in the code.
- The repository held no Vercel configuration file when this guide was written. How the preview is deployed is covered in [deployment](deployment.md).

### Grants

A grant is the server's record that a browser passed the gate.

- The grant id is 32 random bytes in hex. It is the value of the `access` cookie. The cookie never holds the token or passphrase.
- A grant lasts 12 hours. It is valid while its expiry is in the future. The cookie's `Max-Age` is the same 12 hours.
- Expired grants are deleted by the 60 second sweep.
- A request with a valid grant cookie passes the gate for pages, assets and the API routes.

### The access decision

```mermaid
flowchart TD
    R["Request"] --> H{"Host header allowed?"}
    H -- "no" --> E403["403 invalid_request"]
    H -- "yes" --> PG{"Pilot, GET or HEAD to /pilot/access?"}
    PG -- "yes" --> R303["303 to / with no-store"]
    PG -- "no" --> M{"Method fits the route?"}
    M -- "no" --> E405["405 with Allow header"]
    M -- "yes" --> HL{"Path is /health?"}
    HL -- "yes" --> OK["200 status ok"]
    HL -- "no" --> PE{"Pilot and path is /pilot/access?"}
    PE -- "yes" --> PF["Passphrase exchange: 303 with a new grant or the existing one, or 400, 401, 403, 413, 415, 503"]
    PE -- "no" --> PM{"Pilot and path is /api/metrics?"}
    PM -- "yes" --> OB{"Operator bearer matches?"}
    OB -- "yes" --> MET["200 metrics"]
    OB -- "no" --> E401B["401 JSON access"]
    PM -- "no" --> G{"Hosted settings present?"}
    G -- "no: local or fixture preview" --> OPEN["Continue: metrics, page, asset or POST checks"]
    G -- "yes" --> Q{"Hosted without pilot, not an API route, and the access query matches the token?"}
    Q -- "yes" --> X303["303 to the same path with a new grant cookie"]
    Q -- "no" --> GC{"Valid, unexpired access cookie?"}
    GC -- "yes" --> OPEN
    GC -- "no" --> W{"What was requested?"}
    W -- "API route" --> E401J["401 JSON access"]
    W -- "pilot, any other path" --> E401P["401 passphrase form"]
    W -- "hosted, any other path" --> E401H["401 access page"]
```

"API route" here means `/api/offers/check`, `/api/outcomes`, `/api/events` and `/api/metrics`.

## In-memory state

The server writes nothing to disk. This table lists everything it holds and what a restart does to it.

| State | Held in | Lifetime while running | After a restart |
|---|---|---|---|
| Metric counts and the `since` time | `Metrics` | Until the process ends | Counts are zero and `since` is the new start time. |
| Access grants | `createGate` in `app.ts` | 12 hours each | All gone. Every hosted visitor needs the access link again and every pilot visitor needs the passphrase again. |
| Count of pilot grants issued | `createApp` | Until the process ends | Zero. The full `PILOT_GRANT_LIMIT` is available again. |
| Write timestamps per grant | On each grant | A rolling 60 seconds | Gone with the grants. |
| Feedback tokens and receipts | `Feedback` | 30 minutes each | All gone. An outcome sent with an old token answers `404`. A receipt that was `recorded` or `unknown` can no longer be replayed. |
| Stored answers and in-flight calls | `cachedDeals` | Up to `LOOKUP_CACHE_SECONDS` each | Empty. The next check for each store calls the provider. |
| Hold after a provider rate limit | `createLiveDeals` | Until the longest delay the provider asked for has passed, 30 seconds for a rate limit without one | Gone. The next check calls the provider. |
| Pilot budget counters | `PilotBudget` | Until the process ends | Zero spent. The full `PILOT_REQUEST_LIMIT` and `PILOT_FEEDBACK_LIMIT` apply again, whatever was spent before. |
| The MCP session | `createLiveDeals` | Until closed or lost | Closed with a `DELETE` on a clean shutdown. The next call opens a new one, which costs the session setup requests again. |

Two things are not server state:

- **Reader session ids.** The server creates the id and sets the cookie but keeps no list of them. A `reader` cookie survives a restart. The feedback tokens bound to it do not.
- **The catalog and the static assets.** They are read from source at startup. A change needs a restart.

Because all of this is per process, two instances behind one address would each have their own grants, budgets, counts and stored answers. `server.ts` refuses hosted or live settings on Vercel for this reason.

## Logging and privacy

### What is logged

The application writes two kinds of line.

**One line at startup**, through `console.log`:

```text
Listening on http://<address>:<port> (<mode>[, hosted as https://<PUBLIC_HOST>])
```

**One line per answered API request**, through `console.info`, as JSON with exactly these fields:

| Field | Content |
|---|---|
| `operation` | `lookup` for `/api/offers/check`, `feedback` for `/api/outcomes`, `event` for `/api/events`, `metrics` for `/api/metrics` |
| `durationMs` | Whole milliseconds from the start of the handler to the reply |
| `state` | The lookup state, the receipt status or the error code. `counted` for an accepted click. `ok` for a metrics read. Absent on the Vercel preview's `404` for metrics. |
| `status` | The HTTP status |

Example lines:

```json
{"operation":"lookup","durationMs":2,"state":"offers","status":200}
{"operation":"feedback","durationMs":0,"state":"unavailable","status":404}
{"operation":"event","durationMs":0,"state":"counted","status":204}
{"operation":"metrics","durationMs":0,"state":"ok","status":200}
```

Refused API requests are logged the same way, with the error code as `state`, for example `invalid_request` with `403` or `access` with `401`.

### What is not logged

- Page views, asset requests, `/health`, the passphrase exchange and the access link exchange write no line at all.
- A `405` on `/api/metrics` writes no line.
- No line contains the card id, the store, the path, the query string, a request body or a provider response.
- No line contains an IP address, a user agent, a cookie, a reader session id, a grant id, a feedback token, a code reference, the access token, the operator token or the provider key.

Startup failures are thrown errors that Node prints. Their messages name settings and never include a secret value.

The application's own code makes no other logging calls. The SDK client and Streamable HTTP transport modules that `live.ts` imports (version 1.32.2) contain no logging calls either. Other SDK modules were not checked.

### What is stored and sent

| Place | Data |
|---|---|
| Metrics | The start time, and a count per card id and event name. No address, cookie, session or user agent. |
| Provider lookup | The store's domain and `limit: 3`, with the provider key in the `Authorization` header. |
| Provider report | The store's domain, the code reference and the outcome, with the same header. |
| Click beacon from the browser | The card id and the event name. |
| Browser cookies | `reader`: a random UUID. `access`: a random grant id. Both `HttpOnly`. |

The server sends `Referrer-Policy: no-referrer` on its responses. The one exception is the pilot passphrase form, which uses `same-origin`. Offer links open in a new tab with `rel="noopener"`.

## Security properties

| Property | Mechanism | Where |
|---|---|---|
| Secrets are compared in constant time | The offered value and the expected value are each hashed with SHA-256. The two digests, always the same length, are compared with `timingSafeEqual`. This covers the access token, the pilot passphrase and the operator bearer. | `createGate` and the pilot metrics branch in `app.ts` |
| The shared secret is not kept in the browser | A correct token or passphrase is exchanged for a random grant id. The redirect drops the query string. | `createGate`, `redirectWithGrant` |
| A wrong token gives no hint | A wrong, empty or missing access token gets the same `401` page, byte for byte. The page does not echo the requested address. Unknown pages also answer `401` without a grant, not `404`. | Gate in `app.ts` |
| Cookies are out of reach of scripts and other sites | `HttpOnly` and `SameSite` always. `Secure` whenever the site has an HTTPS origin. | `readerSession`, `createGate.issue` |
| Only the expected host is served | The `Host` header is compared with the profile's allowed host before anything else. | `allowedHost` |
| Cross-site writes are refused | Every POST must carry an `Origin` header equal to the expected origin. A missing or `null` origin fails. The pilot passphrase form has the same check. | Steps 5 and 10 of the pipeline |
| Request bodies are bounded | The body is read in chunks and abandoned once it passes 4096 bytes (`413`). The media type must match (`415`). The JSON must be an object with exactly the expected keys (`400`). | `readBody`, `readInput`, the three handlers |
| The browser cannot choose the store | The check body carries a card id only. The merchant comes from the catalog. Extra keys are refused. | `checkOffers` |
| Redirects stay on this site | After the access link, the redirect goes to the request path only if it is a plain path of letters, digits and `. _ ~ -` segments. Otherwise it goes to `/`. After the passphrase form, `returnTo` must be `/` or the exact path of a catalog card. | `plainPath`, `pilotPaths` |
| Provider links are validated | A destination must start with `https://`, contain no whitespace, backslash or control character, have no user part and no port, and parse as a URL. Its host must then be exactly one of: the card's merchant, the host of the card's retailer URL, `simplycodes.com` or `www.simplycodes.com`. A fixture answer may also link to its own example merchant. A link that fails becomes `null`. The offer or deal is kept and shown without a link. | `destinationHost`, `safeHttps`, `projectCheckout` in `result.ts` |
| Provider data is validated and fails closed | The envelope, merchant, verdict and offer evidence are checked field by field. A mismatch is `502 unavailable`. The server also refuses an answer whose mode differs from its own. | `mapCheckout`, `verifyReceipt`, `checkOffers` |
| Provider requests cannot be redirected | Every request uses `redirect: 'error'`. | `openSession` in `live.ts` |
| Code references stay on the server | `checkOffers` strips `codeRef` from every offer. The browser gets an opaque token bound to its session, or `null`. | `checkOffers`, `Feedback` |
| At most one write per feedback token | See [Feedback tokens](#feedback-tokens). | `Feedback.submit` |
| Provider and card text is escaped in the reader | `escapeHtml` replaces `&`, `<`, `>`, `"` and `'`. The server uses it for every card field in the page. The browser script uses it for titles, the capsule, the merchant, channel names, link addresses and date attributes. Unknown caveat identifiers are replaced by a fixed sentence and never shown. Status messages are set with `textContent`. | `client.js`, `page.ts` |
| Errors are sanitized | Clients see only fixed error codes and receipt statuses. Provider messages and response bodies are never forwarded. | Error mapping in `app.ts`, `refusalError` in `result.ts` |
| Responses carry hardening headers | `X-Content-Type-Options: nosniff` and `Referrer-Policy` on every response after the host check. HSTS when hosted. `Cache-Control: no-store` on every JSON and HTML response. | `createApp` |
| A pilot is bounded | A cap on grants per process, a write limit per grant and a hard budget of provider requests. Reader, operator and provider secrets must all differ. | `app.ts`, `budget.ts`, `pilot.ts` |

How to check these properties is covered in [testing and validation](testing-and-validation.md). The tests that assert them are in `test/hosted.test.ts`, `test/http.test.ts`, `test/deals.test.ts`, `test/feedback.test.ts` and `test/reader.test.ts`.

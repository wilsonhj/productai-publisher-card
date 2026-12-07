# API reference

This guide lists every route the server answers: the request it expects, each response it can give, the headers and cookies it sets, and an example.

The routes are implemented in [`../src/app.ts`](../src/app.ts). The response types are in [`../src/contract.ts`](../src/contract.ts). For the order in which the server applies its checks, and for the access profiles, see the [architecture guide](architecture.md). For settings see [configuration](configuration.md). To start a server see [deployment](deployment.md) or the [project README](../README.md).

## Route summary

| Route | Method | Purpose | Local | Hosted | Pilot | Vercel fixture preview |
|---|---|---|---|---|---|---|
| [`/`](#get-) | `GET`, `HEAD` | The card, or the card index | Open | Grant | Grant | Open |
| [`/cards/<id>`](#get-cardsid) | `GET`, `HEAD` | One card page | Open | Grant | Grant | Open |
| `/cards/<id>/compare` | `GET`, `HEAD` | Buying-options worksheet for one catalog card | Open | Grant | Grant | Open |
| [`/style.css`, `/client.js`, `/compare.js`](#static-assets) | `GET`, `HEAD` | Static assets | Open | Grant | Grant | Open |
| [`/health`](#get-health) | `GET`, `HEAD` | Liveness | Open | Open | Open | Open |
| [`/api/offers/check`](#post-apiofferscheck) | `POST` | Run one store check | Open | Grant | Grant | Open |
| [`/api/comparison`](#post-apicomparison) | `POST` | Research buying options | When enabled on loopback | Disabled | Disabled | Disabled |
| [`/api/outcomes`](#post-apioutcomes) | `POST` | Report a checkout outcome | Open | Grant | Grant | Open |
| [`/api/events`](#post-apievents) | `POST` | Count a link click | Open | Grant | Grant | Open |
| [`/api/metrics`](#get-apimetrics) | `GET`, `HEAD` | Read the counts | Open | Grant | Operator bearer | `404` |
| [`/pilot/access`](#post-pilotaccess) | `POST`; `GET` and `HEAD` redirect to `/` | Exchange the passphrase for a grant | Not served | Not served | Open | Not served |
| [`?access=<token>`](#the-access-exchange) | `GET`, `HEAD` | Exchange the access link for a grant | Ignored | Served | Ignored | Ignored |

"Open" means no credential is needed. "Grant" means the request must carry a valid `access` cookie. The container preview (`FIXTURE_LISTEN_ALL=1`) behaves like the local column.

Any other path answers `404` with the text `Not found`. In the hosted and pilot profiles it answers `401` when the request has no grant.

## Conventions

### Base address and the `Host` header

The examples use a local fixture server started with `npm start`, which listens on `http://127.0.0.1:3000`.

The server checks the `Host` header before anything else. A request with any other host gets:

```http
HTTP/1.1 403 Forbidden
Content-Type: application/json; charset=utf-8
Cache-Control: no-store

{"mode":"fixture","error":"invalid_request"}
```

| Profile | Accepted `Host` |
|---|---|
| Local, container preview | `127.0.0.1:<port>` or `localhost:<port>`. The port may be left out only when the server listens on port 80. |
| Hosted, pilot | The value of `PUBLIC_HOST`, in any letter case, with no port |
| Vercel fixture preview | The value of `VERCEL_URL`, with no port |

### Response headers

| Header | Value | Sent on |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | Every response except the host-check `403` |
| `Referrer-Policy` | `no-referrer` | Every response except the host-check `403`. The pilot passphrase page uses `same-origin`. |
| `Strict-Transport-Security` | `max-age=31536000` | Hosted and pilot profiles only |
| `Cache-Control` | `no-store` | Every JSON response, every HTML page, every `204` and every `303` |
| `Content-Type` | `application/json; charset=utf-8` or `text/html; charset=utf-8` | JSON responses and HTML pages |
| `Allow` | `POST`, or `GET, HEAD` | `405` responses |
| `Retry-After` | Whole seconds | `429` responses that carry `retryAfterSeconds` |

Headers that Node adds by default, such as `Date` and `Connection`, are not listed.

### Cookies

| Cookie | Value | Attributes | Set when |
|---|---|---|---|
| `reader` | A random UUID | `Path=/; HttpOnly; SameSite=Strict`. `SameSite=Lax` in a pilot. `Secure` is added in the hosted, pilot and Vercel preview profiles. No `Max-Age`, so it lasts for the browser session. | A page view or a store check arrives without a valid `reader` cookie |
| `access` | 64 hex characters | `Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Strict`. `SameSite=Lax` in a pilot. | The access link or the passphrase form succeeds |

The `reader` cookie identifies one browser session to the feedback logic. The server does not store it. The `access` cookie is a grant that lasts 12 hours. Neither cookie holds a secret that the operator configured.

### `HEAD`

Every `GET` route also answers `HEAD` with the same status and headers and no body. A `HEAD` to a page sets the `reader` cookie like a `GET`.

### POST requests

The API POST routes share these rules.

| Requirement | Detail | Failure |
|---|---|---|
| Method | `POST` only | `405`, `Allow: POST` |
| Grant | Hosted and pilot: a valid `access` cookie | `401`, error `access` |
| `Origin` header | Must equal the expected origin exactly. Local: `http://` plus the request's `Host` header, for example `http://127.0.0.1:3000`. Hosted and pilot: `https://<PUBLIC_HOST>`. Vercel preview: `https://<VERCEL_URL>`. A missing header fails. | `403` |
| Write limit | Pilot only: 30 accepted POSTs per grant in any 60 seconds, counted across store checks, outcomes and events | `429`, error `too_many_requests` |
| `Content-Type` header | `application/json`. Parameters such as `; charset=utf-8` are allowed. | `415` |
| Body size | At most 4096 bytes | `413` |
| Body | One JSON object with exactly the keys the route names. No extra keys. | `400` |

The checks run in the order of the table. `Origin` is compared with the `Host` the client used, so a request to `http://localhost:3000` needs `Origin: http://localhost:3000`.

### Error body

Request-level errors on every route use one JSON shape:

```json
{ "mode": "fixture", "error": "invalid_request" }
```

| Field | Type | Meaning |
|---|---|---|
| `mode` | `"fixture"` or `"live"` | The server's mode |
| `error` | string | One of the codes under [Error codes](#error-codes) |
| `retryAfterSeconds` | number, optional | Present only on some `429` responses |

`/api/outcomes` also has its own receipt body, `{"status": "..."}`, described under that route.

Three error responses are not JSON: the text `Not found` with `404` for an unknown path, the text `Method not allowed` with `405` on a `GET` route, and the Vercel preview's empty `404` for metrics. The `401` pages are HTML.

## Pages and assets

### `GET /`

**Purpose.** Shows the card when the catalog holds one card. Shows the card index when it holds several. The shipped catalog in [`../src/cards.ts`](../src/cards.ts) holds two cards, so `/` is the index.

**Profiles.** All. Hosted and pilot need a grant.

**Request.** No headers are required beyond `Host`. The query string is ignored, except for `access` in the hosted profile (see [The access exchange](#the-access-exchange)).

**Responses.**

| Status | Body | When |
|---|---|---|
| `200` | HTML page | The page was served. |
| `303` | Empty | Hosted only: a correct `?access=` token. See [The access exchange](#the-access-exchange). |
| `401` | HTML access page, or the HTML passphrase form in a pilot | Hosted or pilot, no valid grant |
| `403` | JSON `invalid_request` | Wrong `Host` |
| `405` | Text `Method not allowed`, `Allow: GET, HEAD` | Any method other than `GET` or `HEAD` |

**Headers and cookies.** `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`. Sets the `reader` cookie when the request has none. The `401` pages set no cookie.

**The index page** lists each card with a link to `/cards/<id>`, its claim and its store. It loads `/style.css` and no script.

**The `401` access page** (hosted) has the heading "Access required", the text "Open the access link you were sent. If you just did, choose Try again." and a "Try again" link to the same address. It carries its own inline stylesheet, loads nothing else and does not repeat the requested address.

**The `401` passphrase form** (pilot) is described under [`POST /pilot/access`](#post-pilotaccess).

**Example.**

```sh
curl -i http://127.0.0.1:3000/
```

```http
HTTP/1.1 200 OK
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Set-Cookie: reader=<uuid>; Path=/; HttpOnly; SameSite=Strict
Content-Type: text/html; charset=utf-8
Cache-Control: no-store
```

### `GET /cards/<id>`

**Purpose.** Shows one card: the product name, the editorial claim, the source link, the retailer link and the "Check store savings" button. Serving the page makes no provider call.

**Profiles.** All. Hosted and pilot need a grant.

**Request.** `<id>` is a card id from the catalog, URL-encoded. The shipped ids are `scarlett-2i2` and `scarlett-solo`. No headers are required beyond `Host`, and there is no body.

**Responses.**

| Status | Body | When |
|---|---|---|
| `200` | HTML page | The card exists. |
| `303` | Empty | Hosted only: a correct `?access=` token |
| `401` | HTML access page or passphrase form | Hosted or pilot, no valid grant. This is also the answer for an unknown card. |
| `403` | JSON `invalid_request` | Wrong `Host` |
| `404` | Text `Not found` | Unknown id, a malformed percent-encoding, or extra path segments |
| `405` | Text `Method not allowed`, `Allow: GET, HEAD` | Any other method |

**Headers and cookies.** Same as `GET /`.

**Page markers.** The page's root element carries the values the browser script reads:

| Attribute | Value |
|---|---|
| `data-card-id` | The card id. The script sends it back as `cardId`. |
| `data-mode` | `fixture` or `live`. The script refuses a check response with another mode. |
| `data-pilot="true"` | Present only in a pilot. It changes the wording of access messages. |

In fixture mode the masthead shows the label "Example data". When the catalog holds several cards the page links back to `/` as "All recommendations".

**Example.** This also saves the `reader` cookie for the later examples.

```sh
curl -s -c jar.txt -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/cards/scarlett-2i2
```

```text
200
```

### Buying options for a card

`GET /cards/<id>/compare` opens the comparison page with the same host, access, HEAD and unknown-card behavior as the recommendation. The shopper-confirmed worksheet compares quotes in the browser. When local research is enabled, the page also shows a research form. Loading either section contacts no provider.

### `POST /api/comparison`

The loopback server accepts the same-origin JSON object `{"cardId":"scarlett-2i2","prompt":"Prioritize open-box and returns","zip":"00000"}`. The prompt accepts up to 600 characters and needs at least one non-whitespace character. The ZIP is optional and must have five digits when supplied. Extra fields are rejected. The server resolves the card from the catalog and controls the provider endpoints.

A successful response contains `mode`, `options`, `evidence` and `notice`. Listings contain `id`, `title`, `merchant`, `priceCents`, `currency`, `url`, `relation`, `condition` and `observedAt`. `observedAt` is the server's clock when it ran the search, not when the retailer last set the price; the page shows it as "Searched". Evidence contains `merchant`, `field`, `status`, `text` and a nullable `url`. If an enabled Claude advisor returns a usable result, `decision` contains a model label, a summary and picks referencing listed option IDs. A matching title is a lead for verifying the exact variant.

| Status | Meaning |
|---|---|
| `400` | Invalid JSON object or fields |
| `403` | Wrong Host or Origin |
| `404` | Unknown card or research disabled for this profile |
| `405` | Method other than POST |
| `413` | Body exceeds 4096 bytes |
| `415` | Content type other than JSON |
| `429` | Error `busy`: a live comparison is in progress. Error `allowance_used`: the server has used its 20 live actions, which lasts until it restarts. Neither carries `Retry-After`. |
| `502` | Provider failure or incompatible response mode |

The server checks the grant in hosted and pilot profiles and checks the origin in all profiles. With research disabled, a request that passes those checks returns `404` before body validation and uses no pilot write slot.

### Static assets

**Purpose.** The stylesheet and the browser script.

| Path | `Content-Type` | Source |
|---|---|---|
| `/style.css` | `text/css; charset=utf-8` | [`../src/reader/style.css`](../src/reader/style.css) |
| `/compare.js` | `text/javascript; charset=utf-8` | [Comparison script](../src/reader/compare.js) |
| `/client.js` | `text/javascript; charset=utf-8` | [`../src/reader/client.js`](../src/reader/client.js) |

**Profiles.** All. Hosted and pilot need a grant, which is why the access pages carry their own styles.

**Request.** No headers are required beyond `Host`, and there is no body.

**Responses.** `200` with the file. `401` without a grant in the hosted and pilot profiles. `403` for a wrong `Host`. `405` for other methods.

**Headers and cookies.** No `Cache-Control` header is set. No cookie is set. The files are read once when the server starts.

**Example.**

```sh
curl -I http://127.0.0.1:3000/client.js
```

```http
HTTP/1.1 200 OK
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Content-Type: text/javascript; charset=utf-8
```

### `GET /health`

**Purpose.** Tells a supervisor or load balancer that the process answers. It does not contact the provider.

**Profiles.** All, with no credential in any of them. The `Host` header is still checked. An `access` query on this path is ignored and sets no cookie.

**Request.** No headers are required beyond `Host`, and there is no body.

**Responses.**

| Status | Body | When |
|---|---|---|
| `200` | `{"status":"ok"}` | Always, for an allowed host |
| `403` | JSON `invalid_request` | Wrong `Host` |
| `405` | Text `Method not allowed`, `Allow: GET, HEAD` | Any other method |

**Headers and cookies.** `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`. No cookie. The request is not logged.

**Example.**

```sh
curl http://127.0.0.1:3000/health
```

```json
{"status":"ok"}
```

## Store check

### `POST /api/offers/check`

**Purpose.** Runs one store-level lookup for a card and returns the answer. In fixture mode the answer is fixed example data. In live mode the server asks SimplyCodes, or reuses a recent answer for the same store.

**Profiles.** All. Hosted and pilot need a grant. In a pilot the write limit and, in live mode, the provider budget apply.

**Request.** The shared [POST rules](#post-requests) apply.

| Body field | Type | Required | Meaning |
|---|---|---|---|
| `cardId` | string | Yes | The id of a card in the catalog |

No other field is accepted. The store is taken from the catalog, never from the request.

The `reader` cookie is optional here. If the request has none, the response sets one. Send the cookie from the page view if you intend to report an outcome later, because feedback tokens are bound to it.

**Responses.**

| Status | Body | When |
|---|---|---|
| `200` | A [`Lookup`](#the-lookup-response) object | The check produced an answer. Read `state` to see what kind. |
| `400` | `invalid_request` | The body is not a JSON object, has a key other than `cardId`, or `cardId` is not a string. |
| `401` | `access` | Hosted or pilot: no valid grant. |
| `403` | `invalid_request` | Wrong `Host`, or a missing or wrong `Origin`. |
| `403` | `access` | Live mode: the provider refused access, the server has no provider key, or the provider does not offer both required tools. |
| `404` | `invalid_request` | No card has this `cardId`. |
| `405` | `invalid_request`, `Allow: POST` | The method is not `POST`. |
| `413` | `invalid_request` | The body is larger than 4096 bytes. |
| `415` | `invalid_request` | The `Content-Type` is not `application/json`. |
| `429` | `rate_limited`, with `retryAfterSeconds` when the provider gave a delay, and always while the server holds lookups | Live mode: the provider is limiting requests, or the server is holding lookups after the provider rate-limited one. |
| `429` | `too_many_requests`, with `retryAfterSeconds` | Pilot: this grant sent more than 30 POSTs in 60 seconds. |
| `429` | `pilot_budget_exhausted` | Live pilot: the provider request budget is spent. |
| `502` | `unavailable` | Live mode: the provider failed, the session was lost, or the provider's answer did not pass validation. |
| `504` | `unavailable` | Live mode: no answer within the 10 second deadline, or the provider answered `408` or `504`. |

The server does not retry a failed check.

After the provider rate-limits a lookup, as an HTTP `429` or as a `rate_limited` refusal inside the tool result, the server holds lookups. Until the provider's delay has passed, or for 30 seconds when the provider gave none, every check that needs the provider is answered `429 rate_limited` by the server itself, with `retryAfterSeconds` set to the remaining whole seconds. Neither the checkout call nor the store check is sent, and nothing is taken from the pilot allowance. A stored answer is still served. The hold keeps the longest delay the provider asked for and ends by time alone: a lookup that was already in flight and then succeeds, or a later rate limit with a shorter delay, does not end it early. It is held in memory, per process. Other failures, such as `unavailable` or a timeout, start no hold.

**Headers and cookies.** JSON headers as above. `Retry-After` on a `429` with a delay. Sets the `reader` cookie when the request has none.

**Side effects.** Counts one `check` for the card once the body and card are accepted, before the lookup. Counts one `cache_reuse` when the answer came from a stored answer or from another check's provider call that this check joined. Logs one line with the operation `lookup`.

**Example.**

```sh
curl -s -b jar.txt \
  -H 'Origin: http://127.0.0.1:3000' \
  -H 'Content-Type: application/json' \
  -d '{"cardId":"scarlett-2i2"}' \
  http://127.0.0.1:3000/api/offers/check
```

The response, formatted here for reading:

```json
{
  "mode": "fixture",
  "merchant": "example.com",
  "state": "offers",
  "capsule": "Illustrative store-level evidence.",
  "channels": [],
  "caveats": [],
  "evidenceAt": "2026-11-30T18:00:00Z",
  "freshness": "measured",
  "checkoutLink": "https://example.com/reveal?a=2&a=1&ref=x%2Fy",
  "offers": [
    {
      "title": "Example offer A",
      "testStatus": "green",
      "testedAt": "2026-11-29T12:00:00Z",
      "destination": "https://example.com/reveal?a=2&a=1&ref=x%2Fy",
      "linkKind": "reveal_code",
      "percentOff": 15,
      "minimumSpendCents": 19900,
      "endsOn": null,
      "feedbackToken": null
    },
    {
      "title": "Example offer B",
      "testStatus": "yellow",
      "testedAt": null,
      "destination": "https://example.com/store",
      "linkKind": "store_page",
      "percentOff": null,
      "minimumSpendCents": null,
      "endsOn": "2026-12-31",
      "feedbackToken": null
    }
  ],
  "deals": [
    {
      "title": "Example clearance page",
      "percentOff": null,
      "amountOffCents": null,
      "minimumSpendCents": null,
      "startsOn": null,
      "endsOn": null,
      "destination": "https://example.com/clearance"
    }
  ],
  "checkedAt": "2026-12-06T20:17:50.781Z"
}
```

Run the same command again within 15 minutes and the response is the same answer with the same `checkedAt` and one more field, `"reused": true`. The second shipped card, `scarlett-solo`, is for the same store and gets the reused answer too.

A request without the `Origin` header is refused with `403`:

```sh
curl -s -H 'Content-Type: application/json' -d '{"cardId":"scarlett-2i2"}' \
  http://127.0.0.1:3000/api/offers/check
```

```json
{"mode":"fixture","error":"invalid_request"}
```

### The `Lookup` response

`Lookup` is defined in [`../src/contract.ts`](../src/contract.ts). The response never contains a price, a coupon code or the provider's code reference.

| Field | Type | Meaning |
|---|---|---|
| `mode` | `"fixture"` \| `"live"` | Where the answer came from. Always equal to the server's mode. |
| `merchant` | string | The store the answer is about. Live: the card's merchant domain. Fixture: `example.com`. |
| `state` | `"offers"` \| `"empty"` \| `"scoped_negative"` \| `"untested"` \| `"withheld"` \| `"unresolved"` | What kind of answer this is. See [Lookup states](#lookup-states). |
| `capsule` | string \| `null` | The provider's one-line summary of the evidence. `null` when the store was not matched. Plain text. The reader escapes it. |
| `channels` | string[] | The channels the provider checked through, as provider identifiers such as `shopper_extension`. Never empty when `state` is `scoped_negative`. |
| `caveats` | string[] | Provider caveat identifiers. The reader shows a fixed sentence for `unverified_codes` and a general sentence for any other. |
| `evidenceAt` | string \| `null` | When the provider last verified its evidence for the store. A date (`YYYY-MM-DD`) or a timestamp with a zone. |
| `freshness` | `"measured"` \| `"stale"` \| `"unmeasured"` | The provider's own statement about how current the evidence is. |
| `checkoutLink` | string \| `null` | A link to the store's offers. Set only when `state` is `offers` and the link passes the link rules below. |
| `offers` | `Offer[]` | Code offers, in the provider's order. In live mode it is non-empty only when `state` is `offers`. |
| `deals` | `Deal[]` | Store offers that need no code, such as a sale page. At most five. In live mode they appear only when `state` is `offers`, `empty` or `untested`. |
| `checkedAt` | string | When the provider gave this answer, as an ISO 8601 UTC timestamp. For a reused answer this is earlier than the request. |
| `reused` | `true`, optional | Present only when the answer was served from a stored answer. Absent on a fresh answer, including an answer from another check's provider call that this check joined while it was in flight. |
| `store` | `StoreCheck` or `null` | SimplyCodes' store verification record from `get_merchant_verification`: `{ verdict: "VERIFIED_OK" \| "CONFIDENT_NO" \| "UNTESTED", workingCount: integer or null, lastTestedAt: ISO timestamp or null, stale: boolean }`. Live answers always carry the key. It is `null` when the tool is not listed or its answer is refused, throttled, over the pilot budget, timed out, malformed, `WITHHELD` or about another merchant; that never changes the status or the rest of the answer. Fixture answers carry an illustrative example. A reused answer carries the original record. The reader shows it as one line after the scope sentence. |

**`Offer`**

| Field | Type | Meaning |
|---|---|---|
| `title` | string | The provider's title. `Store offer` when the provider gave none. |
| `testStatus` | `"green"` \| `"yellow"` \| `"red"` \| `"untested"` | The result of the provider's checkout tests. The reader shows "Last test worked", "Mixed or uncertain test results", "Last test failed" or "No checkout test on record". |
| `testedAt` | string \| `null` | When the offer was last tested. A date or a timestamp. |
| `destination` | string \| `null` | Where the offer link goes: the provider's reveal page when it gave one, otherwise the store page. `null` when the link did not pass the link rules. The offer is still listed. |
| `feedbackToken` | string \| `null` | An opaque token for [`POST /api/outcomes`](#post-apioutcomes). `null` when this offer cannot take feedback. |
| `linkKind` | `"reveal_code"` \| `"store_page"` \| `null`, optional | What `destination` is. `reveal_code`: a page that reveals a code. `store_page`: the store's offers page. `null`: unknown, or the destination was removed. The type allows the field to be absent. Both shipped adapters set it. |
| `percentOff` | number \| `null` | The percentage the provider states, above 0 and at most 100. `null` when it states none. |
| `minimumSpendCents` | number \| `null` | The minimum order the provider states, in whole cents. |
| `endsOn` | string \| `null` | When the offer ends. A date or a timestamp. |

**`Deal`**

| Field | Type | Meaning |
|---|---|---|
| `title` | string | The provider's title. `Store deal` when the provider gave none. |
| `percentOff` | number \| `null` | As for an offer |
| `amountOffCents` | number \| `null` | A fixed amount off, in whole cents. The shipped reader does not display it. |
| `minimumSpendCents` | number \| `null` | As for an offer |
| `startsOn` | string \| `null` | When the deal starts |
| `endsOn` | string \| `null` | When the deal ends |
| `destination` | string \| `null` | The deal's own page when the provider gave one, otherwise the store page. `null` when the link did not pass the link rules. |

A deal has no test status and never has a feedback token.

**Link rules.** `checkoutLink` and every `destination` are `null` unless the link is an `https://` URL with no user part and no port, on exactly one of these hosts: the card's merchant, the host of the card's retailer URL, `simplycodes.com` or `www.simplycodes.com`. Fixture answers may also link to `example.com`. The full rule is under [security properties](architecture.md#security-properties).

**When `feedbackToken` is set.** Only in live mode, only when `state` is `offers`, only for an offer that the provider gave a code reference, and not when a pilot has feedback turned off. It is always `null` in fixture mode. A token is valid for 30 minutes and only with the `reader` cookie of the session that ran the check. Each check issues new tokens, including a check that reused an answer.

### Lookup states

| `state` | Meaning | `offers` | `deals` | What the shopper reads |
|---|---|---|---|---|
| `offers` | The provider has verified code offers for the store. | One or more | Possible | "2 store offers found", or "1 code offer and 2 code-free store offers found". A summary line says how many current offers passed their last checkout test. |
| `empty` | The provider's answer is verified and lists no code offers. | None | Possible | "No offers returned", or "1 code-free store offer found" |
| `scoped_negative` | The provider is confident there are no offers in the channels it checked. `channels` names them. | None | None | "No offers found in checked channels" |
| `untested` | The provider has not tested the store's codes. | None | Possible | "Store offers are untested", or "Store codes are untested; 1 code-free store offer found" |
| `withheld` | The provider holds back the offer details. | None | None | "Offer details withheld" |
| `unresolved` | The provider could not match the store. `capsule` and `evidenceAt` are `null` and `freshness` is `unmeasured`. | None | None | "Store could not be matched" |

All six states are `200` responses. In every state the reader also shows: "Savings checks cover the store. Confirm whether this product qualifies at checkout." For a reused answer it adds "Previous answer reused." and the original check time.

## Feedback

### `POST /api/outcomes`

**Purpose.** Reports what happened when the shopper tried an offer at checkout. The server forwards the outcome to the provider at most once per token.

**Profiles.** All. Hosted and pilot need a grant. A usable token exists only in live mode, so in fixture mode every well-formed request answers `404`.

**Request.** The shared [POST rules](#post-requests) apply. The request must also carry the `reader` cookie of the session that ran the check.

| Body field | Type | Required | Meaning |
|---|---|---|---|
| `feedbackToken` | string | Yes | A `feedbackToken` from a `Lookup` offer |
| `outcome` | string | Yes | One of the [outcome values](#outcome-values) |

No other field is accepted.

**Responses.** A request that reaches the feedback logic gets a receipt body, `{"status": "<status>"}`. A request refused earlier gets the usual error body.

| Status | Body | When |
|---|---|---|
| `200` | `{"status":"recorded"}` | The provider acknowledged the outcome. Sending the same outcome again returns the same receipt without a second provider write. |
| `400` | `invalid_request` | The body is not a JSON object, has the wrong keys, `feedbackToken` is not a string, or `outcome` is not one of the four values. |
| `401` | `access` | Hosted or pilot: no valid grant. |
| `403` | `invalid_request` | Wrong `Host`, or a missing or wrong `Origin`. |
| `403` | `{"status":"access"}` | The provider refused access. Replays return the same receipt. |
| `404` | `{"status":"unavailable"}` | The token was never issued, has expired after 30 minutes, or belongs to another reader session. A request with no `reader` cookie also lands here. |
| `405` | `invalid_request`, `Allow: POST` | The method is not `POST`. |
| `409` | `{"status":"conflict"}` | A submission for this token is still in progress, or a different outcome was already submitted for it. |
| `413` | `invalid_request` | The body is larger than 4096 bytes. |
| `415` | `invalid_request` | The `Content-Type` is not `application/json`. |
| `429` | `{"status":"not_sent"}` | Live pilot: the budget stopped the report before it was sent. No `Retry-After`. Replays return the same receipt. When the feedback ceiling is held only by another report that has not yet been sent, this report first waits, within its own 10-second deadline, for that one to be sent or released. It gets `not_sent` if that one is sent, and goes ahead if it is released. |
| `429` | `too_many_requests`, with `retryAfterSeconds` | Pilot: the per-grant write limit. |
| `502` | `{"status":"unknown"}` | The provider did not confirm receipt: a timeout, a failure or an invalid receipt. A live pilot report whose deadline passes while it waits for a feedback place also ends here, unsent. The outcome may or may not have been recorded. The server never sends it again. Replays return the same receipt. |

A timeout on a report answers `502`, not `504`.

**Headers and cookies.** JSON headers as above. This route never sets a cookie.

**Side effects.** Counts one `feedback` for the card on the call that recorded the outcome, and not on replays. Logs one line with the operation `feedback` and the receipt status as `state`.

**Example.** A fixture server issues no tokens, so the example shows the `404` receipt. Replace `<feedbackToken>` with any string.

```sh
curl -s -b jar.txt \
  -H 'Origin: http://127.0.0.1:3000' \
  -H 'Content-Type: application/json' \
  -d '{"feedbackToken":"<feedbackToken>","outcome":"worked"}' \
  http://127.0.0.1:3000/api/outcomes
```

```json
{"status":"unavailable"}
```

Against a live server, use a `feedbackToken` from the last check made with the same cookie jar. The first accepted call answers `{"status":"recorded"}`.

### Outcome values

| `outcome` | Label in the reader |
|---|---|
| `worked` | Worked |
| `failed` | Rejected |
| `expired` | Expired |
| `not_applicable` | Not tried |

The value is passed to the provider unchanged.

### Receipt statuses

| `status` | HTTP | Meaning | What the shopper reads |
|---|---|---|---|
| `recorded` | 200 | The provider acknowledged the outcome. | "Feedback recorded for ..." |
| `access` | 403 | The provider refused access. | "Sending feedback requires SimplyCodes access." |
| `unavailable` | 404 | No usable token. | "Feedback is no longer available for this offer." |
| `conflict` | 409 | In progress, or a different outcome was sent before. | "Feedback is no longer available for this offer." |
| `not_sent` | 429 | The pilot budget stopped the report. | "Your report was not sent. This pilot has used its allowance." |
| `unknown` | 502 | Receipt not confirmed. | "Could not confirm receipt." |

## Click events

### `POST /api/events`

**Purpose.** Counts one click on an outbound link. The browser sends it with `navigator.sendBeacon` and does not wait for the answer.

**Profiles.** All. Hosted and pilot need a grant. In a pilot each event uses one slot of the write limit.

**Request.** The shared [POST rules](#post-requests) apply. No cookie is needed outside the hosted and pilot profiles.

| Body field | Type | Required | Meaning |
|---|---|---|---|
| `cardId` | string | Yes | The id of a card in the catalog |
| `event` | string | Yes | `retailer_click`, `offer_click`, `deal_click` or `checkout_click` |

No other field is accepted. The server-side event names `check`, `cache_reuse` and `feedback` are refused.

**Responses.**

| Status | Body | When |
|---|---|---|
| `204` | Empty | The click was counted. |
| `400` | `invalid_request` | The body is not a JSON object, has the wrong keys, a value is not a string, or `event` is not one of the four names. |
| `401` | `access` | Hosted or pilot: no valid grant. |
| `403` | `invalid_request` | Wrong `Host`, or a missing or wrong `Origin`. |
| `404` | `invalid_request` | No card has this `cardId`. |
| `405` | `invalid_request`, `Allow: POST` | The method is not `POST`. |
| `413` | `invalid_request` | The body is larger than 4096 bytes. |
| `415` | `invalid_request` | The `Content-Type` is not `application/json`. |
| `429` | `too_many_requests`, with `retryAfterSeconds` | Pilot: the per-grant write limit. |

**Headers and cookies.** The `204` carries `Cache-Control: no-store` and no body. This route never sets a cookie.

**Side effects.** Adds one to the count for the card and event. Logs one line with the operation `event` and the state `counted`.

**Example.**

```sh
curl -i \
  -H 'Origin: http://127.0.0.1:3000' \
  -H 'Content-Type: application/json' \
  -d '{"cardId":"scarlett-2i2","event":"retailer_click"}' \
  http://127.0.0.1:3000/api/events
```

```http
HTTP/1.1 204 No Content
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cache-Control: no-store
```

## Metrics

### `GET /api/metrics`

**Purpose.** Returns the counts the server has kept since it started. The counts live in memory and reset on restart.

**Profiles and credentials.**

| Profile | Who may read |
|---|---|
| Local, container preview | Anyone who can reach the server. No credential. |
| Hosted | Any request with a valid `access` cookie |
| Pilot | Only a request with `Authorization: Bearer <operator token>`, where the token is `PILOT_OPERATOR_TOKEN`. The word `Bearer` may be in any letter case. A grant cookie is not accepted and not needed. |
| Vercel fixture preview | Nobody. The route answers `404`. |

**Request.** No body. No `Origin` header is needed.

**Responses.**

| Status | Body | When |
|---|---|---|
| `200` | The metrics object below | The caller may read the counts. |
| `401` | `access` | Hosted: no valid grant. Pilot: the bearer is missing or wrong. |
| `403` | `invalid_request` | Wrong `Host` |
| `404` | Empty | Vercel fixture preview |
| `405` | Text `Method not allowed`, `Allow: GET, HEAD` | Any other method |

**The metrics object.**

| Field | Type | Meaning |
|---|---|---|
| `since` | string | When counting started, as an ISO 8601 UTC timestamp. This is the server's start time. |
| `cards` | object | One key per card id that has at least one count. Each value maps an event name to a whole number. An event with no count is absent. |
| `pilotBudget` | object, optional | Present only in a live pilot. See below. |

**`pilotBudget`**

| Field | Type | Meaning |
|---|---|---|
| `limit` | number | `PILOT_REQUEST_LIMIT`: the most HTTP requests the server may send to the provider |
| `dispatched` | number | Requests sent so far, including session setup and shutdown |
| `remaining` | number | `limit` minus `dispatched` |
| `feedbackLimit` | number | `PILOT_FEEDBACK_LIMIT`: the most outcome reports the server may send |
| `feedbackDispatched` | number | Outcome reports sent so far |

**Headers and cookies.** JSON headers as above. No cookie is set.

**Side effects.** Logs one line with the operation `metrics` and the state `ok`. A `405` is not logged.

**Example.**

```sh
curl -s http://127.0.0.1:3000/api/metrics
```

After the examples above, with the store check run twice:

```json
{
  "since": "2026-12-06T20:17:49.457Z",
  "cards": {
    "scarlett-2i2": { "check": 2, "cache_reuse": 1, "retailer_click": 1 }
  }
}
```

In a pilot the operator sends the bearer. With `PUBLIC_HOST=<public-host>`:

```sh
curl -s -H 'Authorization: Bearer <operator-token>' https://<public-host>/api/metrics
```

### Metric event names

| Event | Counted by | Counted when |
|---|---|---|
| `check` | Server | A store check was accepted: the body was valid and the card exists. Counted before the lookup, so failed lookups count too. |
| `cache_reuse` | Server | A check was answered from a stored answer, or joined another check's provider call that then succeeded. Always counted together with a `check`. |
| `feedback` | Server | The provider acknowledged an outcome. Once per token, not per attempt or replay. |
| `retailer_click` | Browser | The shopper followed "Visit retailer". |
| `offer_click` | Browser | The shopper followed an offer link. |
| `deal_click` | Browser | The shopper followed a code-free store offer link. |
| `checkout_click` | Browser | The shopper followed the "View store offers" link built from `checkoutLink`. |

The browser can send only the four click events through [`POST /api/events`](#post-apievents).

## Access

### The access exchange

**Purpose.** In the hosted profile, a visitor opens a link that carries the shared access token once. The server swaps it for a grant cookie and redirects to the same page without the token.

**Profiles.** Hosted only. In a pilot the `access` query is ignored, and visitors use the passphrase form. In the local and preview profiles the query is ignored and the page is served as usual.

**Request.** `GET` or `HEAD` to any path other than `/health` and the four `/api/` routes, with the query parameter `access=<token>`, where the token is the value of `ACCESS_TOKEN`. No other header is needed. The token is not accepted in a POST query or body.

**Responses.**

| Status | Body | When |
|---|---|---|
| `303` | Empty | The token matches. A new grant is issued on every such request, whether or not the browser already holds one. |
| `401` | HTML access page | The token is wrong, empty or absent, and the request has no valid grant. All three cases return the same page. |
| `200` or `404` | The page, the asset or `Not found` | The token is wrong but the request carries a valid grant. The query is ignored. |
| `403` | JSON `invalid_request` | Wrong `Host` |

**Headers and cookies on `303`.**

| Header | Value |
|---|---|
| `Location` | The request path without the query, when the path is made only of `/` and segments of letters, digits and `. _ ~ -`. Otherwise `/`. |
| `Set-Cookie` | `access=<grant>; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Strict` |
| `Cache-Control` | `no-store` |
| `Strict-Transport-Security` | `max-age=31536000` |

The grant is 64 random hex characters. It is not the token. It is valid for 12 hours. After that every page answers `401` again and the visitor opens the access link again.

The exchange is not logged.

**Example, local fixture server.** The query is ignored:

```sh
curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:3000/?access=<token>'
```

```text
200
```

**Example, hosted profile.** To rehearse on one machine, start the server with `PUBLIC_HOST=<public-host> ACCESS_TOKEN=<token> npm start` and send the public host name in the `Host` header:

```sh
curl -i -H 'Host: <public-host>' 'http://127.0.0.1:3000/cards/scarlett-2i2?access=<token>'
```

```http
HTTP/1.1 303 See Other
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Strict-Transport-Security: max-age=31536000
Set-Cookie: access=<grant>; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Strict
Location: /cards/scarlett-2i2
Cache-Control: no-store
```

Later requests send the grant, and POSTs use the HTTPS origin:

```sh
curl -i -H 'Host: <public-host>' -H 'Cookie: access=<grant>' \
  -H 'Origin: https://<public-host>' -H 'Content-Type: application/json' \
  -d '{"cardId":"scarlett-2i2","event":"offer_click"}' \
  http://127.0.0.1:3000/api/events
```

The cookie is marked `Secure`, so a curl cookie jar will not send it over plain HTTP. Pass it in a `Cookie` header as shown. In production the visitor reaches the server through a TLS proxy at `https://<public-host>`. See [deployment](deployment.md).

### `POST /pilot/access`

**Purpose.** In a pilot, exchanges the passphrase for a grant cookie. The server shows the form itself: any page request without a valid grant answers `401` with it.

**Profiles.** Pilot only. In a pilot, a `GET` or `HEAD` to `/pilot/access`, for example a reopened or reloaded entry address, answers `303` with `Location: /` and `Cache-Control: no-store`, after the `Host` check. The page at `/` then shows the form, or the card for a browser that holds a grant. In other profiles the path is not a route: a `POST` answers `405` with `Allow: GET, HEAD`, and a `GET` answers `404`, or `401` in the hosted profile without a grant.

**The form.** The `401` page has the heading "Access required" and a form that posts to `/pilot/access`. It has no script and its own inline styles. It is sent with `Referrer-Policy: same-origin` and `Cache-Control: no-store`, and sets no cookie.

| Form field | Type | Meaning |
|---|---|---|
| `passphrase` | password input | What the visitor types. The server trims surrounding whitespace, then compares it with `ACCESS_TOKEN`. |
| `returnTo` | hidden input | Where to go after success. The server fills it with the path of the requested card, or `/`. |

**Request.**

| Requirement | Detail | Failure |
|---|---|---|
| Method | `POST`. A `GET` or `HEAD` is redirected to `/`, as described above. | `405`, `Allow: GET, HEAD, POST`, for any other method |
| `Origin` header | `https://<PUBLIC_HOST>` exactly | `403` |
| `Content-Type` header | `application/x-www-form-urlencoded` | `415` |
| Body size | At most 4096 bytes | `413` |
| Body | Exactly two fields, `passphrase` and `returnTo`. `returnTo` must be `/` or the exact path of a catalog card, such as `/cards/scarlett-2i2`. | `400` |

No grant is needed, and the request does not count against the write limit.

**Responses.**

| Status | Body | When |
|---|---|---|
| `303` | Empty | The passphrase matches, and either the browser already holds a valid grant or the pilot has grants left. `Location` is `returnTo`. |
| `303` | Empty | A `GET` or `HEAD`. `Location` is `/`. |
| `400` | JSON `invalid_request` | A field is missing, an extra field is present, or `returnTo` is not an allowed path. |
| `401` | The HTML form again, with "That passphrase did not match. Try again." | The passphrase is wrong. The typed value is not repeated in the page. |
| `403` | JSON `invalid_request` | Wrong `Host`, or a missing or wrong `Origin`. |
| `405` | JSON `invalid_request`, `Allow: GET, HEAD, POST` | The method is not `POST`, `GET` or `HEAD`. |
| `413` | JSON `invalid_request` | The body is larger than 4096 bytes. |
| `415` | JSON `invalid_request` | The `Content-Type` is not `application/x-www-form-urlencoded`. |
| `503` | HTML page "Pilot session is full" | The passphrase is right and the browser holds no valid grant, but the server has already issued `PILOT_GRANT_LIMIT` grants (default 25) since it started. |

A wrong passphrase is checked first, so it answers `401` even when the pilot is full, whatever cookie the browser sends. A rejected request does not use a grant.

**Repeated submission.** A correct passphrase from a browser that already holds a valid grant is answered with the same `303` to `returnTo`. The existing grant stays as it is, no new cookie is set, and the submission does not count against `PILOT_GRANT_LIMIT`, so an admitted guest who submits again after the pilot is full is redirected, not shown the `503` page. A browser whose grant has expired, or whose `access` cookie is unknown or malformed, gets a new grant that counts.

**Headers and cookies on `303`.** `Location: <returnTo>` and `Cache-Control: no-store`. A new grant also sets `Set-Cookie: access=<grant>; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax`. The grant lasts 12 hours.

The exchange is not logged.

**Example, local fixture server.** The route is not served:

```sh
curl -i -X POST http://127.0.0.1:3000/pilot/access
```

```http
HTTP/1.1 405 Method Not Allowed
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Allow: GET, HEAD
```

**Example, pilot profile.** To rehearse on one machine, start the server with the pilot settings from [configuration](configuration.md) and send the public host name in the `Host` header:

```sh
curl -i -H 'Host: <public-host>' -H 'Origin: https://<public-host>' \
  --data-urlencode 'passphrase=<token>' \
  --data-urlencode 'returnTo=/cards/scarlett-2i2' \
  http://127.0.0.1:3000/pilot/access
```

```http
HTTP/1.1 303 See Other
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Strict-Transport-Security: max-age=31536000
Set-Cookie: access=<grant>; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax
Location: /cards/scarlett-2i2
Cache-Control: no-store
```

The [demo runbook](demo-runbook.md) walks through the same steps in a browser.

## Error codes

These are the values of `error` in the [error body](#error-body).

| `error` | Status | Meaning | `retryAfterSeconds` | What the shopper reads after a check |
|---|---|---|---|---|
| `invalid_request` | `400` | Malformed body, wrong keys or wrong value types | Never | "This savings check could not start. Reload the page to try again." |
| | `403` | Wrong `Host`, or a missing or wrong `Origin` | Never | Same |
| | `404` | Unknown `cardId` | Never | Same |
| | `405` | Wrong method on a POST route | Never | Same |
| | `413` | Body larger than 4096 bytes | Never | Same |
| | `415` | Wrong `Content-Type` | Never | Same |
| `access` | `401` | The gate refused the request: no valid grant on an API route, or a missing or wrong operator bearer on pilot metrics | Never | "Your access to this page has ended. Open your access link again." In a pilot: "... Reload this page and enter the passphrase again." |
| | `403` | The provider refused access, or the server has no usable provider key (store check only) | Never | "Store checks require SimplyCodes access." |
| `rate_limited` | `429` | The provider is limiting requests, or the server is holding lookups after the provider rate-limited one (store check only) | Present when the provider gave a delay, as whole seconds of zero or more. Always present while the server holds lookups, as the remaining whole seconds. Absent otherwise. | "SimplyCodes is limiting store checks." With a delay: "Try again in N seconds." |
| `too_many_requests` | `429` | Pilot: the grant sent more than 30 POSTs in 60 seconds | Always present. From 1 to 60: the seconds until the oldest counted request leaves the window. | "Too many requests from this page. Try again shortly." |
| `pilot_budget_exhausted` | `429` | Live pilot: the provider request budget is spent (store check only) | Never | "This pilot has used its store checks for now. You can still visit the retailer." |
| `unavailable` | `502` | The provider failed or its answer did not pass validation. Also any unexpected server error. | Never | "The store check is unavailable. You can still visit the retailer." |
| | `504` | The provider did not answer within the deadline (store check only) | Never | Same |

When `retryAfterSeconds` is present the response also carries a `Retry-After` header with the same number. After `rate_limited` or `too_many_requests` with a delay, the reader keeps the check button disabled for that many seconds.

The outcome route reports provider-side results as [receipt statuses](#receipt-statuses), not as these codes. On that route a `429` is either `{"status":"not_sent"}` or the `too_many_requests` error. They are told apart by the body.

How to exercise each response is covered in [testing and validation](testing-and-validation.md). What the provider allows and how to handle its refusals is covered in [provider access](provider-access.md). The promises behind these rules are in [product rules](product-rules.md).

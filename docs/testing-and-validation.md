# Testing and validation

This guide covers the automated tests, the manual checks for each way of running the card, and the checklist to complete before a demo or pilot.

To just run the card, see the [README](../README.md). The rules these checks protect are the [product rules](product-rules.md), and [architecture](architecture.md) says where each rule is enforced. For what the routes return field by field, see the [API reference](api.md). For the settings used below, see [configuration](configuration.md).

Conventions used in every procedure:

- Run commands from the repository root with Node 24 (`node --version` prints `v24.x`).
- The server is on port 3000 unless a step says otherwise. Set `PORT` to change it, and change `BASE` in the commands to match.
- Values such as `example-passphrase-not-secret-0001` are placeholders of valid length. They are not secrets. Never paste a real key, passphrase or operator token into a command you will share.
- Expected output is what the author observed. Times, dates, session IDs and durations differ on each run.

## What was run for this guide

The procedures were run on December 6, 2026, on Linux with Node 24.23.0, npm 11.21.3 and curl 8.5.0, against the code as imported that day. Servers were started on spare ports, not on 3000.

| Procedure | Status |
|---|---|
| `npm ci`, `npm run check`, `npm test` (section 1) | Run. `npm ci` was run as `npm ci --ignore-scripts`. |
| Running one file or one test by name (section 2) | Run. |
| Fixture mode with curl, including every negative check (section 4) | Run. |
| `scripts/validate-fixture.sh`, passing and failing (section 4) | Run. |
| Browser walkthrough (section 4) | Run in headless Chromium with Playwright 1.63.0 at 1440x900 and 390x844. Items not run are marked in the checklist. |
| Hosted profile with curl (section 5) | Run, in fixture mode. |
| Pilot profile with curl (section 5) | Run, in fixture mode. |
| Hosted and pilot profiles in a browser through a TLS proxy | Not run. |
| Live store check against the provider (section 6) | Not run by the author of this guide. The importer ran two live checks the same day on the same code; the results are recorded at the start of section 6. The steps in 6.2 to 6.5 were not replayed word for word. |
| Live-mode drill: missing key (section 6) | Run. The code path makes no outbound request; a guard that records any outbound request recorded none. |
| Live-mode drill: pilot allowance of zero (section 6) | Run, with a placeholder key. Same guard, no outbound request. |
| Docker image (section 7) | Not run on the authoring machine (no Docker daemon). The image's settings were run without a container. |
| GitHub Actions workflow (section 1) | Not run. Described from `.github/workflows/test.yml`. |

## 1. Quick start

```sh
npm ci
npm run check
npm test
```

| Command | What it proves | Expected result | Time observed |
|---|---|---|---|
| `npm ci` | The exact dependency versions in `package-lock.json` install. There is no build step. | `added 98 packages, and audited 99 packages`, exit status 0 | 2 s with a warm npm cache |
| `npm run check` | `tsc --noEmit` finds no type error in `src/`, and `node --check` finds no syntax error in the browser script `src/reader/client.js`. | Only the two script header lines, exit status 0 | 2 s |
| `npm test` | All behavior tests pass, offline. | Passed count equals test count, with zero failures and skips. | About five seconds on the reference machine |

`npm run check` type-checks `src/` only (`tsconfig.json` includes `src`). Test files are not type-checked. Node removes their type annotations when it runs them, so a type mistake in a test shows up only if it changes what the test does.

Expected output of `npm run check`:

```
> productai-publisher-card@0.1.0 check
> tsc --noEmit && node --check src/reader/client.js
```

Expected output of `npm test`, shortened:

```
> productai-publisher-card@0.1.0 test
> node --test test/*.test.ts

✔ a second lookup within the lifetime makes no provider call and keeps the first fetch time (2.237408ms)
✔ the merchant is matched without regard to case (0.306898ms)
{"operation":"lookup","durationMs":2,"state":"offers","status":200}
...
✔ an abandoned discovery can still terminate its negotiated remote session (100.992699ms)
ℹ tests 236
ℹ suites 0
ℹ pass 236
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 4019.142418
```

Node's total includes subtests. The JSON lines mixed into the output are request logs from the local test servers.

### What CI runs

`.github/workflows/test.yml` runs on every push and pull request, on `ubuntu-latest`, with read-only repository permission:

1. Check out the code.
2. Install the Node version named in `.nvmrc` (24), with the npm cache.
3. `npm ci`
4. `npm run check`
5. `npm test`

CI needs no secret and makes no provider call. It does not build the Docker image, run `scripts/validate-fixture.sh` or open a browser. Do those by hand with sections 4 and 7.

## 2. Test suite map

| File | Tests | ID prefixes | Behavior it guards |
|---|---|---|---|
| `test/cache.test.ts` | 22 | none | Answer reuse (`src/deals/cache.ts`): the lifetime and its exact boundary, one stored answer per store, errors never stored, concurrent checks sharing one provider call, each caller getting its own copy, `0` turning reuse off. |
| `test/deals.test.ts` | 36 (43 with subtests) | B2, B3 | The live MCP client and answer mapping (`src/deals/live.ts`, `src/deals/result.ts`) through a stubbed transport: tool discovery, the lookup request, verdict-to-state mapping, rejection of malformed answers, accepted spellings of the store domain, error codes without retries, the hold after a rate limit, the single deadline with no cancellation request after it, the pilot request allowance, the wait for a feedback place, feedback receipts, offer terms and code-free store offers. |
| `test/feedback.test.ts` | 4 | none | Feedback tokens (`src/feedback.ts`): bound to one reader, expire after 30 minutes, at most one provider write, replayed and conflicting submissions. |
| `test/hosted.test.ts` | 19 | B6, C1, C2 | The hosted gate: host and origin checks, the access link, grants and their 12-hour expiry, `Secure` cookies, startup refusals. The pilot profile: passphrase form, a repeated passphrase from an admitted browser, a `GET` of the entry address, grant limit, operator-only metrics, per-grant write limit, feedback ceiling. One test without an ID covers the fixture preview host. |
| `test/http.test.ts` | 8 | A1, A6, B5 | Routes and methods, rejection of bad input before any lookup, the 4096-byte body limit, cross-origin refusal, the card index and card pages. |
| `test/metrics.test.ts` | 7 | B4 | Per-card counts for checks, reuse, feedback and clicks, validation of click events, the log line format, and that no shopper identifier reaches the counts or the log. |
| `test/milestone.test.ts` | 9 (20 with subtests) | A3, A4, A5, A7, A8 | End-to-end acceptance over HTTP with a stubbed adapter: offer order and links, every evidence state, error codes staying in live mode, token scope, and exactly one write per confirmed outcome. |
| `test/pilot-settings.test.ts` | 4 | none | Pilot startup rules (`src/pilot.ts`): `PILOT_MODE` values, pilot settings set without `PILOT_MODE`, distinct passphrase, operator token and provider key, whole-number limits, and a fixture pilot that needs no key. |
| `test/reader.test.ts` | 43 (50 with subtests) | none | The page HTML and the browser script's rendering functions, run in Node without a browser: wording for each state and error, escaping of provider text, links, offer terms, dates and time zones, the reuse line, the feedback form, click counting. |
| `test/session.test.ts` | 7 | none | The shared MCP session: calls that arrive while it is opening, per-call deadlines, an abandoned open, the standing event stream, bounded cleanup. Uses real timers and is the slowest file (about 2.3 s). |
| `test/fixtures/http.ts` | helper | | Starts the application on a free loopback port and sends requests to it. See section 3. |
| `test/fixtures/checkout.ts` | helper | | Synthetic provider answers and the results the application should map them to. See section 3. |

Counts come from running each file with `node --test` and reading its `tests` line.

### The ID prefixes

Some top-level test names start with an ID such as `A3`, `B6` or `C1`. The [design record](design-record/README.md) maps A cases to the [milestone one acceptance cases](design-record/milestone-one/delivery.md), B cases to [milestone two](design-record/milestone-two/plan.md) and C cases to [milestone three](design-record/milestone-three/plan.md). The tests describe the current behavior.

| ID | Subject in the design record | Test files that use it |
|---|---|---|
| A1 | `GET` and `HEAD` on `/` and `/health`, unknown paths, unsupported methods; a page load makes no provider call | `http` |
| A3 | Offers shown in the provider's order with source, scope, dates and exact links | `milestone` |
| A4 | Stale, empty, scoped-negative, withheld, untested and unresolved answers, each shown as itself | `milestone` |
| A5 | Access, rate-limit, timeout and malformed-answer errors, with no automatic retry | `milestone` |
| A6 | Inert provider text, and extra client input rejected before a lookup | `http` |
| A7 | No provider write in fixture mode or for a missing, expired or wrong-reader token | `milestone` |
| A8 | One provider write per confirmed outcome, with replay, concurrency and uncertainty handled | `milestone` |
| B2 | Offer terms: minimum order and end date | `deals` |
| B3 | Code-free store offers | `deals` |
| B4 | Per-card counts and `GET /api/metrics` | `metrics` |
| B5 | Several cards: the index, `/cards/<id>`, and a check that names its card | `http` |
| B6 | Hosted mode | `hosted` |
| C1 | Guest entry by passphrase and operator access | `hosted` |
| C2 | Bounded live traffic in a pilot | `hosted` |

A2, A9, A10, B1, C3 and C4 are defined in the design record but appear in no test name. The other 109 top-level tests have no prefix.

### Run one file or one test

One file:

```sh
node --test test/http.test.ts
```

```
✔ A1 reader and health routes preserve GET, HEAD, 404 and 405 without a lookup (49.223075ms)
...
ℹ tests 8
ℹ pass 8
ℹ fail 0
```

Tests whose name matches a pattern, in one file. The pattern is a regular expression:

```sh
node --test --test-name-pattern="^C1 " test/hosted.test.ts
```

```
ℹ tests 5
ℹ pass 5
```

One test by part of its name:

```sh
node --test --test-name-pattern="a reused result identifies reuse" test/reader.test.ts
```

```
✔ a reused result identifies reuse and preserves its original check time (3.925062ms)
ℹ tests 1
```

All tests with one ID, across the suite:

```sh
node --test --test-name-pattern="^A6 " test/*.test.ts
```

```
✔ test/cache.test.ts (182.702397ms)
...
✔ A6 both JSON routes reject invalid requests before reaching the adapter (65.246069ms)
✔ A6 a browser on another origin cannot check offers or send feedback (15.379215ms)
...
ℹ tests 11
ℹ pass 11
```

Three things to know:

- Across several files, each file with no matching test is listed as one passing line and counted. The `11` above is 2 matching tests plus 9 files.
- A pattern that matches a parent test also runs its subtests. `"^A5 "` in `test/milestone.test.ts` reports 5 tests: the parent and its four status cases.
- `npm test -- --test-name-pattern="..."` does not filter. The option lands after the file list and every test runs. Call `node --test` directly, with the option before the files.

## 3. How the tests are built

### Fixtures

`test/fixtures/http.ts`:

| Export | What it does |
|---|---|
| `startApp(t, options)` | Calls `createApp` from `src/app.ts`, listens on a free port on `127.0.0.1`, and closes the server when the test ends. Unless the test passes `cards`, the catalog is the first shipped card alone, so `/` is that card's page. |
| `visit()` | `GET /`, asserts a 200 HTML page and an `HttpOnly`, `SameSite` reader cookie, and returns the cookie and the HTML. |
| `post(path, body, cookie)` | Sends JSON with the matching `Origin` header and an optional cookie. |
| `raw(path, options)` | Sends a request through `node:http` with any `Host` header. `fetch` does not allow setting `Host`, so host checks and all hosted and pilot tests use this. |
| `readJson(response, status)` | Asserts the status, a JSON content type and `Cache-Control: no-store`, then returns the body. |
| `scarlett`, `secondCard` | The first shipped card's ID, and a second example card on `example.net`. |

`test/fixtures/checkout.ts`:

| Export | What it is |
|---|---|
| `checkoutEnvelope` | A provider answer in the `axioms/1` shape with two offers. Every value is synthetic. |
| `expectedCheckout` | What `src/deals/result.ts` should map that answer to. |
| `exampleLookup` | A fixture-mode answer as the HTTP route returns it, with `checkedAt` and null feedback tokens. |
| `liveShapeEnvelope`, `expectedLiveShape` | A fuller answer modelled on the shape observed from the provider on December 5, 2026, with offer terms and code-free deals, and its mapping. Every value is synthetic. |
| `revealUrl`, `storeUrl`, `offerRef` | The example links and the synthetic code reference used above. |

### The provider is stubbed at two levels

1. **At the adapter interface.** `createApp` takes a `deals` object with `lookup` and `report` (`Deals` in `src/contract.ts`). HTTP tests pass a small recording object (`recordCalls()`, `recordingDeals()`), then assert which stores were looked up and how many writes happened. A test that expects a request to be refused asserts that the list of lookups is still empty.
2. **At the transport.** `createLiveDeals(apiKey, { fetch, timeoutMs, budget })` in `src/deals/live.ts` takes the `fetch` function it uses for every provider request. `transportStub()` in `test/deals.test.ts` and `providerStub()` in `test/session.test.ts` supply one. The real MCP SDK client runs against it. The stub answers `initialize` with a session ID, `notifications/initialized`, `tools/list` and `tools/call`, refuses the standing `GET` with 405 and accepts `DELETE`. It asserts the endpoint URL, the `Authorization: Bearer example-only` header and `redirect: 'error'`, and records each method so a test can count requests.

Every `createLiveDeals` call in `test/` passes `fetch`. That is what keeps the suite offline.

### The clock is injected

`createApp({ now })`, `cachedDeals(adapter, { now })`, `new Feedback(now)` and `new Metrics(now)` all take a clock. Tests hold a number and move it forward to cross a boundary exactly: 12 hours for a grant, 30 minutes for a feedback token, 60 seconds for the pilot write window, the reuse lifetime to the millisecond. The rendering functions take the time and time zone as arguments: `renderLookup(lookup, now, timeZone)`.

Two files use other timing tools. `test/reader.test.ts` uses `t.mock.timers` for the retry countdown. `test/session.test.ts` uses real timeouts of about 100 ms, set through `timeoutMs`.

### Hosted and pilot servers in tests

`startHosted()` in `test/hosted.test.ts` calls `startApp` with `hosted: { host: 'cards.example.com', token }` and an injected clock, and captures `console.info` so a test can assert that no token, grant or session ID was logged. It sends requests with `raw()`, a `Host: cards.example.com` header and an `Origin: https://cards.example.com` header. No TLS is involved: the application expects a TLS-terminating proxy in front of it and trusts the `Host` header it receives. `startPilot()` adds `pilot: { operatorToken, grantLimit: 2, feedbackEnabled: true, budgetSnapshot }`, with `enter()` to post the passphrase form and `admit()` to return a grant cookie. Section 5 uses the same technique by hand.

Startup rules in `src/server.ts` are tested by running `node src/server.ts` as a child process with `PORT=1` and a minimal environment, and asserting that it exits with the expected message. A configuration that is wrongly accepted still cannot bind port 1.

The browser script is tested without a browser. `src/reader/client.js` exports its rendering functions, which return HTML strings, and its event handlers are given small hand-built stand-ins for DOM nodes.

### Rules for adding a test

1. **Stay offline.** Pass a `deals` object to `createApp`, or pass `fetch` to `createLiveDeals`. Never construct the live client without an injected `fetch`.
2. **Never use a real provider answer or key.** Build on `test/fixtures/checkout.ts`. The transport stub expects the placeholder key `example-only`.
3. **Keep secrets out of fixtures.** No real key, passphrase, coupon code, code reference or attributed link. Use values that are plainly synthetic, such as `synthetic-offer-a`.
4. **Use reserved example domains.** `example.com`, `example.net` and names under `.example`. The shipped catalog in `src/cards.ts` names a real product and retailer; a test may assert those strings but must never fetch them.
5. **Guard one behavior that can regress.** Name the test after the behavior. Where the behavior is "no call was made", assert the recorded calls.
6. **Start servers with `startApp`.** It picks a free loopback port and closes the server for you. Never listen on a fixed port.
7. **Move the clock, do not wait.** Inject `now` and step it across the boundary.
8. **Assert on the log when privacy is the point.** Capture `console.info` with `t.mock.method` and check that the value is absent.
9. **Use an ID prefix only for a case in the design record.**
10. **Run the file.** `npm run check` does not type-check tests.

For where a change needs a test, see the "Where things go" list in [`AGENTS.md`](../AGENTS.md).

## 4. Manual validation, fixture mode

Fixture mode serves labelled example data and never contacts the provider. It is the default.

### 4.1 Start the server

1. In one terminal:

   ```sh
   DEALS_MODE=fixture npm start
   ```

   ```
   > productai-publisher-card@0.1.0 start
   > node --env-file-if-exists=.env src/server.ts

   .env not found. Continuing without it.
   Listening on http://127.0.0.1:3000 (fixture)
   ```

   The `.env not found` line appears only when there is no `.env` file. A value given on the command line wins over the same name in `.env`, so `DEALS_MODE=fixture` here keeps the server in fixture mode even if `.env` says `live`.

2. Leave it running. Stop it with Ctrl-C when you finish.

### 4.2 HTTP checks with curl

Run these in a second terminal, in order.

1. Set the address and two temporary files.

   ```sh
   BASE=http://127.0.0.1:3000
   JAR=$(mktemp)
   PAGE=$(mktemp)
   ```

2. Health check.

   ```sh
   curl -si $BASE/health
   ```

   ```
   HTTP/1.1 200 OK
   X-Content-Type-Options: nosniff
   Referrer-Policy: no-referrer
   Content-Type: application/json; charset=utf-8
   Cache-Control: no-store

   {"status":"ok"}
   ```

3. The index carries the **Example data** label and lists the cards.

   ```sh
   curl -s $BASE/ | grep -oE '<span class="fixture-label">[^<]*</span>|href="/cards/[^"]*"'
   ```

   ```
   <span class="fixture-label">Example data</span>
   href="/cards/scarlett-2i2"
   href="/cards/scarlett-solo"
   ```

   The shipped catalog has two cards, so `/` is an index. With a catalog of one card, `/` shows that card.

4. Open a card page, keeping the `reader` cookie it sets.

   ```sh
   curl -s -c "$JAR" -D - -o "$PAGE" $BASE/cards/scarlett-2i2 | grep -iE '^(HTTP|set-cookie)'
   grep -oE '<span class="fixture-label">[^<]*</span>|data-card-id="[^"]*" data-mode="[^"]*"' "$PAGE"
   ```

   ```
   HTTP/1.1 200 OK
   Set-Cookie: reader=<session id>; Path=/; HttpOnly; SameSite=Strict
   data-card-id="scarlett-2i2" data-mode="fixture"
   <span class="fixture-label">Example data</span>
   ```

5. Make a store check. The request needs the JSON body, the JSON content type and an `Origin` header that matches the address you called.

   ```sh
   curl -s -b "$JAR" -H "Origin: $BASE" -H 'Content-Type: application/json' \
     -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check
   ```

   Status 200. The body is one line; it is shown here indented:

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
       { "title": "Example offer A", "testStatus": "green", "testedAt": "2026-11-29T12:00:00Z",
         "destination": "https://example.com/reveal?a=2&a=1&ref=x%2Fy", "linkKind": "reveal_code",
         "percentOff": 15, "minimumSpendCents": 19900, "endsOn": null, "feedbackToken": null },
       { "title": "Example offer B", "testStatus": "yellow", "testedAt": null,
         "destination": "https://example.com/store", "linkKind": "store_page",
         "percentOff": null, "minimumSpendCents": null, "endsOn": "2026-12-31", "feedbackToken": null }
     ],
     "deals": [
       { "title": "Example clearance page", "percentOff": null, "amountOffCents": null,
         "minimumSpendCents": null, "startsOn": null, "endsOn": null,
         "destination": "https://example.com/clearance" }
     ],
     "checkedAt": "2026-12-06T20:15:50.794Z"
   }
   ```

   Check for: `mode` is `fixture`, `state` is `offers`, two offers, one code-free deal, every link on `example.com`, and every `feedbackToken` null. `checkedAt` is the time of this check.

   The cookie is optional for a check: without one, the response sets a new `reader` cookie. It matters in live mode, where a feedback token works only with the reader cookie it was issued to.

6. Repeat the check. The answer is reused.

   ```sh
   curl -s -b "$JAR" -H "Origin: $BASE" -H 'Content-Type: application/json' \
     -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check | grep -o '"checkedAt":"[^"]*".*'
   ```

   ```
   "checkedAt":"2026-12-06T20:15:50.794Z","reused":true}
   ```

   The body is the same as in step 5, with the same `checkedAt`, plus `"reused":true`. Reuse lasts `LOOKUP_CACHE_SECONDS` (900 by default) and is per store. Both shipped cards sell at the same store, so the first check of `scarlett-solo` after this one is also reused.

7. Send a click event.

   ```sh
   curl -si -H "Origin: $BASE" -H 'Content-Type: application/json' \
     -d '{"cardId":"scarlett-2i2","event":"retailer_click"}' $BASE/api/events
   ```

   ```
   HTTP/1.1 204 No Content
   ```

   The body is empty. The accepted events are `retailer_click`, `offer_click`, `deal_click` and `checkout_click`.

8. Read the counts.

   ```sh
   curl -s $BASE/api/metrics
   ```

   ```
   {"since":"2026-12-06T20:15:36.283Z","cards":{"scarlett-2i2":{"check":2,"cache_reuse":1,"retailer_click":1}}}
   ```

   `since` is when the server started. Counts are held in memory and reset on restart.

9. Read the server's terminal. Each API request wrote one line, and nothing in a line identifies the shopper.

   ```
   {"operation":"lookup","durationMs":4,"state":"offers","status":200}
   {"operation":"lookup","durationMs":0,"state":"offers","status":200}
   {"operation":"event","durationMs":0,"state":"counted","status":204}
   {"operation":"metrics","durationMs":0,"state":"ok","status":200}
   ```

   Only the four API routes are logged. Page views, the stylesheet, the script and `/health` are not.

### 4.3 Negative checks

Each of these must be refused. None reaches the offer lookup, so none adds to the `check` count.

```sh
show() { curl -s -o - -w '  -> %{http_code}\n' "$@"; }
J='Content-Type: application/json'
CHECK=$BASE/api/offers/check

show -H 'Origin: https://example.com' -H "$J" -d '{"cardId":"scarlett-2i2"}' $CHECK        # wrong Origin
show -H "$J" -d '{"cardId":"scarlett-2i2"}' $CHECK                                        # no Origin
show -H "Origin: $BASE" -H "$J" -d '{"cardId":"missing"}' $CHECK                          # unknown card
show -H "Origin: $BASE" -H "$J" -d '{"cardId":"scarlett-2i2","merchant":"example.net"}' $CHECK   # extra key
show -H "Origin: $BASE" -H "$J" -d '{' $CHECK                                             # bad JSON
show -H "Origin: $BASE" -H 'Content-Type: text/plain' -d '{"cardId":"scarlett-2i2"}' $CHECK      # wrong content type
printf '%5000s' '' | show -H "Origin: $BASE" -H "$J" --data-binary @- $CHECK              # oversized body
show -H 'Host: example.com' $BASE/health                                                  # wrong Host
show $CHECK                                                                               # GET on a POST route
show -H "Origin: $BASE" -H "$J" -d '{"cardId":"scarlett-2i2","event":"made_up"}' $BASE/api/events   # unknown event
show -X PUT $BASE/health                                                                  # PUT on a GET route
show $BASE/missing                                                                        # unknown path
```

Observed results:

| Check | Status | Body |
|---|---|---|
| Wrong `Origin` | 403 | `{"mode":"fixture","error":"invalid_request"}` |
| No `Origin` | 403 | `{"mode":"fixture","error":"invalid_request"}` |
| Unknown card | 404 | `{"mode":"fixture","error":"invalid_request"}` |
| Extra key | 400 | `{"mode":"fixture","error":"invalid_request"}` |
| Bad JSON | 400 | `{"mode":"fixture","error":"invalid_request"}` |
| Wrong content type | 415 | `{"mode":"fixture","error":"invalid_request"}` |
| Body over 4096 bytes | 413 | `{"mode":"fixture","error":"invalid_request"}` |
| Wrong `Host` | 403 | `{"mode":"fixture","error":"invalid_request"}` |
| `GET` on a `POST` route | 405, with `Allow: POST` | `{"mode":"fixture","error":"invalid_request"}` |
| Unknown event name | 400 | `{"mode":"fixture","error":"invalid_request"}` |
| `PUT` on a `GET` route | 405, with `Allow: GET, HEAD` | `Method not allowed` (plain text) |
| Unknown path | 404 | `Not found` (plain text) |

Also observed: `curl -d` with no `Content-Type` header sends form encoding and gets 415. A `Host` with the wrong port, such as `127.0.0.1:8080` sent to a server on 3000, gets 403. `http://localhost:3000` is accepted as well as `http://127.0.0.1:3000`, but `Origin` must use the same name as the address called.

Clean up when done:

```sh
rm -f "$JAR" "$PAGE"
```

### 4.4 The validation script

`scripts/validate-fixture.sh` runs the checks of 4.2 and 4.3 with curl against a fixture server that is already running. It prints `PASS` or `FAIL` for each check and exits with a non-zero status if any check fails. It needs bash, curl, sed and grep.

```sh
scripts/validate-fixture.sh                         # http://127.0.0.1:3000
scripts/validate-fixture.sh http://127.0.0.1:8080   # another address
```

```
Fixture validation of http://127.0.0.1:3000
PASS  GET /health -> 200 {"status":"ok"}
PASS  GET / -> 200 with the "Example data" label
PASS  GET /cards/scarlett-2i2 -> 200, card scarlett-2i2, data-mode="fixture"
PASS  the card page sets an HttpOnly, SameSite reader cookie
PASS  GET /style.css -> 200 text/css
PASS  GET /client.js -> 200 text/javascript
PASS  check from another Origin -> 403
PASS  check with no Origin -> 403
PASS  check for an unknown card -> 404
PASS  check with an extra key -> 400
PASS  check with malformed JSON -> 400
PASS  check sent as text/plain -> 415
PASS  check with a 5000-byte body -> 413
PASS  GET /health with another Host -> 403
PASS  GET /api/offers/check -> 405
PASS  GET /api/offers/check names Allow: POST
PASS  click with an unknown event name -> 400
PASS  PUT /health -> 405, Allow: GET, HEAD
PASS  GET /no-such-page -> 404
PASS  GET /api/metrics -> 200 with since and cards
PASS  store check -> 200, fixture, state offers, 2 offers on example.com, no feedback tokens
PASS  store check carries checkedAt
PASS  repeat check -> 200, reused, same checkedAt
PASS  click event -> 204 with an empty body
PASS  metrics for scarlett-2i2: check 0 -> 2, cache_reuse 0 -> 1, retailer_click 0 -> 1
25 passed, 0 failed
```

| Exit status | Meaning |
|---|---|
| 0 | Every check passed. |
| 1 | A check failed, or the server could not be reached. |
| 2 | The script refused to run. |

**It refuses to run against anything but a fixture server.** It sends only `GET` requests until `/` has shown the **Example data** label and the card page has shown `data-mode="fixture"`. A `GET` never calls the provider. If either marker is missing it stops before sending any `POST`, so it cannot spend a provider call. As a second lock, it stops if any reply says `"mode":"live"`.

Options, as environment variables:

| Variable | Default | Use |
|---|---|---|
| `EXPECT_REUSE` | `1` | Set to `0` for a server started with `LOOKUP_CACHE_SECONDS=0`. The repeat check must then not be reused. |
| `TIMEOUT` | `10` | Seconds allowed for each request. |

The script picks the first card on the index, or the card at `/` when the catalog has one card. It can be run repeatedly against the same server; it compares counts before and after.

What it does on failure, as observed:

- No server on the port:

  ```
  Fixture validation of http://127.0.0.1:3000
  FAIL  cannot reach http://127.0.0.1:3000
        curl: (7) Failed to connect to 127.0.0.1 port 3000 after 0 ms: Couldn't connect to server
  Start a fixture server first: DEALS_MODE=fixture npm start
  ```

  Exit status 1.

- A wrong expectation (`EXPECT_REUSE=0` against a server with reuse on):

  ```
  FAIL  repeat check
        EXPECT_REUSE=0 expects a fresh answer, but the server reused one; got 200: ...
  24 passed, 1 failed
  ```

  Exit status 1.

- A live-mode server (started with no key, see section 6):

  ```
  PASS  GET /health -> 200 {"status":"ok"}
  REFUSED  GET / returned 200 without the "Example data" label. The server is not a local fixture server (live mode, a hosted or pilot gate, a wrong Host, or another application). No POST request was sent.
  ```

  Exit status 2. The server log showed no lookup.

- A hosted server called on its loopback address: `/health` fails with 403, then the same refusal, exit status 2.

The script covers the local profile and the Docker preview. It does not cover the hosted or pilot profiles (section 5) or anything in a browser (4.5).

### 4.5 Browser walkthrough

Open `http://127.0.0.1:3000/` with the fixture server running. The "Result" column records what the author ran in headless Chromium. Repeat it by hand in the browsers you support.

Dates in the example data are fixed. From January 1, 2027 (UTC), "Example offer B" reads **Ended Dec 31, 2026**, its row is marked **Ended**, and the summary line becomes "The one current offer passed its last checkout test. 1 offer has ended." The expected text below is as observed on December 6, 2026.

At 1440x900, JavaScript on:

| # | Do | Expect | Result |
|---|---|---|---|
| 1 | Open `/`. | Title "Recommendations \| Product.ai". The **Example data** label in the masthead. Two cards: Focusrite Scarlett 2i2 (4th Generation) and Focusrite Scarlett Solo (4th Generation). | Pass |
| 2 | Choose the Scarlett 2i2 card. | Its page at `/cards/scarlett-2i2`: the product name as the heading, "Why we picked it" with the claim, a **Manufacturer specifications** link, **Visit retailer**, and an enabled **Check store savings** button. Under "Store savings": "Preview a store-level offer check." The status line is empty. The **Example data** label is still shown. | Pass |
| 3 | Choose **Check store savings**. | While waiting: the button reads "Checking…" and cannot be used, the status reads "Checking store savings…", and three placeholder rows show. | Pass (response delayed by 600 ms to observe it) |
| 4 | Read the result. | Status: "2 code offers and 1 code-free store offer found." Then "SimplyCodes demonstration with example data" and "Savings checks cover the store. Confirm whether this product qualifies at checkout." Then "1 of 2 offers passed their last checkout test." and "Offer links open in a new tab." | Pass |
| 5 | Read the offers. | In order: (1) "Last test worked", "Tested Nov 29, 2026, 12:00 PM UTC" (times use the browser's time zone; the test browser was on UTC), **Example offer A**, "15% off", "Minimum order $199.00", link **View offer**. (2) "Mixed or uncertain test results", "Test date unavailable", **Example offer B**, "Ends Dec 31, 2026", link **View store offers**. | Pass |
| 6 | Read "Other store offers". | "These example offers have not been tested at checkout." One row: "Not tested", **Example clearance page**, link **View offer**. | Pass |
| 7 | Look for a code, a price or a feedback form. | None. Fixture mode never shows "Share checkout outcome". | Pass (no feedback form in the page) |
| 8 | Open **About this check**. | It starts closed. Inside: Store "example.com", Source "Local example data for a SimplyCodes check", Last verified "Nov 30, 2026, 6:00 PM UTC", a "Checked" time of now, and "Illustrative store-level evidence." | Pass |
| 9 | Choose **Check store savings** again. | Status: "Previous answer reused. 2 code offers and 1 code-free store offer found." A "Checked" line with the time of the first check appears above the summary. | Pass |
| 10 | Choose **View offer** on Example offer A. | A new tab opens to `https://example.com/reveal?a=2&a=1&ref=x%2Fy`. The link has `target="_blank"` and `rel="noopener"`. `/api/metrics` then shows `offer_click` 1 for the card. | Pass (the outbound request was blocked in the test browser; the count was read) |
| 11 | Scroll to the end of the page. | The masthead stays at the top of the window, so the **Example data** label stays visible. | Pass |
| 12 | Open the browser console. | No errors. | Pass |

With JavaScript off:

| # | Do | Expect | Result |
|---|---|---|---|
| 13 | Open `/cards/scarlett-2i2`. | The product name, the claim, **Manufacturer specifications** and **Visit retailer** are present and their links work. | Pass (links read, not followed) |
| 14 | Look at **Check store savings**. | The button is disabled, and the page says "Turn on JavaScript to check store offers." | Pass |

At 390x844:

| # | Do | Expect | Result |
|---|---|---|---|
| 15 | Open `/`, then the card page. | No horizontal scrolling on either. | Pass (page width equals window width) |
| 16 | Choose **Check store savings**. | Results as above, still with no horizontal scrolling. **Visit retailer** and **Check store savings** are full-width, one above the other, and each control is 48 px tall. | Pass |

Keyboard only, at 1440x900:

| # | Do | Expect | Result |
|---|---|---|---|
| 17 | On `/`, press Tab three times. | Focus moves to the Product.ai wordmark, then the first card, then the second. Each has a visible 3 px focus ring; on a card the ring is drawn around the whole entry. | Pass |
| 18 | With focus on the first card, press Enter. | The card page opens. | Pass |
| 19 | Press Tab five times. | Focus order: wordmark, **All recommendations**, **Manufacturer specifications**, **Visit retailer**, **Check store savings**. Each has a visible focus ring. | Pass |
| 20 | Press Enter on **Check store savings**. | The check runs. Focus stays on the button. | Pass |
| 21 | Press Tab. | Focus moves through the results in order: the Example offer A link, the Example offer B link, the clearance page link, **About this check**. Each link's accessible name includes the offer title, for example "View offer: Example offer A". | Pass |
| 22 | Move focus back to the button and press Space. | The check runs again. | Pass |

Not run by the author of this guide:

| # | Do | Expect |
|---|---|---|
| 23 | Use a screen reader and choose **Check store savings**. | The status text is announced when it changes (the status line has `role="status"`). The placeholder rows are not announced. |
| 24 | Repeat rows 1 to 9 in Firefox and Safari, and on a real phone. | Same results. |
| 25 | Set the system to a dark color scheme. | The page uses its dark palette and all text stays readable. (Only the dark background color was confirmed in headless Chromium.) |
| 26 | Turn on "reduce motion" in the system settings. | Results appear without smooth scrolling. |
| 27 | Zoom the page to 200%. | No content is cut off and nothing needs horizontal scrolling. |
| 28 | Middle-click an offer link. | It opens in a new tab and is counted once. |
| 29 | Open `examples/example-guide.html` from disk and follow its card link. | The card opens. The example guide links to port 43173, so start the fixture server with `PORT=43173` first. |

### 4.6 Buying-options worksheet

An independent reviewer can run this on a clean checkout of the candidate commit with Node 24. Record `git rev-parse HEAD`, run the [automated checks](#1-quick-start), then start the app with `DEALS_MODE=fixture npm start`. In a second terminal run `scripts/validate-fixture.sh`. Open the Scarlett 2i2 recommendation in a fresh browser tab, confirm **Example data** is visible and choose **Compare buying options**.

Use these invented USD amounts for the exercise. Both quotes represent the same item and condition. Mark both **Exact item, available at this price**.

| Seller | Checkout total including tax and fees | Extra protection including tax |
|---|---:|---:|
| Pickup | $219.00 | $35.00 |
| Delivery | $229.00 | $10.00 |

1. Enter the seller names, totals and offer statuses. Before the first **Compare quotes**, the result should be empty. Press it once. Pickup should win at **$219.00**, with Delivery **$10.00 more**.
2. Turn on **Include extra protection**. Both sellers should ask for a protection quote. Enter the plan amounts above and leave the last field. The winner should switch to Delivery at **$239.00**, and the result sentence should say it is with extra protection. Pickup costs **$254.00**, or **$15.00 more**. In the remaining steps the result updates when you finish a field (leave it or press Enter) or change a selection or the protection checkbox, not on each keystroke.
3. Mark Delivery **Unavailable by my deadline**. Pickup should be the only confirmed seller at **$254.00**. Type `N/A` for Delivery's total and leave the field. The result should continue to give the deadline as the reason for exclusion.
4. Turn off protection. Pickup should return to **$219.00**. Add a third retailer, turn on protection, give the otherwise empty row a plan price and leave the field, then turn protection off. The empty row should disappear from the result.
5. In the browser's Network panel, editing and comparing should send zero requests. Following **Check price at …** sends one `POST /api/events` for a retailer click. Record the revision, browser, observed totals and any failed step.

For the judged demo, the presenter must separately [show a fresh live tool response](demo-runbook.md#rehearse-live-about-330-pm) using their own key.

## 5. Manual validation, hosted and pilot profiles (fixture data)

The hosted profile turns on when `PUBLIC_HOST` and `ACCESS_TOKEN` are both set. The pilot profile adds `PILOT_MODE=1` and `PILOT_OPERATOR_TOKEN`. Both are meant to run behind a TLS-terminating proxy; see [deployment](deployment.md).

You can exercise them on one machine without TLS, because the server does not look at the connection. It checks two headers (`src/app.ts`):

- `Host` must equal `PUBLIC_HOST`, with no port. Case is ignored.
- On a `POST`, `Origin` must equal `https://` followed by `PUBLIC_HOST`.

So send those headers with curl to the loopback port. Three consequences:

- A browser pointed at `http://127.0.0.1:3000` sends `Host: 127.0.0.1:3000` and gets 403. A browser check of these profiles needs a TLS proxy and a name that resolves to it. That was not run for this guide.
- The cookies are marked `Secure`. curl does not store a `Secure` cookie received over plain HTTP in a cookie jar (observed with curl 8.5.0), so the steps below read the cookie from the `Set-Cookie` header and send it back with a `Cookie` header.
- A hosted or pilot server listens on `0.0.0.0`, not on loopback only. Other machines on your network can reach the port while it runs.

### 5.1 Hosted profile

1. Start the server in one terminal.

   ```sh
   DEALS_MODE=fixture PUBLIC_HOST=cards.example.com \
   ACCESS_TOKEN=example-passphrase-not-secret-0001 npm start
   ```

   ```
   Listening on http://0.0.0.0:3000 (fixture, hosted as https://cards.example.com)
   ```

2. In a second terminal, set the values the commands use.

   ```sh
   BASE=http://127.0.0.1:3000
   SITE=cards.example.com
   ACCESS_TOKEN=example-passphrase-not-secret-0001
   show() { curl -s -o - -w '  -> %{http_code}\n' "$@"; }
   ```

3. `/health` is open, and only under the public host.

   ```sh
   show -H "Host: $SITE" $BASE/health
   show $BASE/health
   ```

   ```
   {"status":"ok"}  -> 200
   {"mode":"fixture","error":"invalid_request"}  -> 403
   ```

   Responses under the public host carry `Strict-Transport-Security: max-age=31536000`.

4. Without a grant, pages answer 401 with an access page and API routes answer 401 with JSON.

   ```sh
   curl -s -H "Host: $SITE" $BASE/cards/scarlett-2i2 | grep -o '<h1[^>]*>[^<]*</h1><p>[^<]*</p>'
   show -H "Host: $SITE" $BASE/cards/scarlett-2i2 | tail -c 9
   show -H "Host: $SITE" $BASE/style.css | tail -c 9
   show -H "Host: $SITE" $BASE/api/metrics
   show -H "Host: $SITE" -H "Origin: https://$SITE" -H 'Content-Type: application/json' \
     -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check
   ```

   ```
   <h1 id="access-heading">Access required</h1><p>Open the access link you were sent. If you just did, choose Try again.</p>
     -> 401
     -> 401
   {"mode":"fixture","error":"access"}  -> 401
   {"mode":"fixture","error":"access"}  -> 401
   ```

   The access page does not name the card, the token or the query parameter. The stylesheet and the script are behind the gate too.

5. A wrong token looks the same as no token.

   ```sh
   curl -s -o /dev/null -D - -H "Host: $SITE" "$BASE/?access=example-passphrase-not-secret-000X" \
     | grep -iE '^(HTTP|set-cookie|location)'
   ```

   ```
   HTTP/1.1 401 Unauthorized
   ```

6. The access link exchanges the token for a grant cookie and redirects to the same path without the query.

   ```sh
   curl -s -o /dev/null -D - -H "Host: $SITE" "$BASE/cards/scarlett-2i2?access=$ACCESS_TOKEN" \
     | grep -iE '^(HTTP|set-cookie|location)' | sed 's/access=[0-9a-f]*/access=<grant>/'
   ```

   ```
   HTTP/1.1 303 See Other
   Set-Cookie: access=<grant>; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Strict
   Location: /cards/scarlett-2i2
   ```

   The grant is 64 hexadecimal characters. It is not the token, and it lasts 12 hours.

7. Keep a grant for the next steps. Each visit to the access link issues a new one.

   ```sh
   GRANT=$(curl -s -o /dev/null -D - -H "Host: $SITE" "$BASE/?access=$ACCESS_TOKEN" \
     | sed -n 's/^[Ss]et-[Cc]ookie: \(access=[0-9a-f]*\).*/\1/p')
   echo ${#GRANT}
   ```

   ```
   71
   ```

8. With the grant, the page, its assets and the API open. The reader cookie is now `Secure`.

   ```sh
   curl -s -o /dev/null -D - -H "Host: $SITE" -H "Cookie: $GRANT" $BASE/cards/scarlett-2i2 \
     | grep -iE '^(HTTP|set-cookie)' | sed 's/reader=[0-9a-f-]*/reader=<session id>/'
   show -H "Host: $SITE" -H "Cookie: $GRANT" $BASE/client.js | tail -c 9
   show -H "Host: $SITE" -H "Origin: https://$SITE" -H "Cookie: $GRANT" \
     -H 'Content-Type: application/json' -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check | tail -c 9
   show -H "Host: $SITE" -H "Cookie: $GRANT" $BASE/api/metrics
   ```

   ```
   HTTP/1.1 200 OK
   Set-Cookie: reader=<session id>; Path=/; HttpOnly; SameSite=Strict; Secure
     -> 200
     -> 200
   {"since":"2026-12-06T20:17:45.150Z","cards":{"scarlett-2i2":{"check":1}}}  -> 200
   ```

9. A grant does not relax the origin or host rules.

   ```sh
   show -H "Host: $SITE" -H "Origin: http://$SITE" -H "Cookie: $GRANT" \
     -H 'Content-Type: application/json' -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check
   show -H "Host: $SITE" -H "Origin: $BASE" -H "Cookie: $GRANT" \
     -H 'Content-Type: application/json' -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check
   show -H "Host: $SITE:3000" $BASE/health
   ```

   ```
   {"mode":"fixture","error":"invalid_request"}  -> 403
   {"mode":"fixture","error":"invalid_request"}  -> 403
   {"mode":"fixture","error":"invalid_request"}  -> 403
   ```

10. The token in the query of a `POST` grants nothing.

    ```sh
    show -H "Host: $SITE" -H "Origin: https://$SITE" -H 'Content-Type: application/json' \
      -d '{"cardId":"scarlett-2i2","event":"retailer_click"}' "$BASE/api/events?access=$ACCESS_TOKEN"
    ```

    ```
    {"mode":"fixture","error":"access"}  -> 401
    ```

11. Read the server's terminal. The token, the grant and the reader session ID appear in no line.

    ```
    {"operation":"metrics","durationMs":0,"state":"access","status":401}
    {"operation":"lookup","durationMs":0,"state":"access","status":401}
    {"operation":"lookup","durationMs":2,"state":"offers","status":200}
    {"operation":"metrics","durationMs":0,"state":"ok","status":200}
    {"operation":"lookup","durationMs":0,"state":"invalid_request","status":403}
    {"operation":"lookup","durationMs":0,"state":"invalid_request","status":403}
    {"operation":"event","durationMs":0,"state":"access","status":401}
    ```

12. Stop the server with Ctrl-C.

Grant expiry after 12 hours is not practical to check by hand. `test/hosted.test.ts` checks it with an injected clock.

### 5.2 Pilot profile

In a pilot, a guest enters a passphrase in a form instead of following an access link, a limited number of grants is issued, each grant has a write limit, and only the operator can read the counts. The passphrase is the `ACCESS_TOKEN` setting.

1. Start the server with a grant limit of 2 so the limit is easy to reach.

   ```sh
   DEALS_MODE=fixture PILOT_MODE=1 PILOT_GRANT_LIMIT=2 PUBLIC_HOST=cards.example.com \
   ACCESS_TOKEN=example-passphrase-not-secret-0001 \
   PILOT_OPERATOR_TOKEN=example-operator-not-secret-0002 npm start
   ```

   ```
   Listening on http://0.0.0.0:3000 (fixture, hosted as https://cards.example.com)
   ```

   The line does not say "pilot". Step 2 shows that pilot mode is on.

2. In a second terminal, set the values. Then ask for a card page without a grant.

   ```sh
   BASE=http://127.0.0.1:3000
   SITE=cards.example.com
   ACCESS_TOKEN=example-passphrase-not-secret-0001
   OPERATOR_TOKEN=example-operator-not-secret-0002
   FORM='Content-Type: application/x-www-form-urlencoded'
   show() { curl -s -o - -w '  -> %{http_code}\n' "$@"; }

   curl -s -D - -H "Host: $SITE" $BASE/cards/scarlett-2i2 \
     | tr -d '\r' | grep -oE '^HTTP.*|^Referrer-Policy.*|<p>[^<]*</p>|<form[^>]*>|<input[^>]*>'
   ```

   ```
   HTTP/1.1 401 Unauthorized
   Referrer-Policy: same-origin
   <p>Enter the passphrase the organizer shared with you.</p>
   <form method="post" action="/pilot/access">
   <input id="passphrase" name="passphrase" type="password" required autocapitalize="off" autocorrect="off" spellcheck="false">
   <input type="hidden" name="returnTo" value="/cards/scarlett-2i2">
   ```

   The form works without JavaScript. `returnTo` is the card that was asked for; for `/` or an unknown card it is `/`.

3. The access link does not work in pilot mode.

   ```sh
   curl -s -o /dev/null -D - -H "Host: $SITE" "$BASE/cards/scarlett-2i2?access=$ACCESS_TOKEN" \
     | grep -iE '^(HTTP|set-cookie|location)'
   ```

   ```
   HTTP/1.1 401 Unauthorized
   ```

4. A wrong passphrase returns the form again and sets no cookie.

   ```sh
   curl -s -D - -H "Host: $SITE" -H "Origin: https://$SITE" -H "$FORM" \
     --data-urlencode 'passphrase=wrong-example-passphrase' \
     --data-urlencode 'returnTo=/cards/scarlett-2i2' $BASE/pilot/access \
     | tr -d '\r' | grep -oE '^HTTP.*|^Set-Cookie.*|<p>[^<]*</p>'
   ```

   ```
   HTTP/1.1 401 Unauthorized
   <p>That passphrase did not match. Try again.</p>
   ```

5. Malformed entries are refused before the passphrase is compared.

   ```sh
   show -H "Host: $SITE" -H "$FORM" --data-urlencode "passphrase=$ACCESS_TOKEN" \
     --data-urlencode 'returnTo=/' $BASE/pilot/access                                   # no Origin
   show -H "Host: $SITE" -H "Origin: https://$SITE" -H "$FORM" --data-urlencode "passphrase=$ACCESS_TOKEN" \
     --data-urlencode 'returnTo=https://other.example/' $BASE/pilot/access              # returnTo off the site
   show -H "Host: $SITE" -H "Origin: https://$SITE" -H 'Content-Type: application/json' \
     -d '{"passphrase":"x","returnTo":"/"}' $BASE/pilot/access                          # JSON body
   ```

   ```
   {"mode":"fixture","error":"invalid_request"}  -> 403
   {"mode":"fixture","error":"invalid_request"}  -> 400
   {"mode":"fixture","error":"invalid_request"}  -> 415
   ```

   A `GET` of the entry address, as when a guest reopens or reloads it, is not refused. It leads back to `/`, which shows the form again. Any method other than `POST`, `GET` or `HEAD` gets 405 with `Allow: GET, HEAD, POST`.

   ```sh
   curl -s -o /dev/null -D - -H "Host: $SITE" $BASE/pilot/access | grep -iE '^(HTTP|location|cache-control)'
   ```

   ```
   HTTP/1.1 303 See Other
   Location: /
   Cache-Control: no-store
   ```

6. The right passphrase, sent as a form from the site's own origin, returns 303 with a grant cookie. This is the first of the two grants.

   ```sh
   curl -s -o /dev/null -D - -H "Host: $SITE" -H "Origin: https://$SITE" -H "$FORM" \
     --data-urlencode "passphrase=$ACCESS_TOKEN" \
     --data-urlencode 'returnTo=/cards/scarlett-2i2' $BASE/pilot/access \
     | grep -iE '^(HTTP|set-cookie|location)' | sed 's/access=[0-9a-f]*/access=<grant>/'
   ```

   ```
   HTTP/1.1 303 See Other
   Set-Cookie: access=<grant>; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax
   Location: /cards/scarlett-2i2
   ```

   The cookie is `SameSite=Lax` in a pilot (it is `Strict` in the plain hosted profile), so a guest who follows a link from the publisher's guide stays admitted.

7. Enter again and keep this second grant.

   ```sh
   GRANT=$(curl -s -o /dev/null -D - -H "Host: $SITE" -H "Origin: https://$SITE" -H "$FORM" \
     --data-urlencode "passphrase=$ACCESS_TOKEN" --data-urlencode 'returnTo=/' $BASE/pilot/access \
     | sed -n 's/^[Ss]et-[Cc]ookie: \(access=[0-9a-f]*\).*/\1/p')
   echo ${#GRANT}
   ```

   ```
   71
   ```

8. The grant limit is reached. A third correct entry gets 503 and no cookie. A wrong passphrase still gets 401.

   ```sh
   curl -s -D - -H "Host: $SITE" -H "Origin: https://$SITE" -H "$FORM" \
     --data-urlencode "passphrase=$ACCESS_TOKEN" --data-urlencode 'returnTo=/' $BASE/pilot/access \
     | tr -d '\r' | grep -oE '^HTTP.*|^Set-Cookie.*|<h1[^>]*>[^<]*</h1><p>[^<]*</p>'
   ```

   ```
   HTTP/1.1 503 Service Unavailable
   <h1 id="access-heading">Pilot session is full</h1><p>Ask the organizer when you can try again.</p>
   ```

   Grants are counted for the life of the process. Wrong passphrases and malformed entries do not use one.

   A browser that already holds a valid grant is still let in. Send the second grant from step 7 with the right passphrase: the answer is 303 to `returnTo`, with no new cookie, and the count does not change.

   ```sh
   curl -s -o /dev/null -D - -H "Host: $SITE" -H "Origin: https://$SITE" -H "$FORM" -H "Cookie: $GRANT" \
     --data-urlencode "passphrase=$ACCESS_TOKEN" --data-urlencode 'returnTo=/' $BASE/pilot/access \
     | grep -iE '^(HTTP|set-cookie|location)'
   ```

   ```
   HTTP/1.1 303 See Other
   Location: /
   ```

   An expired, unknown or malformed `access` cookie does not count as a grant: with one, the right passphrase gets a new grant if any are left, or 503.

9. With the grant, the card page opens and tells the script it is a pilot.

   ```sh
   curl -s -D - -H "Host: $SITE" -H "Cookie: $GRANT" $BASE/cards/scarlett-2i2 \
     | tr -d '\r' | grep -oE '^HTTP.*|^Set-Cookie.*|data-reader[^>]*' | sed 's/reader=[0-9a-f-]*/reader=<session id>/'
   ```

   ```
   HTTP/1.1 200 OK
   Set-Cookie: reader=<session id>; Path=/; HttpOnly; SameSite=Lax; Secure
   data-reader data-card-id="scarlett-2i2" data-mode="fixture" data-pilot="true"
   ```

10. Counts are for the operator only.

    ```sh
    show -H "Host: $SITE" $BASE/api/metrics                                          # nothing
    show -H "Host: $SITE" -H "Cookie: $GRANT" $BASE/api/metrics                      # a guest grant
    show -H "Host: $SITE" -H "Authorization: Bearer $ACCESS_TOKEN" $BASE/api/metrics # the guest passphrase
    show -H "Host: $SITE" -H "Authorization: Bearer $OPERATOR_TOKEN" $BASE/api/metrics
    show -H "Host: $SITE" $BASE/health
    ```

    ```
    {"mode":"fixture","error":"access"}  -> 401
    {"mode":"fixture","error":"access"}  -> 401
    {"mode":"fixture","error":"access"}  -> 401
    {"since":"2026-12-06T20:18:18.594Z","cards":{}}  -> 200
    {"status":"ok"}  -> 200
    ```

    In a live pilot the 200 answer also carries `pilotBudget` (section 6). A fixture pilot has no allowance, so the field is absent.

11. Each grant may make 30 writes in any 60 seconds. A write is any `POST` to `/api/offers/check`, `/api/outcomes` or `/api/events` that passes the origin check.

    ```sh
    for i in $(seq 1 30); do
      curl -s -o /dev/null -w '%{http_code}\n' -H "Host: $SITE" -H "Origin: https://$SITE" \
        -H "Cookie: $GRANT" -H 'Content-Type: application/json' \
        -d '{"cardId":"scarlett-2i2","event":"retailer_click"}' $BASE/api/events
    done | sort | uniq -c
    curl -s -i -H "Host: $SITE" -H "Origin: https://$SITE" -H "Cookie: $GRANT" \
      -H 'Content-Type: application/json' -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check \
      | grep -iE '^(HTTP|retry-after|\{)'
    show -H "Host: $SITE" -H "Cookie: $GRANT" $BASE/cards/scarlett-2i2 | tail -c 9
    ```

    ```
         30 204
    HTTP/1.1 429 Too Many Requests
    Retry-After: 60
    {"mode":"fixture","error":"too_many_requests","retryAfterSeconds":60}
      -> 200
    ```

    `Retry-After` is the number of seconds until the oldest of the 30 writes is a minute old, so it is 60 or less. The limit is per grant; reading pages is not limited.

12. Read the server's terminal. The passphrase, the operator token and the grants appear in no line. Requests to `/pilot/access` are not logged.

13. Stop the server with Ctrl-C.

## 6. Manual validation, live mode

**The author of this guide did not run a live check.** This section is a procedure for an operator with their own provider key. Of its steps, only the two drills in 6.6 were run for the guide, and they contact nothing.

Two live checks were run separately on December 6, 2026, on the same code, through a browser, for the card `scarlett-2i2` (store `guitarcenter.com`):

| Time (Pacific) | Settings | First check after start | Second check | Result |
|---|---|---|---|---|
| 11:40 am | defaults (reuse on) | 7.0 s | 1 ms, reused | State `offers`, one store offer, "Savings provider: SimplyCodes" |
| 12:14 pm | `LOOKUP_CACHE_SECONDS=0` | 4.7 s | 1.4 s, a second provider call | State `offers`, one store offer; `cache_reuse` stayed at zero |

Timings include an outbound proxy on the test machine. For a demo that must show a fresh provider call on every click, use the second configuration; the [demo runbook](demo-runbook.md) has the full procedure.

Live mode spends the account's daily allowance. Never run it from a test, a script or an unattended agent. Read [provider access](provider-access.md) first.

### 6.1 Before you start

1. You have your own key. Do not use someone else's.
2. The key is in `.env` in the repository root, as a line `AXIOMS_API_KEY=<your key>`. `.env.example` is a commented template you can copy. Confirm that git ignores the file:

   ```sh
   git check-ignore -v .env
   ```

   ```
   .gitignore:2:.env	.env
   ```

   If the command prints nothing, stop and fix `.gitignore` before you create the file.
3. You have counted the allowance. Follow the ledger rule in [provider access](provider-access.md). The procedure below costs about 6 provider requests: 5 for the first check after start and 1 when the server stops. Each further check that is not reused costs 1.
4. No other terminal is running the card on the same port.
5. If the machine reaches the internet only through a proxy, see the troubleshooting table.

### 6.2 Start the server and make one check

1. Start it.

   ```sh
   DEALS_MODE=live npm start
   ```

   ```
   Listening on http://127.0.0.1:3000 (live)
   ```

   If you see `.env not found. Continuing without it.` above that line, the key was not loaded. Stop and fix the file.

2. Open `http://127.0.0.1:3000/` and choose a card. Expect no **Example data** label, and under "Store savings" the text "Check offers at **guitarcenter.com**." Loading pages makes no provider call: the server's terminal shows no new line.

3. Choose **Check store savings** once. Wait for the result. The provider deadline is 10 seconds.

4. Read the server's terminal. Expect exactly one new line of this form:

   ```
   {"operation":"lookup","durationMs":<milliseconds>,"state":"<state>","status":200}
   ```

   `state` is one of the six lookup states in 6.3. For a refused check it is the error code from 6.4 and `status` is the error status. A first check also opens the provider session; the [demo runbook](demo-runbook.md) records 4.7 seconds for one.

5. Compare the page with 6.3.

6. Stop the server with Ctrl-C when finished. Stopping ends the provider session, which is one more provider request.

Do not send feedback as a test. "Send feedback" writes a report about a real offer to the provider. The [product rules](product-rules.md) allow it only for an outcome the shopper actually saw at a checkout.

### 6.3 Reader state table: what a valid result looks like

Every result, in every state, shows these lines first:

> **Savings provider: SimplyCodes**
> Savings checks cover the store. Confirm whether this product qualifies at checkout.

When the provider returns a store verification record, the next line is the store check, for example:

> **Store check by SimplyCodes:** 1 code listed as working · Last tested Dec 5, 2026

The verdict sets its wording: `VERIFIED_OK` gives "N code(s) listed as working", `CONFIDENT_NO` gives "Codes tested and not working", `UNTESTED` gives "No passing checkout test on record". A stale record adds "· May be out of date". No line appears when the record is missing, refused or `WITHHELD`, or after an error. In fixture mode the line starts "Example store check:". Observed live at 1:25 pm on December 6, 2026, with the wording above.

Every result also has an **About this check** section with Store (the card's store domain), Source "SimplyCodes" and Last verified (a time, or "Evidence date unavailable"). Every result shows a "Checked" time: inside that section for a fresh answer, above the offers for a reused one. No state shows a coupon code or a price.

The state comes from the provider's verdict, mapped in `src/deals/result.ts`. The wording comes from `src/reader/client.js`. The wording below was confirmed by rendering each state offline with synthetic data, not against the provider.

| State | When | Status line | What else to expect |
|---|---|---|---|
| `offers` | Verdict `VERIFIED_OK` with at least one offer | "1 store offer found." or "N store offers found." With code-free offers as well: "N code offers and M code-free store offers found." | A summary line about checkout tests, for example "2 of 3 offers passed their last checkout test." When any offer has a link: "Offer links open in a new tab. SimplyCodes may earn a commission." A separate **View store offers** link when the provider's checkout link differs from the first offer's link. The offers as a numbered list in the provider's order. **About this check** starts closed. |
| `empty` | Verdict `VERIFIED_OK` with no offers | "No offers returned." With code-free offers: "M code-free store offers found." | No offer list. A "Code-free store offers" list if the provider sent any. **About this check** starts open. |
| `scoped_negative` | Verdict `CONFIDENT_NO` with at least one checked channel | "No offers found in checked channels." | **About this check** starts open and says "Checked through" with the channels, for example "Browser extension, Expert review". |
| `untested` | Verdict `UNTESTED` | "Store offers are untested." With code-free offers: "Store codes are untested; M code-free store offers found." | No offer list. **About this check** starts open. |
| `withheld` | Verdict `WITHHELD` | "Offer details withheld." | No offer list and no code-free list. **About this check** starts open. |
| `unresolved` | The provider could not match the store | "Store could not be matched." | **About this check** starts open, with "Evidence date unavailable" and "Freshness not reported". |

In an offer row, expect:

| Part | Wording |
|---|---|
| Test result | "Last test worked", "Mixed or uncertain test results", "Last test failed" or "No checkout test on record" |
| Test date | "Tested" and a time, "Tested today at …", "Tested yesterday at …", "Tested N days ago", or "Test date unavailable" |
| Terms, when the provider states them | "N% off", "Minimum order $N", "Ends" or "Ended" and a date |
| Link | "Get code at SimplyCodes" for a code reveal on simplycodes.com; otherwise "View offer" or "View store offers", with "at SimplyCodes" when it goes there. "Offer link unavailable" when the provider's link was not to the card's store or SimplyCodes. |
| Feedback | "Share checkout outcome" on offers that can take a report. Fixture mode never shows it. |

A code-free store offer row says "Not tested" and never takes feedback.

Freshness: when the provider marks evidence stale, "Offer evidence may be out of date." appears above the offers and "May be out of date" beside Last verified. When it reports no freshness, "Freshness not reported" appears beside Last verified.

### Buying-options research

The research form on the worksheet page (`/cards/<id>/compare`) has its own states. The wording comes from `src/reader/compare.js`, and `test/reader.test.ts` checks each state offline with a fake form. Every failure state ends with the button usable again and the results area not busy. When a repeat search with the same prompt and ZIP fails, the previous results stay visible and the status identifies them as coming from the previous search. A changed prompt or ZIP clears the earlier results.

| State | When | Status line | What else to expect |
|---|---|---|---|
| Invalid input | The prompt holds only spaces. The browser's own validation stops an empty prompt or a ZIP that is not five digits before this, with its own message, and the field accepts no more than 600 characters. | "Enter a research request and, if helpful, a five-digit US ZIP." | No request is sent. The script applies the same three checks itself, so they hold where native validation does not run. |
| Loading | After submit, before the response. | "Looking up listings and retailer information…" | The button is disabled and the results area has `aria-busy="true"`. A second submit sends no second request. |
| Results, example data | Status 200 with `mode: "fixture"`. | "Example research results ready." | Published retailer text is headed "Example policy text". Other evidence is headed "Needs confirmation". Each listing says "Example listing" and carries no date. |
| Results, live | Status 200 with `mode: "live"`. | "Research results ready." | Published retailer text is headed "Published by retailer". Other evidence is headed "Needs confirmation". Each listing says "Searched" with the date the server ran the search. Each AI pick shows its seller, listed price and available source link, including when sellers use the same title. A second run replaces the first results. |
| Busy | Status 429 with any error other than `allowance_used`, or a 429 whose body is not JSON. | "Another research request is running or the page is sending too many. Try again in a moment. You can still compare your checkout quotes below." | No new results. The worksheet still works. |
| Allowance used | Status 429 with `{"error":"allowance_used"}`. | "This server has used its research runs until it restarts. You can still compare your checkout quotes below." | No new results. The worksheet still works. |
| Unavailable | Any other non-2xx status, for example 502 or 404. | "Research is unavailable. You can still compare your checkout quotes below." | No new results. The worksheet still works. |
| Unreadable response | Status 200 with a body that is not JSON, the wrong `mode`, no `options` or `evidence` array, or an entry in either that is not an object. | "The research response could not be read. You can still compare your checkout quotes below." | No new results. The worksheet still works. |
| Not reached | The request throws, for example offline or a timeout. | "Research could not be reached. You can still compare your checkout quotes below." | No new results. The worksheet still works. |

### 6.4 Check errors

| Code in the response | HTTP status | Status line on the page | Button |
|---|---|---|---|
| `access` | 403 | "Store checks require SimplyCodes access." | Usable again at once |
| `rate_limited` | 429 | "SimplyCodes is limiting store checks." With a delay: "… Try again in N seconds." After the provider rate-limits a lookup, the server holds lookups until the provider's delay has passed, or for 30 seconds without one, and answers each check itself with the remaining seconds. | With a delay, disabled for N seconds, then "You can check store savings again." |
| `too_many_requests` | 429 | "Too many requests from this page. Try again shortly." | Disabled for `retryAfterSeconds` |
| `pilot_budget_exhausted` | 429 | "This pilot has used its store checks for now. You can still visit the retailer." | Usable again at once |
| `unavailable` | 502 or 504 | "The store check is unavailable. You can still visit the retailer." | Usable again at once |
| `invalid_request` | 400, 403, 404, 405, 413 or 415 | "This savings check could not start. Reload the page to try again." | Usable again at once |
| `access` from the hosted gate | 401 | Hosted: "Your access to this page has ended. Open your access link again." Pilot: "Your access to this page has ended. Reload this page and enter the passphrase again." | Usable again at once |

After any error the provider name and the store-scope sentence still show, and **Visit retailer** still works. The server never retries a failed check on its own.

Feedback wording, for reference:

| Outcome | Message |
|---|---|
| Recorded (200) | "Feedback recorded for <offer title> (<outcome>)." |
| Provider refused access (403) | "Sending feedback requires SimplyCodes access." |
| Token unknown, expired, for another reader, or already used differently (404, 409) | "Feedback is no longer available for this offer." |
| Pilot allowance used up (429, `not_sent`) | "Your report was not sent. This pilot has used its allowance." |
| Grant write limit (429, `too_many_requests`) | "Too many requests from this page. Try again shortly." |
| Anything else | "Could not confirm receipt." |

### 6.5 Fresh answer or reused answer

A second check of the same store within the reuse lifetime makes no provider call. The lifetime is the smaller of `LOOKUP_CACHE_SECONDS` (default 900) and the provider's own time-to-live for the answer. Two cards for the same store share one answer.

| Signal | Fresh | Reused |
|---|---|---|
| Status line | Starts with the result, for example "3 store offers found." | Starts with "Previous answer reused." |
| "Checked" time | Inside **About this check**; it is the time of this check | Shown above the offers; it is the time of the earlier check |
| Response body | No `reused` field | `"reused":true`, and `checkedAt` unchanged |
| Server log `durationMs` | The provider's response time. The [demo runbook](demo-runbook.md) records 1.4 and 4.7 seconds. | About 0 |
| `cache_reuse` in `/api/metrics` | Unchanged | One higher for the card that asked |
| `pilotBudget.dispatched` (live pilot only) | Higher | Unchanged |

A check that arrives while another check of the same store is still waiting for the provider shares that call. It gets the same fresh answer, with no `reused` field and the Fresh wording, but `cache_reuse` rises by one and `pilotBudget.dispatched` does not.

To validate reuse in live mode, choose **Check store savings** a second time within the lifetime and confirm the "Reused" column. That costs no provider request.

To force a fresh answer, restart the server (answers are held in memory) or start it with `LOOKUP_CACHE_SECONDS=0`.

How many provider requests a check sends, from `src/deals/live.ts` and the request counts asserted in `test/deals.test.ts`:

| Action | Provider requests |
|---|---|
| First check after start | 5: `initialize`, `notifications/initialized`, the standing event stream, `tools/list`, then the lookup |
| A later fresh check while the session is open | 1 |
| A reused check | 0 |
| A check during the hold after a provider rate limit | 0 |
| A check that times out | Only the requests already sent, with no cancellation request. If the session was still being opened and the provider had issued a session id, one more: the `DELETE` that ends that session. |
| Stopping the server | 1, to end the session |

So one cold lookup is several requests, not one. Count them all against the allowance.

### 6.6 Failure drills that contact nothing

These two drills run the server in live mode but cannot reach the provider. Both were run for this guide under a guard that records and blocks any outbound request; it recorded none.

They start the server with `node src/server.ts`, which does not read `.env`, so your real key is not loaded.

**Drill 1: no key.** With an empty key, the live client returns the `access` error before it opens a provider session (`call()` in `src/deals/live.ts`).

1. Start the server.

   ```sh
   DEALS_MODE=live AXIOMS_API_KEY= node src/server.ts
   ```

   ```
   Listening on http://127.0.0.1:3000 (live)
   ```

2. In a second terminal:

   ```sh
   BASE=http://127.0.0.1:3000
   curl -s $BASE/cards/scarlett-2i2 | grep -c 'Example data'
   curl -s -i -H "Origin: $BASE" -H 'Content-Type: application/json' \
     -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check | grep -iE '^(HTTP|\{)'
   ```

   ```
   0
   HTTP/1.1 403 Forbidden
   {"mode":"live","error":"access"}
   ```

3. In a browser, the card shows "Check offers at **guitarcenter.com**." and no **Example data** label. After **Check store savings** the status reads "Store checks require SimplyCodes access.", the provider name and scope sentence remain, and the button can be used again. (Run in headless Chromium.)

4. The server log has one line per attempt. Errors are not stored, so each attempt is counted as a check:

   ```
   {"operation":"lookup","durationMs":2,"state":"access","status":403}
   ```

5. Run `scripts/validate-fixture.sh` against this server. It must refuse, with exit status 2 (see 4.4).

6. Stop the server with Ctrl-C.

**Drill 2: a pilot allowance of zero.** With `PILOT_REQUEST_LIMIT=0`, the allowance refuses the first provider request before it is sent (`budget.dispatch()` in the client's `fetch` wrapper). The key below is a placeholder; it is required for a live pilot to start, and it is never sent.

1. Start the server.

   ```sh
   DEALS_MODE=live PILOT_MODE=1 PILOT_REQUEST_LIMIT=0 PUBLIC_HOST=cards.example.com \
   ACCESS_TOKEN=example-passphrase-not-secret-0001 \
   PILOT_OPERATOR_TOKEN=example-operator-not-secret-0002 \
   AXIOMS_API_KEY=example-key-not-real-0003 node src/server.ts
   ```

   ```
   Listening on http://0.0.0.0:3000 (live, hosted as https://cards.example.com)
   ```

2. In a second terminal, enter as a guest, make a check, then read the operator's counts.

   ```sh
   BASE=http://127.0.0.1:3000
   SITE=cards.example.com
   ACCESS_TOKEN=example-passphrase-not-secret-0001
   OPERATOR_TOKEN=example-operator-not-secret-0002
   GRANT=$(curl -s -o /dev/null -D - -H "Host: $SITE" -H "Origin: https://$SITE" \
     -H 'Content-Type: application/x-www-form-urlencoded' \
     --data-urlencode "passphrase=$ACCESS_TOKEN" --data-urlencode 'returnTo=/' $BASE/pilot/access \
     | sed -n 's/^[Ss]et-[Cc]ookie: \(access=[0-9a-f]*\).*/\1/p')
   curl -s -i -H "Host: $SITE" -H "Origin: https://$SITE" -H "Cookie: $GRANT" \
     -H 'Content-Type: application/json' -d '{"cardId":"scarlett-2i2"}' $BASE/api/offers/check \
     | grep -iE '^(HTTP|retry-after|\{)'
   curl -s -H "Host: $SITE" -H "Authorization: Bearer $OPERATOR_TOKEN" $BASE/api/metrics
   ```

   ```
   HTTP/1.1 429 Too Many Requests
   {"mode":"live","error":"pilot_budget_exhausted"}
   {"since":"2026-12-06T20:23:12.072Z","cards":{"scarlett-2i2":{"check":1}},"pilotBudget":{"limit":0,"dispatched":0,"remaining":0,"feedbackLimit":0,"feedbackDispatched":0}}
   ```

   There is no `Retry-After` header: waiting does not restore a pilot allowance. `dispatched` stays 0.

3. The server log:

   ```
   {"operation":"lookup","durationMs":10,"state":"pilot_budget_exhausted","status":429}
   {"operation":"metrics","durationMs":0,"state":"ok","status":200}
   ```

4. On the page, the status for this code is "This pilot has used its store checks for now. You can still visit the retailer." (From `src/reader/client.js`; not run in a browser.)

5. Stop the server with Ctrl-C.

## 7. Docker image validation

**Not run on the authoring machine (no Docker daemon).** The commands follow the `Dockerfile` and the names used in the [demo runbook](demo-runbook.md). What was run instead: the image's settings (`NODE_ENV=production DEALS_MODE=fixture FIXTURE_LISTEN_ALL=1`) with `node src/server.ts` outside a container. That server logged `Listening on http://0.0.0.0:<port> (fixture)` and passed all 25 checks of `scripts/validate-fixture.sh`.

The image is fixture-only by default. It installs production dependencies, copies `src/`, runs as the `node` user and holds no key.

1. Build.

   ```sh
   docker build -t productai-publisher-card:fixture .
   ```

2. Run, publishing the port on the host's loopback address only.

   ```sh
   docker run -d --name publisher-card-fixture -p 127.0.0.1:3000:3000 productai-publisher-card:fixture
   ```

   The host port and the container port must be the same number. The server compares the `Host` header with the port it listens on, so a mapping such as `8080:3000` makes every request fail with 403. For another port, change both and tell the server:

   ```sh
   docker run -d --name publisher-card-fixture -e PORT=8080 -p 127.0.0.1:8080:8080 productai-publisher-card:fixture
   ```

3. Check the log and health.

   ```sh
   docker logs publisher-card-fixture
   curl -i http://127.0.0.1:3000/health
   ```

   Expected: `Listening on http://0.0.0.0:3000 (fixture)` in the log, and `200` with `{"status":"ok"}`.

4. Run the fixture checks against it.

   ```sh
   scripts/validate-fixture.sh http://127.0.0.1:3000
   ```

   Expected: `25 passed, 0 failed`.

5. Open `http://127.0.0.1:3000/` and run rows 1 to 9 of the browser walkthrough (4.5).

6. Stop and remove the container.

   ```sh
   docker stop publisher-card-fixture
   docker rm publisher-card-fixture
   ```

## 8. Release checklist

Complete this before a demo or a pilot. Record the commit, the Node version and who ran each part.

Every release:

- [ ] `node --version` prints `v24.x`.
- [ ] `git status` shows no uncommitted change, and `git check-ignore .env` prints `.env`.
- [ ] `npm ci` succeeds.
- [ ] `npm run check` prints no error.
- [ ] `npm test` exits successfully. All tests pass with zero skips.
- [ ] Fixture server started; `scripts/validate-fixture.sh` reports `25 passed, 0 failed`.
- [ ] Browser walkthrough (4.5) rows 1 to 22 pass in the browser that will be used. Rows 23 to 29 done or consciously skipped.
- [ ] The **Example data** label is on every fixture page, and on no live page.
- [ ] No code, price, key, passphrase or session ID appears in the page or the server log.

If the Docker preview is used:

- [ ] Section 7 steps 1 to 6 pass on the machine that will run it.

If the card is hosted:

- [ ] Section 5.1 passes with the real `PUBLIC_HOST` and a rehearsal token.
- [ ] Through the real TLS proxy, in a browser: the access link redirects to the card, and a check works.
- [ ] The access token is at least 24 characters and was sent to readers by a private channel.

If it is a pilot:

- [ ] Section 5.2 passes, with the grant limit set to the number of guests plus spares.
- [ ] The operator token works for `/api/metrics` and the guest passphrase does not.
- [ ] Drill 2 in section 6.6 passes.
- [ ] `PILOT_REQUEST_LIMIT` was set from the allowance ledger in [provider access](provider-access.md).

If live mode is used, by the operator with their own key:

- [ ] Drill 1 in section 6.6 passes.
- [ ] Section 6.2 gives a result that matches one row of the state table (6.3).
- [ ] A second check within the lifetime shows "Previous answer reused." and `cache_reuse` rises by one.
- [ ] Every offer link goes to the card's store or to SimplyCodes.
- [ ] No feedback was sent as a test.
- [ ] The provider requests used were written in the ledger.
- [ ] The fixture fallback in the [demo runbook](demo-runbook.md) is running.

## 9. Troubleshooting

"Run" means the author reproduced the symptom and the fix. "Code" means it follows from the source and was not reproduced.

| Symptom | Cause | Fix | Confirmed by |
|---|---|---|---|
| Every route, `/health` included, answers 403 `{"mode":"…","error":"invalid_request"}`. | The `Host` header is not what the server expects. Locally it must be `127.0.0.1:<port>` or `localhost:<port>`, where the port is the one the server listens on. A Docker mapping with different host and container ports, or a proxy that rewrites `Host`, breaks this. In the hosted profile it must be `PUBLIC_HOST` with no port. | Use the same port on both sides of a Docker mapping and set `PORT` in the container. Have a proxy pass the public host name through. With curl against a hosted server, send `-H "Host: <PUBLIC_HOST>"`. | Run |
| Pages load but every `POST` answers 403. | The `Origin` header is missing, or is not `http://<Host>` locally or `https://<PUBLIC_HOST>` when hosted. curl sends no `Origin` unless told to. | Add `-H "Origin: $BASE"`, using the same name (`127.0.0.1` or `localhost`) as the URL. | Run |
| A `POST` from curl answers 415. | `curl -d` sends `application/x-www-form-urlencoded` by default. | Add `-H 'Content-Type: application/json'`. | Run |
| A `POST` answers 400. | The body is not valid JSON, or does not have exactly the expected keys. A check takes `cardId` alone. | Send `{"cardId":"<id>"}` and nothing else. | Run |
| A `POST` answers 413. | The body is larger than 4096 bytes. | Send a smaller body. | Run |
| A request answers 405 with `Allow: POST`. | A `GET` was sent to a `POST` route. | Use `POST`. | Run |
| curl to `127.0.0.1` returns an answer that is not from the card, such as a proxy's error page. | `http_proxy` is set and loopback is not excluded, so curl sent the request to the proxy. | `export NO_PROXY=127.0.0.1,localhost`, or add `--noproxy '*'` to the curl command. The curl inside `scripts/validate-fixture.sh` honors `NO_PROXY` too. | Run |
| `npm ci` prints `npm warn EBADENGINE … required: { node: '>=24' }`. | The Node in use is older than 24. | Switch to Node 24 (`.nvmrc`). On Node 22.23.5 the suite and the server still ran here, but 24 is what CI and the Docker image use. | Run |
| `node src/server.ts` fails with `ERR_UNKNOWN_FILE_EXTENSION … ".ts"`. | The Node in use cannot run TypeScript files directly. | Switch to Node 24. | Run, by turning the feature off with `--no-experimental-strip-types`; no older Node was available |
| The server exits at start with `PUBLIC_HOST and ACCESS_TOKEN must be set together, or both left unset`. | Only one of the two is set. | Set both or neither. | Run |
| The server exits at start with `ACCESS_TOKEN must be at least 24 characters` or `PUBLIC_HOST must be a host name alone, with no scheme, port or path`. | The value has the wrong shape. | Use a longer token; give the host as `cards.example.com`, not a URL. | Run |
| The server exits at start with `PILOT_OPERATOR_TOKEN must be distinct from ACCESS_TOKEN and at least 24 characters`, `PILOT_REQUEST_LIMIT must be a whole number of at least 0` or `Live pilot requires a separate AXIOMS_API_KEY`. | A pilot setting is missing or repeats another secret. A live pilot needs an explicit `PILOT_REQUEST_LIMIT`. | Set the named variable. See [configuration](configuration.md). | Run |
| The server exits at start with `<NAME> is set but PILOT_MODE is not. Set PILOT_MODE=1 for a pilot run, or PILOT_MODE=0 to run without it`. | `PILOT_MODE` is unset while `PILOT_REQUEST_LIMIT`, `PILOT_FEEDBACK_LIMIT`, `PILOT_GRANT_LIMIT` or `PILOT_OPERATOR_TOKEN` is set. | Set `PILOT_MODE=1` for a pilot, or `PILOT_MODE=0` to run without the pilot profile. | Code |
| The server exits at start with `listen EADDRINUSE`. | Another process holds the port. | Stop it, or set `PORT`. | Run |
| A live check answers 403 `access` and the page says "Store checks require SimplyCodes access." | The server process has no key. `npm start` prints `.env not found. Continuing without it.` when there is no `.env`, and `node src/server.ts` never reads `.env`. Other causes in the code: the provider rejected the key, or the account lacks the two tools the card uses. | Put the key in `.env` and start with `npm start`. Then check the account with the provider. | No key: run. Rejected key and missing tools: code |
| A live check answers 502 or 504 `unavailable` on a network that needs an outbound proxy. | Node's `fetch` ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` is set, and the application adds no proxy handling of its own. | Start the server with `NODE_USE_ENV_PROXY=1`. | Node's behavior: run, against `example.com`. The live symptom: code |
| A live check keeps answering 429 `rate_limited` with a falling `retryAfterSeconds`, and the provider sees no request. | The provider rate-limited an earlier lookup, and the server holds lookups until its delay has passed, or for 30 seconds when it gave none. | Wait for the stated seconds. A restart also clears the hold. | Code |
| The status says "Previous answer reused." when a fresh answer was expected. | The store's answer is reused for `LOOKUP_CACHE_SECONDS`, 900 by default, and both shipped cards share a store. | Restart the server, or start it with `LOOKUP_CACHE_SECONDS=0`. | Run, in fixture mode |
| `scripts/validate-fixture.sh` fails only "repeat check" and "metrics". | The server was started with `LOOKUP_CACHE_SECONDS=0`. | Run the script with `EXPECT_REUSE=0`. | Run |
| `scripts/validate-fixture.sh` prints `REFUSED`. | The address is not a local fixture server: it is in live mode, behind the hosted or pilot gate, or something else. | Start a fixture server and point the script at it. Use sections 5 and 6 for the other profiles. | Run |
| Hosted: after the access link, curl still gets 401. | curl did not store the `Secure` grant cookie received over plain HTTP. | Read the cookie from `Set-Cookie` and send it with `-H "Cookie: …"`, as in 5.1 step 7. | Run |
| Pilot: the access link (`?access=`) shows the passphrase form. | Pilot mode ignores the access link. | Enter the passphrase in the form. | Run |
| Pilot: a correct passphrase answers 503 "Pilot session is full". | `PILOT_GRANT_LIMIT` grants have been issued since the server started. Grants are not returned. | Restart the server, or start it with a higher limit. | Run |
| Pilot: a guest gets 429 `too_many_requests`. | The grant made 30 writes within 60 seconds. | Wait for the `Retry-After` seconds. | Run |
| Pilot: `/api/metrics` answers 401 with a valid guest cookie. | In a pilot, counts need `Authorization: Bearer <PILOT_OPERATOR_TOKEN>`. | Send the operator token. | Run |
| The **Check store savings** button stays disabled. | JavaScript is off, or `/client.js` did not load. | Turn JavaScript on. In a hosted profile, confirm the grant cookie is sent for `/client.js`. | JavaScript off: run |
| `npm test -- --test-name-pattern=…` runs the whole suite. | The option lands after the file list. | Use `node --test --test-name-pattern=… test/*.test.ts`. | Run |
| Counts in `/api/metrics` are back to zero. | Counts are in memory and reset when the server restarts. `since` shows when it started. | None needed. Take a snapshot before stopping. | Run |
| In fixture mode, "Example offer B" is marked **Ended**. | The example data has fixed dates and the offer ends December 31, 2026. | None needed. The rest of the walkthrough is unchanged. | Run, by rendering with a later clock |

# Product rules

These are the promises the card makes. Each has a reason, a place in the code that keeps it and a way to check it. Change a rule only on purpose, and change its test in the same commit.

The original wording of these rules is in the [reader, server and provider contract](design-record/milestone-one/contract.md).

## What the shopper is promised

| Rule | Why | Where it is kept | How to check |
|---|---|---|---|
| Loading a page contacts no provider. | A check is the shopper's choice, and each one spends a limited allowance. | `src/app.ts` serves pages without touching the adapter. | Load a card in fixture or live mode; the server logs no `lookup` line and `check` does not rise in `/api/metrics`. |
| One lookup per explicit action, for the card's own store. | The browser must not be able to choose a merchant or fan out calls. | The browser sends only `cardId`; the server maps it to one merchant in `src/cards.ts`. | `POST /api/offers/check` with an extra key returns 400. |
| The ordinary retailer link always works. | The recommendation must stand on its own when the check fails or is skipped. | `src/reader/page.ts` renders it outside the results area; it needs no JavaScript. | Turn JavaScript off; the source and retailer links still work. |
| Every answer names SimplyCodes and says it covers the store. | The reader must know who supplied the answer and that it may not apply to this product. | `renderScope` in `src/reader/client.js`, shown in every state after a check, including errors. | Each state's test in `test/reader.test.ts`. |
| The store-savings panel shows no coupon code, product price or savings total. | Store deals are reveal-only. Product listing prices and shopper-entered checkout totals appear in separate sections of the buying-options page. | The `Offer` type in `src/contract.ts` has no code field; the server keeps the code reference to itself. | Inspect a store-savings response for offer evidence and approved destinations. The research request body is checked in `test/compare.test.ts`: "research starts only on submit, sends the expected fields, and renders safe attributed listings" asserts it is exactly `cardId`, `prompt` and an optional `zip`, so no worksheet total leaves the browser. |
| Offers keep the provider's order and their original destination. | Reordering or rewriting links would misrepresent the provider's answer and its attribution. | `src/deals/result.ts` validates each destination against the reviewed hosts and keeps the accepted string unchanged. | `test/deals.test.ts` and `test/milestone.test.ts` (A3). |
| Test status and dates are shown as the provider gave them. | "Last test worked" with a date is evidence; an invented date is not. | A missing date renders as "Test date unavailable"; the check time never stands in for a row's date. | `test/reader.test.ts`. |
| A reused answer says so, with its original check time. | The reader, and a judge, must be able to tell a fresh answer from a cached one. | `reused` on a response served from the stored entries; "Previous answer reused." in the status line. A check that joined another check's in-flight provider call gets that fresh answer and is not marked. | Check twice within the reuse lifetime. |
| Example data is always labelled. | An illustration must never pass for a provider answer. | Fixture mode sets the **Example data** label and the wording "SimplyCodes demonstration with example data". | Any fixture page. |
| Illustrative examples stay offline. | Example offers on a public address can be mistaken for real ones. | Fixture runs are for local use, rehearsal and clearly labelled previews. The Docker preview is published on the host's loopback address only; the Vercel container preview answers only on its own deployment host and serves no metrics, and stays private only while Vercel's Deployment Protection is on. | Review any deployment plan against this rule before publishing. |

## What local research may show

- One explicit research submission looks up the server catalog product and a related category. The lookup has a separate per-process allowance and uses fixed provider endpoints.
- Search prices describe listings alongside their source and observation time. Exact variant, condition, pickup, live inventory, tax, and delivery need matching retailer evidence. The manual checkout worksheet only ranks totals the shopper enters and confirms.
- Live research and the optional model are local opt-ins. The ZIP scopes retailer searches. The optional Claude advisor receives the entered priorities and a bounded shortlist. Fixture research uses labelled examples and zero external calls.
- Tests: "research starts only on submit, sends the expected fields, and renders safe attributed listings" in `test/compare.test.ts` asserts the request body is exactly `cardId`, `prompt` and an optional `zip`, so no worksheet total leaves the browser. The research states and their wording are tested in `test/reader.test.ts` (the `research ...` tests) and listed in [the validation guide](testing-and-validation.md).

## What the shopper may report

| Rule | Why | Where it is kept |
|---|---|---|
| Feedback is sent only for an outcome the shopper states. Opening or closing a link sends nothing. | Feedback changes the provider's evidence for other shoppers. | The outcome form in `src/reader/client.js`; `POST /api/outcomes`. |
| A report is bound to the reader's session, the original store and the served code reference. | The browser must not be able to report on an offer it was not shown. | Opaque tokens in `src/feedback.ts`, valid for 30 minutes and lost on restart. |
| A report is sent once. A timeout is reported as unknown and is not retried. | A duplicate or guessed report corrupts the evidence. | Token states and receipts in `src/feedback.ts`. |
| Fixture mode cannot send feedback. | Example offers have no real code reference. | `src/deals/fixture.ts` throws; no token is issued in fixture mode. |

## What is kept private

- The server logs one line per API operation: the operation name, its duration, the resulting state and the HTTP status. Nothing else.
- It never logs or returns a key, a session ID, a code, a code reference, a link query or a raw provider response. The one exception is the approved outbound link in the reader's own response.
- Counts are per card and per event, held in memory, and reset on restart. Nothing about the shopper is stored: no address, cookie, session or user agent.

## What the provider is promised

- Calls are attributed to the developer's own key. Keys are personal and are never shared. See [provider access](provider-access.md).
- One merchant lookup per shopper action, with no automatic retry of a quota-limited call. After the provider rate-limits a lookup, the server sends no lookup until the provider's delay has passed, or for 30 seconds when it gave none (`lookupMerchant` in `src/deals/live.ts`).
- A provider-suggested endpoint is never followed automatically.
- SimplyCodes attribution is displayed with every answer, and "SimplyCodes may earn a commission" beside outbound offer links in live mode.

## What the card does not do

It has no editor login, publishing interface, CMS embed, payment handling, arbitrary merchant search or analytics pipeline. It does not estimate savings, conversion or revenue, and a click count is not evidence of any of them.

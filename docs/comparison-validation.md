# Independent validation for buying-options research

Run these checks against the exact pull request commit from a clean checkout. Use the fixture first. An authorized operator can record a separate live result using their own credentials. This guide is a procedure, and independent validation of the candidate commit is pending until a reviewer records their results. [Contributor guide](../AGENTS.md) · [Product rules](product-rules.md)

## Run the offline suite

From the repository root, with Node 24 and no copied `.env` file:

```sh
git rev-parse HEAD
git status --short
node --version
npm --version
npm ci
npm run check
npm test
```

Record the exit status and test totals. Dependency installation may use the npm registry. The tests themselves, the fixture browser session and fixture HTTP checks need no provider access. Keep saved credentials out of this checkout and use the test suite's local stubs for live-mode failure cases. [Broader testing guide](testing-and-validation.md)

## Exercise the fixture in a browser

```sh
PORT=3017 DEALS_MODE=fixture COMPARISON_MODE=fixture npm start
```

1. Open [the Scarlett 2i2 recommendation](http://127.0.0.1:3017/cards/scarlett-2i2) in a fresh tab. Start recording requests in browser developer tools. Confirm **Example data** is visible and the existing retailer and source links work.
2. Choose **Compare buying options**. Before using either form, verify that navigation and assets make no `/api/comparison` or savings lookup request.
3. Under **Research buying options**, enter `Compare Scarlett 2i2 offers for a gift. I care about price and pickup.` Enter the synthetic ZIP `02139` and choose **Find buying options**. Verify one same-origin `POST /api/comparison` for the current card. Its JSON contains `cardId`, `prompt`, and the optional `zip`. It carries no worksheet totals or payment data.
4. Confirm the research pane says **Example data**. Review **Possible same-item listings**, **Alternatives**, and **Retailer evidence** when populated. Follow the displayed listing links only if needed. Fixture results use the reserved example domains and carry sample listing prices, never a real quote or stock promise for the ZIP.
5. Under **Compare your checkout quotes**, enter two test sellers. Set their checkout totals to `120.00` and `150.00`, and mark both **Exact item, available at this price**. Choose **Compare quotes**. The first seller wins by `$30.00`. Change the first row to **Needs confirmation** and verify that only the second qualifies. Turn on **Include extra protection**, verify a blank protection quote is excluded, then fill the protection totals and verify the arithmetic again.
6. Use **Find buying options** again and verify that the worksheet's entries and eligibility remain intact. Compare quotes should make no network request and should never copy a listing price or a research status into the manual form. Return to the recommendation and exercise **Check store savings** in fixture mode to verify that the original store-scope copy and example results still work.

Repeat the research form with the optional ZIP blank and confirm the request omits it. A ZIP narrows public research. Pickup at a particular store, delivery to an address, tax, and checkout total still need retailer confirmation. Check the workflow with keyboard navigation and at a narrow viewport. An error should leave both the manual worksheet and the retailer link usable.

## Fixture HTTP checks

Use a second terminal while the fixture runs. The commands use only synthetic inputs and send requests to loopback.

```sh
BASE=http://127.0.0.1:3017
BODY='{"cardId":"scarlett-2i2","prompt":"Compare Scarlett 2i2 listings","zip":"02139"}'

post_comparison() {
  curl -sS -i "$BASE/api/comparison" \
    -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data-binary "$1"
}

post_comparison "$BODY"
post_comparison '{"cardId":"unknown-card","prompt":"Show buying options"}'
post_comparison '{"cardId":"scarlett-2i2","prompt":"Show buying options","merchant":"example.invalid"}'
post_comparison '{"cardId":"scarlett-2i2","prompt":"Show buying options","zip":"wrong"}'
post_comparison '{broken-json'
curl -sS -i "$BASE/api/comparison"
curl -sS -i "$BASE/api/comparison" -H "Origin: $BASE" -H 'Content-Type: text/plain' --data-binary "$BODY"
curl -sS -i "$BASE/api/comparison" -H 'Origin: https://other.example' -H 'Content-Type: application/json' --data-binary "$BODY"
curl -sS -i "$BASE/api/comparison" -H 'Host: other.example' -H "Origin: $BASE" -H 'Content-Type: application/json' --data-binary "$BODY"
node -e 'console.log(JSON.stringify({cardId:"scarlett-2i2",prompt:"x".repeat(5000)}))' |
  curl -sS -i "$BASE/api/comparison" -H "Origin: $BASE" -H 'Content-Type: application/json' --data-binary @-
```

| Case | Expected HTTP response |
|---|---|
| Valid request | `200` and labelled fixture data |
| Unknown card | `404` |
| Extra field, invalid ZIP, malformed JSON | `400` |
| GET instead of POST | `405` |
| Non-JSON content type | `415` |
| Wrong origin or host | `403` |
| Body exceeds 4,096 bytes | `413` |

Restart the fixture on the same port with `COMPARISON_MODE=off` and repeat the valid request. Expect `404`, with the existing recommendation, store savings, and manual worksheet still available. Confirm the comparison endpoint is likewise unavailable in hosted and pilot fixture profiles. Attempting to start live comparison on a public profile or without required live configuration should fail without contacting a provider. [Profile setup](configuration.md)

With the local fixture running, use `bash scripts/validate-fixture.sh http://127.0.0.1:3017` to replay the existing recommendation, store-savings, and metrics smoke tests.

## Adversarial checklist

- [ ] **Explicit action.** Page render, refresh, typing into the prompt, and manual quote edits produce no automatic provider lookup. Rejected request inputs stop before research.
- [ ] **Evidence scope.** In stubs, include a different condition, incompatible variant, unrelated product, ambiguous merchant, or a non-USD offer. The result must not present them as confirmed exact matches or eligible checkout totals. Prices carry their listing origin, and a missing price, return term, or warranty stays unknown.
- [ ] **Location fidelity.** A national delivery policy, a public pickup page and a ZIP-specific search result provide context. They must not become verified store inventory, an arrival promise, or a ZIP-specific tax quote. With no supporting retailer source, the item stays **Needs confirmation**.
- [ ] **Content and links.** In offline stubs, use synthetic HTML-like titles, instruction-shaped excerpts and malformed or non-HTTPS links. Text must display inertly. Unsafe destinations must never become clickable links, retailer policy links must match the retailer, and link navigation must never be automatic.
- [ ] **Model output.** In an offline model stub, return an unknown product ID, an out-of-range amount, or a made-up stock, delivery or warranty claim. Those additions must never reach the reader. A model timeout or invalid output must leave any deterministic evidence intact and must not label fallback output as model-generated.
- [ ] **Retries and failure.** Use test doubles for timeout, upstream `429`, malformed results and partial failure. Verify no automatic retry and no fixture result presented as live. Check bounded research calls, a `429` on concurrent work or after 20 live actions per server start, and that a fresh explicit attempt remains possible after an eligible failure. Avoid consuming a live allowance to test a rate limit.
- [ ] **Privacy.** Inspect captured fixture or stub requests and logs using synthetic inputs. Comparison logs must not contain shopper prompts, ZIPs, credentials, session IDs, code references, link queries or raw provider responses. Serper receives product search terms and may receive the optional ZIP for pickup research. If Claude is enabled, it receives the shopper's research prompt and limited listing and evidence fields. Keep private details out of the prompt. No retailer may receive the shopper's quote totals, personal address, payment details, or model credentials. Keep HAR files and unredacted payloads out of review evidence.
- [ ] **Fixture fidelity.** Every illustration stays labelled **Example data**. The browser makes no requests to Serper, SimplyCodes, or a model in fixture mode. A checkout total and eligibility come only from the shopper's own worksheet or the retailer at checkout.

## Optional operator-only live check

Only an authorized operator should run this section by hand using their own keys. Load `AXIOMS_API_KEY` and `SERPER_API_KEY` through the local secret environment. Keep the server on loopback. Set `COMPARISON_AI=claude` only if testing AI with the operator's signed-in local CLI. [Provider access and allowance](provider-access.md)

```sh
PORT=3017 DEALS_MODE=live COMPARISON_MODE=live npm start
```

Open the existing recommendation and issue one comparison with a generic product request. Verify source labels, merchant names, observed listing prices, and the distinction between published terms and details that still need confirmation. Check each evidence source against the page it links to. If testing AI, verify every recommendation points to a displayed option and the displayed reason does not invent detail. Record network call counts without recording payloads. Collect no payment, submit no order, and do not send store feedback without a real shopper-confirmed outcome.

## Record results

| Item | Reviewer record |
|---|---|
| Candidate Git SHA and clean checkout | |
| Reviewer, date, OS and browser | |
| Node, npm and selected modes | |
| `npm ci`, `npm run check`, `npm test` status and totals | |
| Fixture browser and HTTP observations | |
| Negative cases exercised, expected result and observed result | |
| Provider call counts and how they were verified | |
| Live result by authorized operator, or pending | |
| Findings, severity and reproduction steps | |
| Redacted evidence links and checks still pending | |

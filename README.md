# Publisher savings card

A publisher card pairs a sourced product recommendation with two shopper actions. **Check store savings** shows store-level SimplyCodes offers and available checkout evidence. **Compare buying options** opens a worksheet for the shopper's own confirmed checkout quotes. On a local server it can also research listings: with example data by default in fixture mode, and with live searches only when `COMPARISON_MODE=live` is set.

The savings panel shows evidence and links to SimplyCodes or the store. The worksheet shows checkout totals in USD and keeps quote inputs in the current page.

## Run it

Use Node 24 (`.nvmrc`). Node runs the TypeScript directly.

```sh
npm ci
npm start
```

Open http://127.0.0.1:3000 and pick a recommendation.

1. Choose **Check store savings** to see a labelled **Example data** answer without contacting SimplyCodes.
2. Choose **Compare buying options**, describe what matters, and choose **Find buying options** to see example listings and retailer evidence.
3. In **Compare your checkout quotes**, enter two seller names and totals, and mark both as confirmed. Choose **Compare quotes** to see the difference.

Set `PORT` to choose another port or use `npm run dev` to restart on changes.

For a live check, read the access guide, set your own `AXIOMS_API_KEY` in an ignored `.env` file, and run `DEALS_MODE=live npm start`. [Provider access](docs/provider-access.md)

## Review and verify

```sh
npm run check
npm test
```

The tests run offline. With a fixture server running, `scripts/validate-fixture.sh` exercises the HTTP routes.

| If you want to… | Start here |
|---|---|
| Follow the 2.5-minute hackathon demo | [Demo script](docs/demo-runbook.md#track-2--deal-bs-detector--25-minute-pitch) |
| Review the worksheet, including eligibility and protection | [Browser walkthrough](docs/testing-and-validation.md#46-buying-options-worksheet), [comparison tests](test/compare.test.ts) |
| Independently validate or adversarially review automatic research | [Comparison validation guide](docs/comparison-validation.md) |
| Run a guided purchase comparison in Codex | [Purchase-decision guide](docs/purchase-decisions.md), [quote calculator tests](test/purchase-quote-totals.test.ts) |
| Trace a shopper action through the code | [Architecture and shopper flows](docs/architecture.md#shopper-flows) |
| Change a product rule, route or deployment setting | [Contributor guide](AGENTS.md), [documentation index](docs/README.md) |

The offline demo uses example data. [Video](docs/media/publisher-card-demo.mp4) · [Recommendation screenshot](docs/media/recommendation.png) · [Savings evidence screenshot](docs/media/savings-evidence.png) · [Quote comparison screenshot](docs/media/compare-quotes.png)

## Ways to run it

| Profile | Turned on by | Who can open it | Data |
|---|---|---|---|
| Local | nothing (the default) | this machine only | fixture or live |
| Docker preview | the `Dockerfile` | the Docker host only | fixture only |
| Hosted | `PUBLIC_HOST` and `ACCESS_TOKEN` | anyone with the access link | fixture or live |
| Pilot | `PILOT_MODE=1` on top of hosted | guests with the passphrase, up to a grant limit | fixture, or live within a request allowance |
| Vercel container preview | `VERCEL=1` (set by the platform) | whoever the platform admits | fixture only |

See the environment variables and setup steps for each profile. [Configuration](docs/configuration.md), [deployment](docs/deployment.md)

## Status

Imported on December 6, 2026 from the `productai-commerce` prototype at revision `d02c0c4`. The validation guide records the offline, browser, live and Docker checks. [Testing and validation](docs/testing-and-validation.md)

# Contributor guide

This file is for anyone changing the code, including coding agents. The [README](README.md) says how to run the application; the [product rules](docs/product-rules.md) say what it must and must not do.

## Before you change anything

1. Use Node 24. Run `npm ci`.
2. Read the [product rules](docs/product-rules.md). They are short and they are the reason most of the code looks the way it does.
3. Find the route or module you are changing in the [architecture guide](docs/architecture.md).

## While you work

- Keep each change tied to one verifiable shopper action.
- Run `npm run check` and `npm test`, then exercise the affected route by hand. The [validation guide](docs/testing-and-validation.md) has the commands.
- Work in fixture mode. It needs no credential. Tests are offline: they use local HTTP and a stubbed MCP transport, and they must stay that way.
- Never make a live provider call from a test, a script or an unattended agent. Live calls spend a per-account daily cap. Ask the operator to run a live check, or use your own key by hand. See [provider access](docs/provider-access.md).
- Keep secrets, session IDs, codes, code references, link queries and raw provider responses out of logs, commits, test fixtures and chat. Use reserved example domains in fixtures.
- Do not share the operator's API key, and do not ask for it.

## Rules the code must keep

- Make one merchant lookup on explicit shopper intent. Loading a page makes zero provider calls.
- Use a server-side credential. The browser sends only a card ID, or a feedback token and an outcome, or, for research, a card ID with the shopper's research prompt and an optional US ZIP.
- Validate provider responses, including tool-level errors, before showing anything.
- Preserve the provider's order and the original permitted destination.
- Display SimplyCodes attribution, the store-level scope sentence and provider timestamps when available.
- Submit feedback only for a shopper-confirmed outcome bound to the original merchant and the served code reference.
- Keep illustrative examples offline. Fixture data is for local runs, rehearsals and clearly labelled previews, and it always carries the **Example data** label.

## Where things go

- A new setting: `src/server.ts` or `src/pilot.ts`, a startup test, and a row in [configuration](docs/configuration.md).
- A new route or response field: `src/app.ts` or `src/contract.ts`, a test, and [the API reference](docs/api.md).
- A new reader state or wording: `src/reader/client.js` (or `src/reader/compare.js` for worksheet and research states), a test in `test/reader.test.ts`, and the state table in the [validation guide](docs/testing-and-validation.md).
- A new card: `src/cards.ts`. IDs must be unique, and the merchant must be an exact store domain.

Treat the [design record](docs/design-record/README.md) as dated history. Consult the [provider manual](https://developers.axioms.ai/) and test with an approved account before relying on a provider schema or entitlement.

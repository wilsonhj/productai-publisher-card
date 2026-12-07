# Provider access

Live mode calls SimplyCodes through the Axioms.ai MCP service. This page covers the endpoint, keys, the daily allowance and how to count calls against it.

## What the application calls

| Item | Value | Where |
|---|---|---|
| Endpoint | `https://mcp.axioms.ai/mcp/deals` (SimplyCodes verified deals) | `src/deals/live.ts` |
| Transport | MCP over Streamable HTTP, using the official TypeScript SDK | `package.json` |
| Lookup tool | `axioms_resolve_checkout`, called with the card's store domain and `limit: 3` | `src/deals/live.ts` |
| Store check tool (optional) | `get_merchant_verification`, called with the card's store domain, alongside every lookup when the provider lists it | `src/deals/live.ts` |
| Feedback tool | `report_code_outcome`, called only for a shopper-stated outcome | `src/deals/live.ts` |
| Credential | `Authorization: Bearer <key>` from `AXIOMS_API_KEY` | server environment only |

The service also offers a second server at `https://mcp.axioms.ai/mcp` (truth and verification). The same key works for both. This application does not use the second server.

Three provider facts shape the card:

- **Deals are reveal-only.** The card never receives or shows a code. An offer links to SimplyCodes, where the shopper reveals it.
- **Lookups take an exact store domain or a full brand name.** Each card names its store by exact domain, such as `guitarcenter.com`.
- **The answer is for the store.** The card says so in every state.

Consult the [provider manual](https://developers.axioms.ai/) and its [machine catalog](https://developers.axioms.ai/tools.json) before relying on a field or an entitlement.

## Keys

**Do not share the operator's API key.** The provider's rules say keys are per developer and must not be shared or resold, and that each caller attributes calls to their own key. A shared key also draws on one account's daily cap, and revoking it cuts off everyone at once.

To get your own:

1. Create an Axioms.ai account and request developer access at the [console](https://console.axioms.ai/).
2. Create a key at [console keys](https://console.axioms.ai/account/keys).

Keep it safe:

- Put it only in `AXIOMS_API_KEY`, set in your shell, in a local `.env` file, or in a host's secret store. `.env` is ignored by git, and `npm start` loads it when present.
- Never commit a key, bake one into an image, or paste one into an issue, pull request, chat or log.
- The server never logs or returns the key. In pilot mode it refuses to start if the key equals the guest passphrase or the operator token.
- If a key is exposed, revoke it in the console and create a new one.

## Working without a key

Everything except a real provider answer works in fixture mode with no credential:

1. `npm ci`, `npm run check` and `npm test` run offline against a transport stub.
2. `npm start` serves labelled example data.
3. For a live check of your branch, ask the operator to run it with their own key and record the result.

Automated agents and CI should stay in fixture mode. Run live checks by hand.

## The daily allowance

The operator's invitation allows **50 calls per UTC day** for the account. The day rolls over at 00:00 UTC, which is **4:00 pm Pacific Standard Time**.

What is and is not known:

- The provider gives no reading of calls remaining.
- It is not known whether session setup and discovery count as calls. Count conservatively: treat every outbound HTTP request as one call.
- The cap is per account. Other tools using the same key draw on it too.

### What one check costs

Counted as outbound HTTP requests, from `src/deals/live.ts` and observed runs:

| Action | Requests |
|---|---|
| First check after the server starts (opens a session: initialize, initialized, the standing stream, tool discovery, then the lookup and the store check) | about 6 |
| A further check while the session is open, with no reusable answer | 2 |
| A check that reuses a stored answer | 0 |
| A check while the server holds lookups after a provider rate limit | 0 |
| A check that times out | Only the requests already sent, with no cancellation request. If the session was still being opened and the provider had issued a session id, one more: the `DELETE` that ends that session. |
| A feedback report | 1 |
| Stopping the server (ends the session) | 1 |

So a rehearsal of one cold check, one warm check and a shutdown is about nine requests. The store check calls `get_merchant_verification`; the organizers say it does not count toward the promo cap, which has not been verified. If the provider does not list that tool, it is skipped and a check costs one request fewer.

Answer reuse is controlled by `LOOKUP_CACHE_SECONDS` (default 900, and 0 turns it off). Two cards for the same store share one stored answer. See [configuration](configuration.md).

### Keep a ledger

For any event, write down each use as it happens: who, the UTC time, what was run and the request count from the table above. "Remaining" is 50 minus everything since 00:00 UTC. If you do not know what else used the key, the remaining allowance is unknown, and a pilot should then run with no guest live allowance.

In pilot mode the server enforces its own ceiling, `PILOT_REQUEST_LIMIT`, on outbound requests for that process, and the operator can read the running count from `/api/metrics`. That ceiling protects the account from guests. It does not know about calls made elsewhere.

## Behind an outbound proxy

Node's built-in `fetch` ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` is set. Without it, a live check behind a corporate or sandbox proxy fails and the card reports an access or availability error. Set it in the shell that starts the server, for example `NODE_USE_ENV_PROXY=1 DEALS_MODE=live npm start`. It has no effect in `.env`: Node reads it before it loads that file (observed on Node 24.23).

## When a live check fails

| What the card shows | Likely cause | What to do |
|---|---|---|
| "Store checks require SimplyCodes access." (HTTP 403, `access`) | No key, a rejected key, or the account lacks the deals tools | Check `AXIOMS_API_KEY` is set for the server process and the account is approved. |
| "SimplyCodes is limiting store checks." with a wait in seconds when the provider gives one (HTTP 429, `rate_limited`) | The provider's burst or daily cap | Wait for the stated delay. If it is the daily cap, it lifts at 00:00 UTC. After a rate limit the server holds lookups until the provider's delay has passed, or for 30 seconds when the provider gave none. Until then it answers every check that needs the provider with `rate_limited` and the remaining seconds, and sends nothing, so checking again early costs no calls. The hold is per process, keeps the longest delay the provider asked for, and ends by time alone or on a restart. |
| "This pilot has used its store checks for now. You can still visit the retailer." (HTTP 429, `pilot_budget_exhausted`) | The process reached `PILOT_REQUEST_LIMIT` | Restart with a new allowance if the ledger permits. |
| "The store check is unavailable. You can still visit the retailer." (HTTP 502 or 504, `unavailable`) | Timeout after 10 seconds, a malformed answer, or an expired provider session | Check once more; an expired session is reopened on the next check. |

The exact wording for each state is in the [validation guide](testing-and-validation.md).

# Configuration

The server reads every setting from environment variables, once, at startup. All the reads are in `src/server.ts` and `src/pilot.ts`. There is no configuration file and no command-line option.

- A bad value stops the process before it listens. Node prints the error on stderr and exits with code 1.
- Only the first failing check is reported. Fix it and start again.
- Startup errors name the setting. They never print its value.
- A change takes effect only after a restart. A restart clears everything the process holds in memory. See [state lost on a restart](deployment.md#state-lost-on-a-restart).

For step-by-step instructions, see the [deployment guide](deployment.md). For where each rule is enforced, see the [architecture](architecture.md).

## Profiles

A profile is a combination of settings. The server has no profile switch; it works the profile out from what is set.

| Profile | Selected by | Listens on | Answers requests for | Who can open a card |
|---|---|---|---|---|
| Local | nothing (the default) | `127.0.0.1` | `127.0.0.1:<PORT>` and `localhost:<PORT>` | anyone on this machine |
| Fixture container (Docker) | `FIXTURE_LISTEN_ALL=1` in fixture mode | `0.0.0.0` | `127.0.0.1:<PORT>` and `localhost:<PORT>` | anyone on the Docker host |
| Hosted link | `PUBLIC_HOST` and `ACCESS_TOKEN` | `0.0.0.0` | `PUBLIC_HOST`, with no port | a browser that opened the access link in the last 12 hours |
| Pilot | `PILOT_MODE=1` on top of hosted | `0.0.0.0` | `PUBLIC_HOST`, with no port | a browser that entered the passphrase in the last 12 hours, up to `PILOT_GRANT_LIMIT` admissions |
| Vercel fixture preview | `VERCEL=1` and `VERCEL_URL` | `127.0.0.1`, or `0.0.0.0` with `FIXTURE_LISTEN_ALL=1` | `VERCEL_URL` | anyone who can reach that host |

Each profile runs with `DEALS_MODE=fixture` (labelled example data, no provider) or `DEALS_MODE=live` (the provider is called with `AXIOMS_API_KEY`). The two container previews are fixture only.

The server speaks plain HTTP in every profile. Hosted and pilot profiles expect a TLS proxy in front.

## Variable reference

| Variable | Purpose | Default | Secret |
|---|---|---|---|
| [`PORT`](#port) | Port to listen on | `3000` | no |
| [`DEALS_MODE`](#deals_mode) | Example data or the live provider | `fixture` | no |
| [`LOOKUP_CACHE_SECONDS`](#lookup_cache_seconds) | How long a store's answer is reused | `900` | no |
| [`AXIOMS_API_KEY`](#axioms_api_key) | Provider credential for live mode | none | **yes** |
| [`COMPARISON_MODE`](#comparison_mode) | Local automatic buying-options research | `fixture` on local fixture, `off` otherwise | no |
| [`SERPER_API_KEY`](#comparison_mode) | Serper credential for live comparison | none | **yes** |
| [`COMPARISON_AI`](#comparison_mode) | Optional local Claude advisor | `off` | no |
| [`PUBLIC_HOST`](#public_host) | Public host name; turns hosted mode on | none | no |
| [`ACCESS_TOKEN`](#access_token) | Access-link token, or pilot passphrase | none | **yes** |
| [`PILOT_MODE`](#pilot_mode) | Turns pilot mode on | off | no |
| [`PILOT_OPERATOR_TOKEN`](#pilot_operator_token) | Bearer token for pilot metrics | none | **yes** |
| [`PILOT_GRANT_LIMIT`](#pilot_grant_limit) | Admissions allowed per process | `25` | no |
| [`PILOT_REQUEST_LIMIT`](#pilot_request_limit) | Provider requests allowed per process | none | no |
| [`PILOT_FEEDBACK_LIMIT`](#pilot_feedback_limit) | Feedback reports allowed per process | smaller of `5` and the request limit | no |
| [`FIXTURE_LISTEN_ALL`](#fixture_listen_all) | Listen on all interfaces in fixture mode | off | no |
| [`VERCEL`](#vercel) | Marks a Vercel deployment | off | no |
| [`VERCEL_URL`](#vercel_url) | Host name of the Vercel deployment | none | no |
| [`NODE_USE_ENV_PROXY`](#node_use_env_proxy) | Read by Node, not the application: send outbound requests through a proxy | off | no |

Two rules cover empty values. The details are in each entry.

- **Empty counts as unset** for `LOOKUP_CACHE_SECONDS`, `PUBLIC_HOST` and `ACCESS_TOKEN`.
- **Empty is an error** for `PORT`, `DEALS_MODE`, `PILOT_MODE`, `PILOT_GRANT_LIMIT`, and in live pilot mode for `PILOT_REQUEST_LIMIT` and `PILOT_FEEDBACK_LIMIT`. Leave these out entirely to get the default. A deployment tool that passes `PORT=` with nothing after it stops the server.

### `PORT`

| | |
|---|---|
| Purpose | The TCP port the server listens on. |
| Allowed | An integer from 1 to 65535. |
| Default | `3000` |
| Empty | Refused, with the error below. |
| Invalid | `PORT must be an integer from 1 to 65535` |
| Needed by | Optional in every profile. The Docker run command sets it. See [Docker fixture preview](deployment.md#3-docker-fixture-preview). |

A port that is already taken is a different failure. Node reports `listen EADDRINUSE: address already in use` and exits with code 1.

### `DEALS_MODE`

| | |
|---|---|
| Purpose | Where store answers come from. |
| Allowed | `fixture` or `live`, in lower case. |
| Default | `fixture` |
| Empty | Refused, with the error below. |
| Invalid | `DEALS_MODE must be fixture or live` |
| Needed by | Local live and pilot live set it to `live`. Every other profile leaves it unset or `fixture`. |

In fixture mode the page carries an **Example data** label and no provider request is made. In live mode the server calls the provider with `AXIOMS_API_KEY`.

### `LOOKUP_CACHE_SECONDS`

| | |
|---|---|
| Purpose | How long one store's answer may be reused before the provider is asked again. |
| Allowed | A whole number of seconds, written in digits only. `0` turns reuse off. |
| Default | `900` (15 minutes) |
| Empty | Counts as unset. The default applies. |
| Invalid | `LOOKUP_CACHE_SECONDS must be a whole number of seconds, 0 or more` |
| Needed by | Optional in every profile. It applies in fixture mode too. |

A provider-stated lifetime can end an answer sooner. Errors are never stored. Answers are keyed by store, so two cards for the same store share one answer. Both shipped cards name `guitarcenter.com`.

### `AXIOMS_API_KEY`

| | |
|---|---|
| Purpose | The provider credential. The server sends it as a bearer token to `https://mcp.axioms.ai/mcp/deals` and nowhere else. |
| Allowed | Any non-blank string. Spaces around it are trimmed. |
| Default | None. |
| Empty, in fixture mode | Ignored. The variable is not read. |
| Empty, in live mode without pilot | **No startup error.** The server starts, makes no provider request, and answers every store check with HTTP 403 and `"error":"access"`. |
| Empty, in live pilot mode | `Live pilot requires a separate AXIOMS_API_KEY` |
| Invalid | In live pilot mode, a key equal to `ACCESS_TOKEN` or `PILOT_OPERATOR_TOKEN` is refused with the same error. The server cannot tell whether the provider accepts a key until the first check. |
| Needed by | Local live, hosted live and pilot live. |

See [provider access](provider-access.md) for how to get and protect a key.

### `COMPARISON_MODE`

- `off` keeps the browser-only manual quote worksheet available.
- `fixture` enables labelled examples on a loopback server using `DEALS_MODE=fixture`. No provider or model is contacted.
- `live` requires a loopback server, `DEALS_MODE=live` and the operator's own `SERPER_API_KEY`. The server admits one live comparison at a time and 20 per process start.
- `COMPARISON_AI=claude` optionally uses the operator's authenticated Claude CLI in live mode. The CLI receives the entered priorities and a shortlist. Keep personal details out of the prompt. `off` is the default.
  The step uses the Claude CLI's own login. No API key from the server's environment is passed to it, so an `ANTHROPIC_API_KEY` set for the server is not used or billed. The CLI receives only `HOME`, `PATH`, `USER` and `LANG`, and, when set, the proxy variables `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` (in upper or lower case), the certificate variables `NODE_EXTRA_CA_CERTS` and `SSL_CERT_FILE`, and the configuration variables `CLAUDE_CONFIG_DIR`, `XDG_CONFIG_HOME` and `TMPDIR`.

Hosted, pilot, container, and Vercel preview settings keep automatic research off. Empty comparison settings use their defaults. [Comparison validation guide](comparison-validation.md)

### `PUBLIC_HOST`

| | |
|---|---|
| Purpose | The public host name. With `ACCESS_TOKEN`, it turns hosted mode on. |
| Allowed | A host name alone, such as `cards.example.com`: letters, digits, hyphens and dots. No scheme, port, path, spaces or user name. Capitals are accepted and lowered. |
| Default | None. Hosted mode is off. |
| Empty | Counts as unset. |
| Invalid, set without `ACCESS_TOKEN` | `PUBLIC_HOST and ACCESS_TOKEN must be set together, or both left unset` |
| Invalid, wrong shape | `PUBLIC_HOST must be a host name alone, with no scheme, port or path` |
| Needed by | Hosted link and pilot. |

In hosted mode the server:

- listens on `0.0.0.0`;
- answers only requests whose `Host` header equals `PUBLIC_HOST` exactly, with no port, and answers 403 to every other host, including on `/health`;
- accepts API writes only with `Origin: https://<PUBLIC_HOST>`;
- marks cookies `Secure` and sends `Strict-Transport-Security: max-age=31536000`.

### `ACCESS_TOKEN`

| | |
|---|---|
| Purpose | In hosted link mode, the token in the access link `https://<PUBLIC_HOST>/?access=<ACCESS_TOKEN>`. In pilot mode, the passphrase guests type. |
| Allowed | At least 24 characters. In pilot mode it must also have no space at either end. |
| Default | None. Hosted mode is off. |
| Empty | Counts as unset. |
| Invalid, set without `PUBLIC_HOST` | `PUBLIC_HOST and ACCESS_TOKEN must be set together, or both left unset` |
| Invalid, too short | `ACCESS_TOKEN must be at least 24 characters` |
| Invalid, pilot mode, space at either end | `ACCESS_TOKEN must have no surrounding whitespace in pilot mode` |
| Needed by | Hosted link and pilot. |

For the access link, use characters that need no URL encoding. `openssl rand -hex 24` prints 48 such characters. A pilot passphrase may contain spaces in the middle; the server trims what the guest types before comparing.

### `PILOT_MODE`

| | |
|---|---|
| Purpose | Turns pilot mode on. Pilot mode replaces the access link with a passphrase form, caps admissions, and gives the metrics to the operator only. |
| Allowed | `0` or `1`. |
| Default | Off when unset. |
| Empty | Refused, with the first error below. |
| Invalid | `PILOT_MODE must be 0 or 1` |
| Invalid, `1` without hosted mode | `Pilot mode requires PUBLIC_HOST and ACCESS_TOKEN` |
| Invalid, unset while another pilot setting is set | `<NAME> is set but PILOT_MODE is not. Set PILOT_MODE=1 for a pilot run, or PILOT_MODE=0 to run without it`, where `<NAME>` is the first of `PILOT_REQUEST_LIMIT`, `PILOT_FEEDBACK_LIMIT`, `PILOT_GRANT_LIMIT` and `PILOT_OPERATOR_TOKEN` that is set |
| Needed by | Pilot. |

When `PILOT_MODE` is unset and any of `PILOT_REQUEST_LIMIT`, `PILOT_FEEDBACK_LIMIT`, `PILOT_GRANT_LIMIT` or `PILOT_OPERATOR_TOKEN` is set to a non-empty value, the server refuses to start, so pilot settings left in place without the switch never start a hosted server with no request ceiling and no guest cap. When `PILOT_MODE=0`, none of the other `PILOT_*` variables is read. A mistake in them goes unnoticed until pilot mode is turned on.

### `PILOT_OPERATOR_TOKEN`

| | |
|---|---|
| Purpose | The bearer token that reads `GET /api/metrics` in pilot mode. A guest's cookie does not open the metrics. |
| Allowed | At least 24 characters, no space at either end, and different from `ACCESS_TOKEN`. |
| Default | None. |
| Empty | Refused in pilot mode, with the second error below. |
| Invalid, space at either end | `PILOT_OPERATOR_TOKEN must have no surrounding whitespace` |
| Invalid, missing, short, or equal to `ACCESS_TOKEN` | `PILOT_OPERATOR_TOKEN must be distinct from ACCESS_TOKEN and at least 24 characters` |
| Needed by | Pilot, fixture and live. |

### `PILOT_GRANT_LIMIT`

| | |
|---|---|
| Purpose | The number of admissions the process will issue. Each correct passphrase entry from a browser without a valid grant uses one. |
| Allowed | A whole number, 1 or more, written in digits only. |
| Default | `25` |
| Empty | Refused, with the error below. |
| Invalid | `PILOT_GRANT_LIMIT must be a whole number of at least 1` |
| Needed by | Optional in pilot, fixture and live. |

The count never goes down while the process runs. An expired admission does not free a place, and a guest who enters the passphrase on two devices uses two. A guest who enters it again in a browser that still holds a valid grant keeps that grant and uses no place. A browser whose grant has expired, or whose `access` cookie is unknown or malformed, uses a new one. When the limit is reached the next correct entry from a browser without a valid grant gets HTTP 503 and a page headed **Pilot session is full**. A guest already admitted who enters the passphrase again is redirected as usual. The metrics do not report how many admissions have been issued.

### `PILOT_REQUEST_LIMIT`

| | |
|---|---|
| Purpose | The ceiling on outbound HTTP requests to the provider for this process. |
| Allowed | A whole number, 0 or more, written in digits only. `0` sends nothing to the provider. |
| Default | None. It is required in live pilot mode. |
| Empty | Refused in live pilot mode, with the error below. |
| Invalid | `PILOT_REQUEST_LIMIT must be a whole number of at least 0` |
| Needed by | Pilot live. In pilot fixture mode it is not read, so any value is accepted. |

See [sizing the pilot request limit](#sizing-the-pilot-request-limit).

### `PILOT_FEEDBACK_LIMIT`

| | |
|---|---|
| Purpose | The ceiling on feedback reports sent to the provider for this process. Each report also uses one request from `PILOT_REQUEST_LIMIT`. |
| Allowed | A whole number from 0 to `PILOT_REQUEST_LIMIT`, written in digits only. `0` turns guest feedback off: offers are shown without a feedback form. |
| Default | The smaller of `5` and `PILOT_REQUEST_LIMIT`. |
| Empty | Refused in live pilot mode, with the first error below. |
| Invalid | `PILOT_FEEDBACK_LIMIT must be a whole number of at least 0` |
| Invalid, above the request limit | `PILOT_FEEDBACK_LIMIT must not exceed PILOT_REQUEST_LIMIT` |
| Needed by | Optional in pilot live. In pilot fixture mode it is not read, and feedback is always off. |

The largest value the three whole-number pilot settings accept is 9007199254740991.

### `FIXTURE_LISTEN_ALL`

| | |
|---|---|
| Purpose | Makes a fixture-mode server listen on `0.0.0.0` instead of `127.0.0.1`, so a container can publish its port. |
| Allowed | `1` turns it on. |
| Default | Off. |
| Empty or any other value | Off, with no error. `true` does not turn it on. |
| Needed by | Docker fixture and Vercel fixture preview. The `Dockerfile` sets it. |

It has no effect in live mode. It does not change which hosts are answered: without hosted settings the server still answers only `127.0.0.1:<PORT>` and `localhost:<PORT>`.

### `VERCEL`

| | |
|---|---|
| Purpose | Marks a Vercel deployment. With `1`, the server allows the fixture preview only and takes its host name from `VERCEL_URL`. |
| Allowed | `1` turns it on. |
| Default | Off. |
| Empty or any other value | Off, with no error. |
| Invalid, `1` with `DEALS_MODE=live` or with hosted settings | `Use the Vercel deployment for the fixture preview only` |
| Needed by | Vercel fixture preview. Whether the platform sets it for a container deployment is not verified here. |

### `VERCEL_URL`

| | |
|---|---|
| Purpose | The one host name the Vercel fixture preview answers. |
| Allowed | A host name alone, in lower case: letters, digits, hyphens and dots. No scheme, port or path. |
| Default | None. |
| Unset, with `VERCEL=1` | **No startup error.** The server falls back to the local rule and answers only `127.0.0.1:<PORT>` and `localhost:<PORT>`. Every request for a public host name gets 403. |
| Empty or wrong shape, with `VERCEL=1` | `A fixture preview requires an isolated HTTPS fixture host` |
| Needed by | Vercel fixture preview. It is read only when `VERCEL=1`. |

### `NODE_USE_ENV_PROXY`

| | |
|---|---|
| Purpose | Read by Node itself, not by the application. With `1`, Node's built-in `fetch` sends requests through the proxy named in `HTTPS_PROXY`, and honours `NO_PROXY`. |
| Allowed | `1` turns it on. |
| Default | Off. Node's `fetch` then connects directly and ignores `HTTPS_PROXY`. |
| Empty or invalid | Not checked by the application. No startup error. |
| Needed by | Any live profile on a network where outbound HTTPS must go through a proxy. |

Set it in the real environment of the server process: the shell, the service definition or the host's settings. **It does not work from `.env`.** On Node v24.23.0, `NODE_USE_ENV_PROXY=1` in `.env` was ignored and `fetch` connected directly. `HTTPS_PROXY` itself may be in `.env`.

### Set but not read

The `Dockerfile` sets `NODE_ENV=production`. No code in `src/` reads `NODE_ENV`. Whether a dependency reads it was not checked.

## Which settings go together

Lines in angle brackets are placeholders. Replace them; never commit the result.

### Local fixture

No setting is needed.

```sh
npm start
```

### Local live

In `.env`, which git ignores:

```sh
DEALS_MODE=live
AXIOMS_API_KEY=<your provider key>
```

### Hosted link

```sh
PUBLIC_HOST=cards.example.com
ACCESS_TOKEN=<random string, 24 characters or more>
```

Add `DEALS_MODE=live` and `AXIOMS_API_KEY` for live answers. Hosted link mode has no request limit of its own.

### Pilot fixture rehearsal

```sh
PUBLIC_HOST=cards.example.com
ACCESS_TOKEN=<guest passphrase, 24 characters or more>
PILOT_MODE=1
PILOT_OPERATOR_TOKEN=<operator token, 24 characters or more, different from the passphrase>
PILOT_GRANT_LIMIT=25
```

No provider key is needed. `PILOT_REQUEST_LIMIT` and `PILOT_FEEDBACK_LIMIT` are not read, so the rehearsal does not prove those two values are valid.

### Pilot live

```sh
DEALS_MODE=live
AXIOMS_API_KEY=<the operator's provider key>
PUBLIC_HOST=cards.example.com
ACCESS_TOKEN=<guest passphrase, 24 characters or more>
PILOT_MODE=1
PILOT_OPERATOR_TOKEN=<operator token, 24 characters or more>
PILOT_GRANT_LIMIT=25
PILOT_REQUEST_LIMIT=<whole number from the allowance ledger>
PILOT_FEEDBACK_LIMIT=0
```

The three secrets must be three different values. Leave `PILOT_FEEDBACK_LIMIT` out to allow up to five guest reports.

### Docker fixture

The image sets these itself:

```sh
NODE_ENV=production
DEALS_MODE=fixture
FIXTURE_LISTEN_ALL=1
```

The run command adds one:

```sh
PORT=43173
```

### Vercel fixture preview

```sh
VERCEL=1
VERCEL_URL=<deployment host name, expected from the platform>
DEALS_MODE=fixture
FIXTURE_LISTEN_ALL=1
```

`DEALS_MODE` and `FIXTURE_LISTEN_ALL` come from the `Dockerfile`. Do not set `PUBLIC_HOST`, `ACCESS_TOKEN`, `PILOT_MODE` or `AXIOMS_API_KEY`.

### Combinations the server refuses

| Combination | Startup error |
|---|---|
| `PUBLIC_HOST` without `ACCESS_TOKEN`, or the reverse | `PUBLIC_HOST and ACCESS_TOKEN must be set together, or both left unset` |
| `PILOT_MODE` unset, and `PILOT_REQUEST_LIMIT`, `PILOT_FEEDBACK_LIMIT`, `PILOT_GRANT_LIMIT` or `PILOT_OPERATOR_TOKEN` set to a non-empty value | `<NAME> is set but PILOT_MODE is not. Set PILOT_MODE=1 for a pilot run, or PILOT_MODE=0 to run without it`, naming the first of the four that is set |
| `PILOT_MODE=1` without `PUBLIC_HOST` and `ACCESS_TOKEN` | `Pilot mode requires PUBLIC_HOST and ACCESS_TOKEN` |
| `PILOT_MODE=1` and `ACCESS_TOKEN` with a space at either end | `ACCESS_TOKEN must have no surrounding whitespace in pilot mode` |
| `PILOT_MODE=1` and `PILOT_OPERATOR_TOKEN` missing, shorter than 24 characters, or equal to `ACCESS_TOKEN` | `PILOT_OPERATOR_TOKEN must be distinct from ACCESS_TOKEN and at least 24 characters` |
| `PILOT_MODE=1`, `DEALS_MODE=live`, and `AXIOMS_API_KEY` missing, blank, or equal to `ACCESS_TOKEN` or `PILOT_OPERATOR_TOKEN` | `Live pilot requires a separate AXIOMS_API_KEY` |
| `PILOT_MODE=1`, `DEALS_MODE=live`, and no `PILOT_REQUEST_LIMIT` | `PILOT_REQUEST_LIMIT must be a whole number of at least 0` |
| `PILOT_FEEDBACK_LIMIT` greater than `PILOT_REQUEST_LIMIT` in live pilot mode | `PILOT_FEEDBACK_LIMIT must not exceed PILOT_REQUEST_LIMIT` |
| `VERCEL=1` and `DEALS_MODE=live` | `Use the Vercel deployment for the fixture preview only` |
| `VERCEL=1` and hosted settings, with or without `PILOT_MODE=1` | `Use the Vercel deployment for the fixture preview only` |
| `VERCEL=1` and `VERCEL_URL` empty, or with a scheme, port, path or capital letter | `A fixture preview requires an isolated HTTPS fixture host` |

The checks run in this order: `PORT`, `DEALS_MODE`, `LOOKUP_CACHE_SECONDS`, the `PUBLIC_HOST` and `ACCESS_TOKEN` pair, the pilot settings in the order of the table, the Vercel rule, and last the shape of `VERCEL_URL`, `PUBLIC_HOST` and `ACCESS_TOKEN`.

### Combinations the server accepts but that do not do what you want

These start without an error.

| Combination | What happens |
|---|---|
| `DEALS_MODE=live` with no `AXIOMS_API_KEY`, outside pilot mode | Every store check answers 403 `access`. No provider request is made. |
| `FIXTURE_LISTEN_ALL=1` with `DEALS_MODE=live` and no hosted settings | The setting is ignored. The server listens on `127.0.0.1` only, so a container's published port reaches nothing. |
| `VERCEL=1` with no `VERCEL_URL` | The server answers loopback host names only. Public requests get 403. |
| `PILOT_*` settings with `PILOT_MODE=0` | They are ignored and not validated. |
| `PILOT_REQUEST_LIMIT` or `PILOT_FEEDBACK_LIMIT` in pilot fixture mode | They are ignored and not validated. |
| `PILOT_REQUEST_LIMIT` from 1 to 4 | The allowance is spent on session setup and no guest gets an answer. See below. |
| `NODE_USE_ENV_PROXY=1` in `.env` | Node ignores it there. |

## Secrets

Three variables are secrets:

| Variable | What it opens |
|---|---|
| `AXIOMS_API_KEY` | The provider account and its daily allowance. |
| `ACCESS_TOKEN` | The hosted card, and in pilot mode a guest admission. |
| `PILOT_OPERATOR_TOKEN` | The pilot metrics. |

In live pilot mode the server refuses to start unless all three differ.

A secret may live in three places:

1. **The shell** of the person starting the server, for one run.
2. **A `.env` file** in the project folder. `npm start` and `npm run dev` load it with Node's `--env-file-if-exists=.env`. Git ignores `.env` and `.env.*`, with `.env.example` as the one exception. A value already set in the shell wins over the file.
3. **The host's secret store**, delivered to the process as environment variables.

A secret must never appear in:

- **git**: not in a commit, a branch, an issue or a pull request;
- **an image**: not in the `Dockerfile`, a build argument or a copied file;
- **logs**: not in the application's, the proxy's or the shell's;
- **chat**, email, screenshots or screen shares.

What the code does to help:

- The Docker image contains no credential. `.dockerignore` admits only `Dockerfile`, `package.json`, `package-lock.json` and `src/` into the build. The `Dockerfile` sets only `NODE_ENV`, `DEALS_MODE` and `FIXTURE_LISTEN_ALL`. Its start command does not load `.env`.
- Startup errors and the request log never contain a token, a passphrase, a cookie or the provider key. The tests assert this for the access token, the operator token and both cookies.
- The access cookie holds a random grant, not `ACCESS_TOKEN`.

What the code cannot do:

- The access link carries `ACCESS_TOKEN` in the URL. The server never logs it, but a proxy in front may. See [what the proxy must do](deployment.md#what-the-proxy-must-do).
- A secret typed on a command line can stay in shell history. Prefer `.env` or the host's secret store.

`.env.example` holds commented placeholders only. Copy it to `.env`, then uncomment and fill in what you need.

To rotate a secret, change the value and restart. A restart also ends every admission, whatever changed.

## Sizing the pilot request limit

`PILOT_REQUEST_LIMIT` counts **outbound HTTP requests to the provider**, not store checks. The count is taken in one place: the `fetch` wrapper that `src/deals/live.ts` gives the MCP transport calls `budget.dispatch()` before every request. `src/deals/budget.ts` refuses the request with `pilot_budget_exhausted` once the count reaches the limit.

### What counts

| Request | When it is sent | Count | Confirmed by |
|---|---|---|---|
| `POST` `initialize` | The first check or report after start opens a provider session | 1 | test |
| `POST` `notifications/initialized` | Same | 1 | test |
| `GET` standing stream | Same | 1 | test |
| `POST` `tools/list` | Same. One per page of the provider's tool list | 1 or more | test, for one page. More pages: code reading only |
| `POST` `tools/call`, lookup | Each store check that is not served from a stored answer | 1 | test |
| `POST` `tools/call`, report | Each guest feedback report. It also counts against `PILOT_FEEDBACK_LIMIT` | 1 | test |
| `DELETE` | At shutdown, to end the session. Also after a session open fails part-way | 1 | test, for shutdown. Local run against a stub, for a failed open |

The test is `a pilot charges for setup, discovery, lookup, standing GET, and DELETE` in `test/deals.test.ts`. It shows 5 requests after the first check and 6 after shutdown.

So:

- The **first** check costs **5** requests: four to open the session and one for the lookup.
- Each **later** check that reaches the provider costs **1**.
- A check served from a stored answer costs **0**. With reuse on, so does a second check for the same store that arrives while the first is still in flight.
- A check made while the server holds lookups after a provider rate limit costs **0**. The server answers it with 429 `rate_limited` and sends nothing. See [provider access](provider-access.md#when-a-live-check-fails).
- A call that passes its 10-second deadline costs only the requests already sent. No `notifications/cancelled` request follows. The one exception is a session that is still being opened when the deadline passes: once the provider has issued a session id, the server ends that session with one `DELETE`, under its own one-second deadline, and in a pilot that `DELETE` counts against the allowance. The test is `an abandoned discovery can still terminate its negotiated remote session` in `test/session.test.ts`.
- A **feedback report** costs **1**.
- A clean **shutdown** costs **1**.

A request is charged when it is sent, whatever comes back. A provider error, a rate-limit answer or a timeout still spends it.

These cost more than one request:

| Event | Cost | Confirmed by |
|---|---|---|
| The provider drops the session, then the next call | 5: four to reopen and the call. The lost session gets no `DELETE` | test |
| The key lacks one of the two tools | 5 on **every** check: four to open, one `DELETE`, and the guest sees an access error | local run against a stub |

The last row matters. With a key that is not entitled to the deals tools, each guest click spends five requests and returns nothing. Make one check yourself before you admit guests.

### Why 1 to 4 are wasteful

The first lookup needs five requests. With a limit of 1, 2, 3 or 4, the server spends the whole allowance opening the session and is refused before it can send the lookup. Guests get "This pilot has used its store checks for now", and the provider account has still been charged for the setup requests. A test with limits of 2 and 4 confirms that no tool call is sent. A local run with a limit of 3 gave the same result.

| Limit | Result |
|---|---|
| `0` | Nothing is sent to the provider. Every check answers 429 `pilot_budget_exhausted`. Use it to rehearse the exhausted state in live mode. |
| `1` to `4` | Setup requests are sent and charged. No lookup completes. |
| `5` | One lookup. The shutdown `DELETE` is refused locally, so the provider session is not ended cleanly. |
| `6` | One lookup and a clean shutdown, or two lookups and no clean shutdown. |

### Working out a value

Add up:

1. **4** for opening the session.
2. **1 for each fresh lookup.** With the default `LOOKUP_CACHE_SECONDS=900` and one store, that is at most one every 15 minutes. A shorter provider lifetime, or errors, add more: errors are not stored, so each retry is a new request, except a retry during the hold after a provider rate limit, which sends nothing.
3. **1 for each feedback report** you allow, up to `PILOT_FEEDBACK_LIMIT`.
4. **1** for the shutdown.
5. **A reserve** for the costly events above: 5 for each session reopen.

An example, not a recommendation: a 90-minute session, one store, the default cache, five feedback reports, and a reserve for one reopen.

```text
4 setup + 6 lookups + 5 reports + 1 shutdown + 5 reopen = 21
```

Then check that number against what the provider account can afford.

### What the application cannot know

- **The provider's own cap is per account and outside the application's knowledge.** The application never learns how much of it remains. It sees the cap only as a rate-limit answer, which the card shows as "SimplyCodes is limiting store checks." See [provider access](provider-access.md) for the cap and how to keep a ledger.
- **Other uses of the same key.** A developer's rehearsal, another process or another tool draws on the same account. `PILOT_REQUEST_LIMIT` does not see them.
- **Earlier runs.** The count is held in memory and starts at zero on every start. A restart hands the process the full `PILOT_REQUEST_LIMIT` again, although the account has already been charged for the earlier run. Turn off automatic restarts for a pilot, and charge a stopped run's whole allowance to the ledger unless you read its final count.
- **Whether the provider counts setup requests** against its cap. Counting every request is the conservative choice, and it is what the application does.

The operator can read the running count at any time. In live pilot mode `GET /api/metrics` returns a `pilotBudget` object with `limit`, `dispatched`, `remaining`, `feedbackLimit` and `feedbackDispatched`. See [reading the metrics](deployment.md#reading-the-metrics).

Outside pilot mode there is no request limit at all. A live server in the local or hosted link profile sends a provider request for every check that the cache does not answer.

## How this page was checked

Checked against the code on 2026-12-06 with Node v24.23.0.

| Statement | How |
|---|---|
| Error text for `PORT`, `DEALS_MODE`, `LOOKUP_CACHE_SECONDS`, `PUBLIC_HOST`, `ACCESS_TOKEN`, `PILOT_MODE`, `PILOT_OPERATOR_TOKEN`, `PILOT_GRANT_LIMIT`, `VERCEL` with hosted settings, and `VERCEL_URL` | Started `src/server.ts` in fixture mode with the bad value and read stderr. |
| Error text for `AXIOMS_API_KEY`, `PILOT_REQUEST_LIMIT` and `PILOT_FEEDBACK_LIMIT` | Called `pilotSettings` from `src/pilot.ts` directly. The server was not started in live mode. |
| Listening address and host rule for each profile | Started each profile in fixture mode and sent requests on loopback. |
| `VERCEL=1` with `DEALS_MODE=live`; live mode with no key | Code reading and the test suite. Not run. |
| What counts against the request limit | The tests named above, plus a local run of `src/deals/live.ts` against a stub in place of the provider. |
| `.env` loading, shell precedence and `NODE_USE_ENV_PROXY` | Local runs of Node v24.23.0 against a loopback listener. |
| Docker image contents | Reading `Dockerfile` and `.dockerignore`. No image was built. |

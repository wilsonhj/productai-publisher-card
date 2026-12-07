# Deployment

This guide covers each way to run the publisher card, then day-to-day operations. The [README](../README.md) has the short version. Every setting named here is defined in the [configuration reference](configuration.md), and the [architecture](architecture.md) explains how the access profiles work.

| # | Way to run it | Data | Who can open it |
|---|---|---|---|
| 1 | [Local development](#1-local-development) | fixture | this machine |
| 2 | [Local live](#2-local-live) | live | this machine |
| 3 | [Docker fixture preview](#3-docker-fixture-preview) | fixture | the Docker host |
| 4 | [Hosted behind a TLS proxy](#4-hosted-behind-a-tls-proxy) | fixture or live | holders of the access link |
| 5 | [Pilot run](#5-pilot-run) | fixture or live | guests with the passphrase |
| 6 | [Vercel container fixture preview](#6-vercel-container-fixture-preview) | fixture | anyone who can reach the deployment host |

Facts that hold for all of them:

- The server is one Node process. It speaks plain HTTP.
- There is no build step. Node 24 runs the TypeScript in `src/` directly.
- There is no database and no file storage. All state is in process memory and is lost on a restart.
- The server checks the `Host` header of every request, including `/health`. A request for any other host gets 403.

Not everything here could be tried. Docker was not available where this guide was written, and no live, hosted or Vercel deployment was made. [What was and was not verified](#what-was-and-was-not-verified) lists each case.

## 1. Local development

You need Node 24. `package.json` requires `node >=24` and `.nvmrc` says `24`. The CI workflow reads the version from `.nvmrc`.

1. Check the Node version. It must print `v24` or later.

   ```sh
   node --version
   ```

2. Install the locked dependencies. This needs network access to the npm registry.

   ```sh
   npm ci
   ```

3. Start the server.

   ```sh
   npm start
   ```

   It prints:

   ```text
   Listening on http://127.0.0.1:3000 (fixture)
   ```

   With no `.env` file, Node also prints `.env not found. Continuing without it.` on stderr. That is not an error.

4. Open http://127.0.0.1:3000. The page lists the two shipped cards. Open one and choose **Check store savings**. The page carries an **Example data** label and no provider is contacted.

5. Stop the server with Ctrl+C.

Other commands:

| Command | What it does |
|---|---|
| `npm run dev` | The same as `npm start`, with Node's `--watch`. The server restarts when a source file changes. Each restart clears the in-memory state. |
| `PORT=3001 npm start` | Listens on another port. |
| `npm run check` | Type-checks `src/` and syntax-checks the browser script. |
| `npm test` | Runs the test suite. It uses local HTTP and a stubbed provider. |

Things to know:

- **Port.** The default is 3000. If the port is taken, Node reports `listen EADDRINUSE` and exits.
- **Address.** The server listens on `127.0.0.1` only. Another machine cannot connect.
- **Host names.** It answers `http://127.0.0.1:<port>` and `http://localhost:<port>`. This guide uses `127.0.0.1`, which is the address the server binds.
- **`.env`.** Both `npm start` and `npm run dev` load `.env` from the project folder when it exists. A value set in the shell wins over the same name in the file.

See [testing and validation](testing-and-validation.md) for what to check after a change.

## 2. Local live

Live mode makes real provider calls on your account. Read [provider access](provider-access.md) first. Outside pilot mode the server has no request limit: every check that the cache does not answer is a provider request.

1. Copy the example settings file.

   ```sh
   cp .env.example .env
   ```

2. Edit `.env` so that it holds these two lines with no `#` in front. Put your own key in place of the placeholder.

   ```sh
   DEALS_MODE=live
   AXIOMS_API_KEY=<your provider key>
   ```

   Git ignores `.env`. Do not put the key anywhere else in the project.

3. Start the server.

   ```sh
   npm start
   ```

   It prints `Listening on http://127.0.0.1:3000 (live)`. No provider request is made yet. The provider session opens on the first check.

4. Open a card and choose **Check store savings** once. The first check after a start costs five provider requests. Later checks cost one, or none while the stored answer is reused.

5. Stop the server with Ctrl+C. The server then ends the provider session with one more request.

If you start in live mode with no key, the server still starts. Every check then answers 403 and the card says "Store checks require SimplyCodes access."

### Behind an outbound HTTPS proxy

Node's built-in `fetch` connects directly unless told otherwise. On a network where outbound HTTPS must go through a proxy, set `NODE_USE_ENV_PROXY=1` so that Node uses `HTTPS_PROXY`.

1. Make sure `HTTPS_PROXY` names the proxy. It may be set in the shell or in `.env`.

2. Start the server with `NODE_USE_ENV_PROXY=1` **in the shell**.

   ```sh
   NODE_USE_ENV_PROXY=1 npm start
   ```

`NODE_USE_ENV_PROXY` does not work from `.env`. On Node v24.23.0 it was ignored there and `fetch` connected directly.

The server calls one outbound host, `mcp.axioms.ai` on port 443. Without the proxy setting on such a network, live checks fail. Which error the card shows depends on how the network refuses the direct connection; that was not tested.

## 3. Docker fixture preview

The image serves example data only. It contains no credential.

The commands in this section were not run for this guide. Docker was not available.

### What the image contains

From `Dockerfile` and `.dockerignore`:

| Item | Detail |
|---|---|
| Base image | `node:24-bookworm-slim` |
| Application files | `package.json`, `package-lock.json` and `src/`, under `/app` |
| Dependencies | Production dependencies only, installed with `npm ci --omit=dev --ignore-scripts`. No TypeScript compiler is needed at run time. |
| Left out | Tests, docs, examples, scripts, `.git` and any `.env`. `.dockerignore` excludes everything except `Dockerfile`, `package.json`, `package-lock.json` and `src/`. |
| User | `node`, not root |
| Environment | `NODE_ENV=production`, `DEALS_MODE=fixture`, `FIXTURE_LISTEN_ALL=1` |
| Port | `EXPOSE 3000`, the default when `PORT` is not set |
| Start command | `node src/server.ts`. It does not load `.env`. |

### Build and run

1. Build the image from the project folder. This needs network access for the base image and the npm registry.

   ```sh
   docker build -t productai-publisher-card:fixture .
   ```

2. Run it. Use the same port number in all three places.

   ```sh
   docker run -d --name publisher-card-fixture -e PORT=43173 -p 127.0.0.1:43173:43173 productai-publisher-card:fixture
   ```

3. Open http://127.0.0.1:43173 on the Docker host. The page says **Example data**.

4. Check that it is healthy.

   ```sh
   curl -s http://127.0.0.1:43173/health
   ```

   It prints `{"status":"ok"}`.

### Why the port must be the same on both sides

The reason is the host check in `src/app.ts` (`allowedHost`). Without hosted settings, the server answers a request only when its `Host` header is `127.0.0.1:<port>` or `localhost:<port>`, where `<port>` is the port the server itself is listening on inside the container.

The browser builds the `Host` header from the address you typed, so it carries the port published on the Docker host. If the mapping were `-p 127.0.0.1:8080:3000`, the browser would send `Host: 127.0.0.1:8080` to a server listening on 3000. The two differ, and every request, including `/health`, would get 403. API writes are checked the same way through the `Origin` header.

So:

- `-e PORT=43173` moves the listener inside the container to 43173.
- `-p 127.0.0.1:43173:43173` publishes that same port, and only on the host's loopback interface.

The 403 was confirmed without Docker: a fixture server listening on one port answered 403 to a request whose `Host` header named another port.

The same rule means the preview cannot be opened from another machine by the Docker host's network name or address. Those host names are not `127.0.0.1` or `localhost`.

### Manage the container

| Task | Command |
|---|---|
| See the logs | `docker logs publisher-card-fixture` |
| Follow the logs | `docker logs -f publisher-card-fixture` |
| Stop it | `docker stop publisher-card-fixture` |
| Start it again | `docker start publisher-card-fixture` |
| Remove it, after stopping | `docker rm publisher-card-fixture` |
| Remove the image | `docker image rm productai-publisher-card:fixture` |

A stopped container keeps its port setting. `docker start` brings it back on the same port with empty in-memory state. To change the port, remove the container and run it again.

The first log line should be `Listening on http://0.0.0.0:43173 (fixture)`. The `0.0.0.0` is inside the container; the `-p 127.0.0.1:...` mapping decides what the host exposes.

### The image and other profiles

The image is built for the fixture preview. `FIXTURE_LISTEN_ALL=1` works in fixture mode only. If you pass `-e DEALS_MODE=live` alone, the server listens on `127.0.0.1` inside the container and the published port reaches nothing. The code would let hosted settings passed with `-e` listen on `0.0.0.0`, but that was not tried, and no secret belongs in an image or a saved run command.

## 4. Hosted behind a TLS proxy

Hosted mode serves the card on a public host name to people who hold an access link. It turns on when both `PUBLIC_HOST` and `ACCESS_TOKEN` are set.

What the server does in hosted mode:

- It listens on `0.0.0.0`, in plain HTTP. There is no setting to bind it to one interface.
- It answers only requests whose `Host` header is exactly `PUBLIC_HOST`, with no port.
- It answers 401 to every page and API route until the browser has a grant. `/health` stays open.
- It accepts API writes only with `Origin: https://<PUBLIC_HOST>`.
- It marks its cookies `Secure` and sends `Strict-Transport-Security: max-age=31536000`.

### What the proxy must do

| The proxy must | Why |
|---|---|
| Terminate TLS | The server speaks plain HTTP only. Its cookies are `Secure`, so a browser sends them back only over HTTPS. |
| Pass the original `Host` header, with no port | The server compares `Host` with `PUBLIC_HOST`. `cards.example.com:443` is refused. The server does not read `X-Forwarded-Host` or any other forwarding header. |
| Keep the application port private | The server listens on all interfaces. Anyone who can reach the port directly can send any `Host` header and skip TLS. Firewall the port, or let only the proxy reach it. |
| Redirect plain HTTP to HTTPS | The server does not redirect. It only tells browsers to use HTTPS on later visits. |
| Not log query strings | The access link carries `ACCESS_TOKEN` in the query. The server never logs it. A proxy's default access log usually records the full request line. |
| Limit requests to `/pilot/access` per source address | Pilot mode only. The server does not limit passphrase attempts. |
| Send all traffic to one instance | See [single instance only](#single-instance-only). |

Do not let the proxy cache responses. Pages and API answers are sent with `Cache-Control: no-store`, and the stylesheet and script sit behind the same access check as the pages.

### NGINX example

This example was written from the requirements above. It was not run against NGINX for this guide. Test it with `nginx -t` on the host before you reload.

```nginx
# In the http block.
limit_req_zone $binary_remote_addr zone=pilot_access:1m rate=30r/m;

# Logs the path without the query string.
log_format no_query '$remote_addr [$time_local] "$request_method $uri" $status $body_bytes_sent';

server {
    listen 80;
    server_name cards.example.com;
    access_log /var/log/nginx/cards.access.log no_query;
    return 301 https://cards.example.com$request_uri;
}

server {
    listen 443 ssl;
    server_name cards.example.com;

    ssl_certificate     /etc/ssl/cards.example.com/fullchain.pem;
    ssl_certificate_key /etc/ssl/cards.example.com/privkey.pem;

    access_log /var/log/nginx/cards.access.log no_query;

    location = /pilot/access {
        limit_req zone=pilot_access burst=10 nodelay;
        limit_req_status 429;
        proxy_set_header Host $host;
        proxy_pass http://127.0.0.1:3000;
    }

    location / {
        proxy_set_header Host $host;
        proxy_pass http://127.0.0.1:3000;
    }
}
```

Notes on the example:

- `$host` is the request's host name in lower case with no port, which is the form the server accepts.
- `proxy_pass` uses `127.0.0.1`, not `localhost`. The server listens on IPv4 only.
- The rate and burst are placeholders. Guests on one venue network usually share one source address, so a limit that is too tight locks the whole room out. Size it for the room.
- NGINX's error log can still record a full request line, query included. Treat it as secret, or keep it away from anyone who should not hold the token.
- Never share the access link as an `http://` address. The first request would carry the token unencrypted.

### Steps

1. Point the host name at the proxy and install a certificate for it. That work is outside this repository.

2. On the application host, install Node 24, check out a pinned commit and install the production dependencies.

   ```sh
   npm ci --omit=dev
   ```

3. Give the process its settings from the host's secret store, or from a `.env` file that only the service account can read. See the [hosted link settings](configuration.md#hosted-link).

4. Start the server.

   ```sh
   npm start
   ```

   It prints:

   ```text
   Listening on http://0.0.0.0:3000 (fixture, hosted as https://cards.example.com)
   ```

   This repository ships no service definition. Run the process under whatever supervisor the host uses, and see [graceful shutdown](#graceful-shutdown) for the signals it expects.

5. Close the application port to everything but the proxy.

6. Configure the proxy as described above and reload it.

7. Check the deployment from outside the host's network.

   ```sh
   curl -s https://cards.example.com/health
   curl -s -o /dev/null -w '%{http_code}\n' https://cards.example.com/
   curl -s -o /dev/null -w '%{http_code}\n' https://cards.example.com/api/metrics
   curl -s -o /dev/null -w '%{http_code}\n' http://cards.example.com/
   curl -s -m 5 -o /dev/null -w '%{http_code}\n' http://<server address>:3000/health
   ```

   Expect `{"status":"ok"}`, then `401`, `401`, the proxy's redirect code, and last a failure to connect (`000`). If the last command prints `403` or `200`, the application port is open to the network. Close it.

8. Open the access link in a browser by pasting it into the address bar.

   ```text
   https://cards.example.com/?access=<ACCESS_TOKEN>
   ```

### How the access link behaves

- A correct link answers 303, sets a cookie and redirects to the same path without the query. The link also works on a card path, such as `/cards/scarlett-2i2?access=<ACCESS_TOKEN>`.
- The cookie is `HttpOnly`, `Secure` and `SameSite=Strict`. It holds a random grant, not the token.
- The grant lasts 12 hours. After that the browser sees **Access required** again. Opening the link again issues a new grant.
- A wrong token looks exactly like no token: the same 401 page.
- The 401 page says "Open the access link you were sent. If you just did, choose Try again." How a particular browser treats the strict cookie when the link is followed from another site was not tested.
- The token is accepted only in the query of a page request. API routes ignore it.
- `GET /api/metrics` needs the same grant as the pages.
- Every grant ends when the server restarts.

### Single instance only

Run exactly one instance behind the proxy. These live in the memory of one process and are not shared:

| State | Effect of a second instance |
|---|---|
| Access grants | A browser admitted by one instance gets 401 from the other. |
| Pilot admission count | Each instance admits up to `PILOT_GRANT_LIMIT` on its own. |
| Pilot request budget | Each instance spends up to `PILOT_REQUEST_LIMIT` on its own. The provider account pays for both. |
| Stored answers | Each instance asks the provider separately. |
| Feedback tokens | A report sent to the other instance answers 404. |
| Metrics | Each instance counts only its own traffic. |
| Provider session | Each instance opens its own, at four setup requests each. |

For the same reason, turn off automatic restarts and automatic scaling for the length of a pilot.

## 5. Pilot run

Pilot mode is hosted mode with three changes: guests enter a passphrase instead of opening an access link, admissions are capped, and only the operator can read the metrics. In live mode it also caps provider requests.

Everything in [section 4](#4-hosted-behind-a-tls-proxy) applies. The proxy must also limit `/pilot/access`.

In pilot mode:

- `ACCESS_TOKEN` is the passphrase. The access link is off: `?access=` is ignored.
- A correct passphrase issues a 12-hour grant cookie, `SameSite=Lax`, and uses one of `PILOT_GRANT_LIMIT` admissions. Entered again in a browser that still holds a valid grant, it keeps that grant and uses no admission. An expired, unknown or malformed grant cookie gets a new grant, which counts.
- Reopening or reloading the entry address `/pilot/access` (a `GET` or `HEAD`) leads back to `/`, which shows the form, or the page itself to an admitted browser.
- Each grant may make 30 API writes a minute. More get 429 with a `Retry-After` header.
- `GET /api/metrics` accepts only `Authorization: Bearer <PILOT_OPERATOR_TOKEN>`. A guest's cookie gets 401.

Keep `PILOT_MODE=1` in the pilot's environment. If that line is missing while `PILOT_REQUEST_LIMIT`, `PILOT_FEEDBACK_LIMIT`, `PILOT_GRANT_LIMIT` or `PILOT_OPERATOR_TOKEN` is still set, the server refuses to start with `<NAME> is set but PILOT_MODE is not. Set PILOT_MODE=1 for a pilot run, or PILOT_MODE=0 to run without it`, so it never starts as a hosted server with no request ceiling and no guest cap. To run the same environment without the pilot profile, set `PILOT_MODE=0`.

### Open a session

1. **Choose the limits.** Work out `PILOT_REQUEST_LIMIT` with [sizing the pilot request limit](configuration.md#sizing-the-pilot-request-limit) and record it in the allowance ledger described in [provider access](provider-access.md).

2. **Rehearse in fixture mode.** Start with the [pilot fixture settings](configuration.md#pilot-fixture-rehearsal). The server prints `Listening on http://0.0.0.0:3000 (fixture, hosted as https://cards.example.com)`.

3. **Check the gate from outside.** Use a browser that has never opened the site, on another network.

   | Check | Expect |
   |---|---|
   | `https://cards.example.com/health` | 200 and `{"status":"ok"}` |
   | The card URL | A page headed **Access required** with a passphrase field |
   | `/api/metrics` with no header | 401 |
   | `/api/metrics` with the operator token | 200 |

4. **Enter the passphrase.** The browser lands on the card it asked for. The card says **Example data**. Choose **Check store savings**.

5. **Stop the rehearsal server.** See [close a session](#close-a-session).

6. **Switch to live.** Add `DEALS_MODE=live`, `AXIOMS_API_KEY`, `PILOT_REQUEST_LIMIT` and, if you want a value other than the default, `PILOT_FEEDBACK_LIMIT`. The fixture rehearsal did not read the two limits, so a mistake in them shows only now, as a startup error.

7. **Start the live server.** It prints `Listening on http://0.0.0.0:3000 (live, hosted as https://cards.example.com)`. No provider request has been made yet.

8. **Take the baseline.** Read the metrics and save the output. `pilotBudget.dispatched` should be `0`. Note the `since` value.

9. **Make one check yourself.** Enter the passphrase in a fresh browser and choose **Check store savings** once. Read the metrics again. Expect `dispatched` to be `5`, four setup requests and one lookup, and the card's `check` count to be `1`. If the card shows an access error, stop and resolve it before you admit anyone. When the key lacks one of the two provider tools, every further click spends five more requests and returns nothing.

10. **Admit guests.** Give them the clean card URL. Give them the passphrase separately.

The operator's own entry in step 9 uses one admission.

### Reading the metrics

Keep the operator token in a shell variable so that it does not appear in the command.

```sh
curl -s -H "Authorization: Bearer $PILOT_OPERATOR_TOKEN" https://cards.example.com/api/metrics
```

The answer in live pilot mode has this shape. The numbers are examples.

```json
{
  "since": "2026-12-06T20:00:00.000Z",
  "cards": { "scarlett-2i2": { "check": 3, "cache_reuse": 1, "retailer_click": 2 } },
  "pilotBudget": { "limit": 21, "dispatched": 7, "remaining": 14, "feedbackLimit": 5, "feedbackDispatched": 1 }
}
```

- `since` is when the process started. It changes on every restart. Never subtract counts across two different `since` values.
- `cards` holds counts per card. The event names are in the [API reference](api.md).
- `pilotBudget` appears in live pilot mode only. In fixture pilot mode the answer has `since` and `cards` alone.
- The metrics do not say how many admissions have been issued.

### What guests see

The wording below is from `src/app.ts` and `src/reader/client.js`. The statuses in the first four rows were also seen in a local fixture run.

| Situation | Status | What the guest sees |
|---|---|---|
| Opens a card with no grant | 401 | **Access required**. "Enter the passphrase the organizer shared with you." A **Passphrase** field and a **Continue** button. |
| Enters a wrong passphrase | 401 | The same form with "That passphrase did not match. Try again." |
| Enters the right passphrase after the admission limit is reached, in a browser without a valid grant | 503 | **Pilot session is full**. "Ask the organizer when you can try again." |
| Enters the right passphrase | 303 | The card they asked for. In fixture mode it says **Example data**. |
| Enters the right passphrase again while still admitted, even after the limit is reached | 303 | The card they asked for. No admission is used and the grant is unchanged. |
| Reopens or reloads the address `/pilot/access` | 303 | The page at `/`: the passphrase form, or the page itself for an admitted browser. |
| The request limit is spent | 429 | "This pilot has used its store checks for now. You can still visit the retailer." |
| Sends feedback after the limits are spent | 429 | "Your report was not sent. This pilot has used its allowance." |
| Makes more than 30 writes in a minute | 429 | "Too many requests from this page. Try again shortly." |
| The provider limits the account | 429 | "SimplyCodes is limiting store checks." Until the provider's delay has passed, or for 30 seconds when it gave none, the server answers further checks that need the provider the same way itself, without a provider request. |
| Chooses **Check store savings** after the grant expired or the server restarted | 401 | "Your access to this page has ended. Reload this page and enter the passphrase again." |

Once a guest is on the card, the retailer link is an ordinary link and works in every state.

### During the session

- Watch `pilotBudget.remaining`. When it reaches zero, checks that need the provider stop. Stored answers keep working until they expire.
- You cannot raise a limit on a running process. A restart applies new limits, but it also ends every guest's grant, resets the admission count and resets the request count to zero. Charge the stopped run's whole allowance to the ledger first.

### Close a session

Do these in order.

1. **Take the final metrics snapshot.** The counts are gone once the process stops.

2. **Stop new traffic at the proxy**, if you can.

3. **Send the process `SIGTERM`**, or press Ctrl+C in its terminal, once. Wait for it to exit. In live mode it ends the provider session with one more request if the budget has one left. That request is not in the snapshot from step 1.

4. **Record the allowance.** Add the run's final `dispatched` count, plus one for the shutdown, to the ledger.

5. **Retire the passphrase.** Every grant ended with the process. To keep earlier guests out of a later run, start that run with a new `ACCESS_TOKEN`.

6. **Remove the secrets from the host** when the event is over, and deal with the proxy's logs, which hold guest addresses.

See the [demo runbook](demo-runbook.md) for the presenter's schedule and script.

## 6. Vercel container fixture preview

**The code refuses live, hosted and pilot modes on Vercel.** With `VERCEL=1`, a server started with `DEALS_MODE=live`, or with `PUBLIC_HOST` and `ACCESS_TOKEN`, stops at startup with:

```text
Use the Vercel deployment for the fixture preview only
```

The comment in `src/server.ts` gives the reason: container instances there have independent in-memory budgets and grants.

### What the code permits

- **Fixture mode only.** The page says **Example data**. No provider is contacted and no key is needed.
- **One host name.** The server answers only requests whose `Host` header equals `VERCEL_URL`. Any other host name gets 403, including on `/health`. API writes need `Origin: https://<VERCEL_URL>`.
- **No metrics.** `GET /api/metrics` answers 404.
- **Secure cookies.** The reader cookie is marked `Secure`.
- **No access gate.** There is no access link and no passphrase. Anyone who can reach the host name can open the card.
- **Privacy depends on Vercel Deployment Protection.** The preview answers only on the deployment's generated host name and has no gate of its own, so it stays private only while the project's Deployment Protection stays on. With protection off, anyone with the address can read the example offers, which breaks the rule that [illustrative examples stay offline](product-rules.md). The server cannot detect that setting: checking it is the operator's job.

### What must be true for it to work

| Condition | Source |
|---|---|
| `VERCEL=1` and `VERCEL_URL=<deployment host name>` are in the container's environment | Expected from the platform. Not verified. |
| `VERCEL_URL` is a bare host name in lower case | The server refuses anything else with `A fixture preview requires an isolated HTTPS fixture host`. |
| `FIXTURE_LISTEN_ALL=1`, so that the server listens on `0.0.0.0` | Set by the `Dockerfile`. Without it the server listens on `127.0.0.1` only. |
| `DEALS_MODE` is `fixture` or unset | Set by the `Dockerfile`. |
| `PUBLIC_HOST`, `ACCESS_TOKEN`, `PILOT_MODE` and the other `PILOT_*` settings are not set | Otherwise the server refuses to start. |
| The platform sends requests to the port in `PORT`, default 3000 | Not verified. |
| The platform passes the original `Host` header to the container | Not verified. |

### Steps

This repository holds no Vercel project configuration. Creating the deployment is done on the platform and is not described or verified here.

1. Deploy the `Dockerfile` as a container on the platform.

2. Do not add any secret or any of the hosted settings to the project's environment.

   Keep Deployment Protection on. Do not attach a production or branch domain, do not create a shareable link or a protection bypass, and do not send the address to guests.

3. Open the deployment-specific URL the platform reports, and check `/health` on the same host.

   ```sh
   curl -s https://<VERCEL_URL>/health
   ```

   It should print `{"status":"ok"}`.

### Limits

- **Only the deployment-specific host answers.** By the host rule, a custom domain or another alias of the same deployment gets 403, unless the platform rewrites `Host` to `VERCEL_URL`. That was not verified.
- **If `VERCEL_URL` is missing, nothing public works.** The server starts without an error and falls back to answering `127.0.0.1` and `localhost` only. If every request gets 403, check this first.
- **Each instance has its own memory.** In fixture mode that affects only stored example answers.
- **It is public if protection is off.** Do not put anything on the preview that is not already public in the repository.

The 403, the 404 on metrics, the refusal of hosted settings and the `VERCEL_URL` error were confirmed locally by starting the server in fixture mode with `VERCEL=1` and a placeholder `VERCEL_URL`. The refusal of `DEALS_MODE=live` is from reading the code; the server was not started in live mode. Nothing was deployed.

## Operations

### Health check

```sh
curl -s http://127.0.0.1:3000/health
```

| | |
|---|---|
| Request | `GET /health` or `HEAD /health` |
| Answer | 200 and `{"status":"ok"}` |
| Access | None needed, in every profile. It takes no access token and sets no cookie. |
| Logged | No. |
| What it proves | The process is up and answering for this host name. It does not contact the provider. |

The host check applies to `/health` too. A health checker must send the host name the profile answers:

| Profile | A request that gets 200 |
|---|---|
| Local, Docker | `http://127.0.0.1:<PORT>/health` |
| Hosted, pilot | `https://<PUBLIC_HOST>/health` through the proxy. Directly on the host: `curl -H 'Host: <PUBLIC_HOST>' http://127.0.0.1:<PORT>/health` |
| Vercel preview | `https://<VERCEL_URL>/health` |

A load balancer that probes by IP address gets 403 in hosted mode. Configure the probe's host header.

### Graceful shutdown

The server handles `SIGINT` and `SIGTERM`. From `shutdown` in `src/server.ts` and `close` in `src/deals/live.ts`:

1. The server stops accepting new connections. Idle keep-alive connections are closed.
2. Requests already in flight run to completion.
3. When the last connection has ended, live mode closes the provider session. It sends one `DELETE` request, with a one-second deadline, then releases the client. The `DELETE` is skipped if no session was opened. In pilot mode it is refused locally if the request budget is spent.
4. The process exits with code 0.

Measured on a local fixture server:

| Case | Result |
|---|---|
| No open requests | Exited with code 0 within 0.1 seconds of `SIGTERM`. |
| An idle keep-alive connection open | The server closed the connection and exited at once. |
| A request held half-sent by the client | The process stayed up for as long as the client held the connection: 24 seconds in the trial, until the client gave up. The application sets no shutdown deadline. |
| A second `SIGTERM` while waiting | The process ended immediately with code 143. |

What follows from that:

- Send the signal once and wait. A second signal, or `SIGKILL`, ends the process before step 3. The provider session is then not ended, and the pilot's shutdown request is never counted.
- A supervisor that kills after a grace period can cut step 3 off when a slow client is connected. Stop traffic at the proxy first, or allow a longer grace period.
- Step 3 was read from the code and is covered by the tests of `close`. It was not run against the real provider for this guide.

### State lost on a restart

Everything below is held in memory. A restart, a crash or a `--watch` reload clears all of it.

| State | Lifetime while running | After a restart |
|---|---|---|
| Access grants | 12 hours each | Every browser sees the access page again. Hosted link: open the link again. Pilot: enter the passphrase again. |
| Pilot admission count | Until the process stops | Starts again at zero. `PILOT_GRANT_LIMIT` applies afresh. |
| Pilot request and feedback counts | Until the process stops | Start again at zero. The provider account has not been reset. |
| Stored store answers | `LOOKUP_CACHE_SECONDS`, or the provider's lifetime if shorter | The next check asks the provider. |
| Feedback tokens | 30 minutes each | Feedback on an offer shown before the restart answers 404. |
| Metrics | Until the process stops | Counts start at zero with a new `since`. |
| Per-grant write counts | 60 seconds | Cleared. |
| Provider session | Until the process stops or the provider drops it | The first check opens a new one, at four setup requests. |

Nothing is written to disk, so there is nothing to back up or migrate.

### Log format

The server writes to stdout. Startup failures go to stderr.

**One line at startup:**

```text
Listening on http://127.0.0.1:3000 (fixture)
Listening on http://0.0.0.0:3000 (live, hosted as https://cards.example.com)
```

It shows the listening address, the port, the mode and, in hosted mode, the public host.

**One JSON line for each API request:**

```json
{"operation":"lookup","durationMs":3,"state":"offers","status":200}
{"operation":"event","durationMs":0,"state":"counted","status":204}
{"operation":"metrics","durationMs":0,"state":"access","status":401}
```

| Field | Meaning |
|---|---|
| `operation` | `lookup` for `/api/offers/check`, `feedback` for `/api/outcomes`, `event` for `/api/events`, `metrics` for `/api/metrics` |
| `durationMs` | Time taken, in whole milliseconds |
| `state` | The result state on success, such as `offers`, `counted`, `ok` or `recorded`. The error code on failure, such as `access`, `invalid_request`, `rate_limited`, `pilot_budget_exhausted` or `unavailable`. |
| `status` | The HTTP status sent |

Not logged: page views, the stylesheet and script, `/health`, and `/pilot/access`. No line holds an address, a user agent, a cookie, a token, a card or a store name. There is no timestamp in the line; rely on the log collector's.

**A startup failure** is a Node stack trace on stderr that ends with the error, for example `Error: DEALS_MODE must be fixture or live`. The exit code is 1. The exact texts are in the [configuration reference](configuration.md).

### Upgrade and rollback

There is no persistent state and no migration. An upgrade is a new copy of the code and a restart. The restart has the effects listed under [state lost on a restart](#state-lost-on-a-restart), so do not upgrade during a pilot.

**Pin a commit.** Deploy a named commit, never a moving branch. Record it before each deployment:

```sh
git rev-parse HEAD
```

**Upgrade a Node deployment:**

1. Check out the new commit.
2. Run `npm ci --omit=dev`. `package-lock.json` fixes the dependency versions.
3. Send the old process `SIGTERM` and wait for it to exit.
4. Start the new one and check `/health`.

**Upgrade the Docker preview:**

1. Check out the new commit.
2. Rebuild the image. Tag it with the commit as well, so the old image stays available.

   ```sh
   docker build -t productai-publisher-card:fixture -t productai-publisher-card:$(git rev-parse --short HEAD) .
   ```

3. Replace the container.

   ```sh
   docker stop publisher-card-fixture
   docker rm publisher-card-fixture
   docker run -d --name publisher-card-fixture -e PORT=43173 -p 127.0.0.1:43173:43173 productai-publisher-card:fixture
   ```

**Roll back:** check out the previous pinned commit and repeat the same steps, or run the earlier commit-tagged image.

The base image tag `node:24-bookworm-slim` is not pinned to a digest. Two builds of the same commit on different days can contain different Node patch releases and system packages. Rebuild and re-test after a base image change, and keep the commit-tagged image you tested.

## What was and was not verified

Checked on 2026-12-06 against the code, with Node v24.23.0.

| Area | Status |
|---|---|
| Startup lines, host check, `/health`, log lines and shutdown behaviour | Run locally in fixture mode on loopback. |
| Hosted and pilot gates: 401 pages, passphrase entry, admission limit, operator metrics | Run locally in fixture mode with a `Host` header set by hand. No proxy and no TLS were involved. |
| Vercel preview rules | Run locally with `VERCEL=1` and a placeholder host. Nothing was deployed. |
| `.env` loading, shell precedence, `NODE_USE_ENV_PROXY` | Run locally against a loopback listener. |
| `npm start` and `npm run dev` | The commands they run were executed with `node` directly. `npm ci` was not run: it needs the network. |
| All Docker commands | **Not run.** Docker was not available. Image contents are from reading `Dockerfile` and `.dockerignore`. |
| The NGINX example | **Not run.** |
| Live mode, including provider request counts and the shutdown `DELETE` | **Not run.** From the code, the test suite and a local run against a stub in place of the provider. |
| How Vercel sets `VERCEL` and `VERCEL_URL`, routes ports and passes `Host` | **Not verified.** |
| How Docker and a process supervisor deliver signals and how long they wait | **Not verified.** |
| Guest-facing wording in a real browser | **Not verified.** Read from the source. |

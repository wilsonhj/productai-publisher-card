import { createApp, type Hosted } from './app.ts';
import { cachedDeals } from './deals/cache.ts';
import { fixtureDeals } from './deals/fixture.ts';
import { createLiveDeals } from './deals/live.ts';
import { pilotSettings } from './pilot.ts';
import { Metrics } from './metrics.ts';
import { comparisonSettings } from './comparison-settings.ts';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new RangeError('PORT must be an integer from 1 to 65535');
}
const mode = process.env.DEALS_MODE ?? 'fixture';
if (mode !== 'fixture' && mode !== 'live') throw new Error('DEALS_MODE must be fixture or live');

// The local cap on reuse. 0 turns reuse off. An empty value counts as unset.
const cacheSetting = process.env.LOOKUP_CACHE_SECONDS || '900';
const cacheSeconds = Number(cacheSetting);
if (!/^\d+$/.test(cacheSetting) || !Number.isSafeInteger(cacheSeconds)) {
  throw new RangeError('LOOKUP_CACHE_SECONDS must be a whole number of seconds, 0 or more');
}

// Hosted mode needs both settings. An empty value counts as unset. createApp checks their shape.
const publicHost = process.env.PUBLIC_HOST || undefined;
const accessToken = process.env.ACCESS_TOKEN || undefined;
if ((publicHost === undefined) !== (accessToken === undefined)) {
  throw new Error('PUBLIC_HOST and ACCESS_TOKEN must be set together, or both left unset');
}
const hosted: Hosted | undefined = publicHost && accessToken ? { host: publicHost, token: accessToken } : undefined;

const metrics = new Metrics();
const { pilot, budget } = pilotSettings(process.env, mode, hosted);
const adapter = mode === 'fixture' ? fixtureDeals : createLiveDeals(process.env.AXIOMS_API_KEY, { budget });
const deals = cachedDeals(adapter, { seconds: cacheSeconds, onReuse: cardId => metrics.count(cardId, 'cache_reuse') });
// Vercel container instances have independent in-memory budgets and grants.
if (process.env.VERCEL === '1' && (mode !== 'fixture' || hosted)) {
  throw new Error('Use the Vercel deployment for the fixture preview only');
}
const fixturePreviewHost = process.env.VERCEL === '1' ? process.env.VERCEL_URL : undefined;
// A container preview publishes its port on the host's loopback interface.
const containerFixture = mode === 'fixture' && process.env.FIXTURE_LISTEN_ALL === '1';
const comparison = comparisonSettings(process.env, mode, !hosted && !containerFixture && process.env.VERCEL !== '1');
const server = createApp({ mode, deals, metrics, hosted, pilot, fixturePreviewHost, comparison });
const address = hosted || containerFixture ? '0.0.0.0' : '127.0.0.1';
server.listen(port, address, () => {
  console.log(`Listening on http://${address}:${port} (${mode}${hosted ? `, hosted as https://${hosted.host}` : ''})`);
});
function shutdown() {
  server.close(async () => { await deals.close?.(); });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

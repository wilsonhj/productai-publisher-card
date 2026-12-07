import type { Deals } from '../contract.ts';
import { projectCheckout, type MerchantDeals, type MerchantLookup } from './result.ts';

type Stamped = MerchantLookup & { checkedAt: string };
type Entry = { answer: Stamped; expiresAt: number };

// Keeps each merchant's last answer for up to `seconds`, within any measured provider TTL.
// Errors are never kept, and nothing here retries. `seconds <= 0` turns the cache off.
export function cachedDeals(
  deals: Deals & Partial<MerchantDeals>,
  options: { seconds: number; now?: () => number; onReuse?: (cardId: string) => void },
): Deals {
  const now = options.now ?? Date.now;
  const lifetimeMs = options.seconds * 1000;
  const enabled = lifetimeMs > 0;
  const stored = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<Stamped>>();

  const expired = (entry: Entry, at: number) => at >= entry.expiresAt;

  // One provider call. The copy keeps the answer ours even if the adapter holds on to its own object.
  async function fetchAnswer(card: Parameters<Deals['lookup']>[0]): Promise<{ answer: Stamped; at: number }> {
    const result = deals.lookupMerchant ? await deals.lookupMerchant(card.merchant) : await deals.lookup(card);
    const at = now();
    const answer = structuredClone({ ...result, checkedAt: result.checkedAt ?? new Date(at).toISOString() });
    return { answer, at };
  }

  const wrapped: Deals = {
    async lookup(card) {
      if (!enabled) return projectCheckout(card, (await fetchAnswer(card)).answer);

      const merchant = card.merchant.toLowerCase();
      // A card-aware adapter may already have filtered links to this retailer host.
      const key = deals.lookupMerchant ? merchant : JSON.stringify([merchant, new URL(card.retailerUrl).hostname]);
      const entry = stored.get(key);
      if (entry) {
        if (!expired(entry, now())) {
          options.onReuse?.(card.id);
          return projectCheckout(card, structuredClone({ ...entry.answer, reused: true }));
        }
        stored.delete(key);
      }

      let call = inFlight.get(key);
      const joined = call !== undefined;
      if (!call) {
        call = fetchAnswer(card).then(({ answer, at }) => {
          // Sweep on every store, so answers for stores nobody asks about again do not pile up.
          for (const [other, old] of stored) if (expired(old, at)) stored.delete(other);
          const entry = { answer, expiresAt: Math.min(at + lifetimeMs, answer.providerExpiry ?? Infinity) };
          if (!expired(entry, at)) stored.set(key, entry);
          return answer;
        }).finally(() => {
          inFlight.delete(key);
        });
        inFlight.set(key, call);
      }
      const answer = await call;
      // An answer from a call another lookup started spent no provider call, so the reuse metric
      // counts it. The answer itself was fetched while this caller waited, so it is not marked reused.
      if (joined) options.onReuse?.(card.id);
      // Every caller, the first included, gets its own copy of the shared answer.
      return projectCheckout(card, structuredClone(answer));
    },
    report: (merchant, codeRef, outcome) => deals.report(merchant, codeRef, outcome),
  };
  if (deals.close) wrapped.close = () => deals.close!();
  return wrapped;
}

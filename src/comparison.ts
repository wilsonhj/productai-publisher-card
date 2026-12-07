import { createHash } from 'node:crypto';
import type { Card } from './contract.ts';

export type ComparisonRequest = { prompt: string; zip?: string };
export type ComparisonOption = {
  id: string; title: string; merchant: string; priceCents: number; currency: 'USD'; url: string;
  relation: 'matching_title' | 'alternative';
  condition: 'new' | 'open_box' | 'used' | 'refurbished' | 'unspecified';
  observedAt: string;
};
export type ComparisonEvidence = {
  merchant: string;
  field: 'online_availability' | 'pickup' | 'delivery' | 'tax' | 'condition' | 'returns' | 'warranty' | 'deals';
  status: 'published' | 'needs_confirmation';
  text: string; url: string | null;
};
export type ComparisonResult = {
  mode: 'fixture' | 'live'; options: ComparisonOption[]; evidence: ComparisonEvidence[]; notice: string;
};
export type ComparisonAdapter = (card: Card, input: ComparisonRequest) => Promise<ComparisonResult>;

const SHOPPING = 'https://google.serper.dev/shopping';
const SEARCH = 'https://google.serper.dev/search';
const RESPONSE_LIMIT = 512 * 1024;
const TIMEOUT_MS = 6500;
const SHOPPING_TIME_MS = 4000;
const retailerDomains = new Map([
  ['apple', 'apple.com'], ['apple store', 'apple.com'], ['b h photo video audio', 'bhphotovideo.com'],
  ['b h photo video', 'bhphotovideo.com'], ['b h photo', 'bhphotovideo.com'], ['best buy', 'bestbuy.com'],
  ['costco', 'costco.com'], ['crutchfield', 'crutchfield.com'], ['focusrite', 'focusrite.com'],
  ['guitar center', 'guitarcenter.com'], ['micro center', 'microcenter.com'],
  ['musician s friend', 'musiciansfriend.com'], ['adorama', 'adorama.com'],
  ['rei', 'rei.com'], ['reverb', 'reverb.com'], ['sweetwater', 'sweetwater.com'],
  ['target', 'target.com'], ['the home depot', 'homedepot.com'], ['walmart', 'walmart.com'],
]);
const unknowns: Record<ComparisonEvidence['field'], string> = {
  online_availability: 'Confirm that this exact item is available to order.',
  pickup: 'Confirm pickup and stock with the selected store.',
  delivery: 'Confirm shipping cost and arrival date for the item and destination.',
  tax: 'Use a retailer checkout quote for destination-specific tax.',
  condition: 'Confirm condition, included accessories, and any open-box terms.',
  returns: 'Check the return window, fees, and exceptions for this item.',
  warranty: 'Check warranty eligibility, term, and coverage with the seller.',
  deals: 'Check eligibility and final discounts in the retailer cart.',
};

function text(value: unknown, limit: number): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ' ')
      .replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, limit)
    : '';
}

function normalized(value: string): string {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[\p{L}\d]+/gu)?.join(' ') ?? '';
}

function titleKey(value: string): string {
  return normalized(value)
    .replace(/\b(\d)(?:st|nd|rd|th) gen(?:eration)?\b/g, 'gen $1')
    .replace(/\bgeneration (\d)\b/g, 'gen $1')
    .replace(/\b(?:usb (?:c )?)?audio interface\b/g, ' ').replace(/\s+/g, ' ').trim();
}

function publicLink(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 1800 || !/^https:\/\//i.test(value)
    || /[\s\\\u0000-\u001f\u007f]/u.test(value) || value.slice(8).split(/[/?#]/, 1)[0]?.includes('@')) return null;
  const url = URL.parse(value);
  if (!url || url.port || !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,63}$/i.test(url.hostname)
    || /(?:^|\.)(?:local|internal|localhost|invalid)$/i.test(url.hostname)) return null;
  return url;
}

function officialHost(url: URL, domain: string): boolean {
  return url.hostname === domain || url.hostname.endsWith(`.${domain}`);
}

function shoppingLink(value: unknown, seller: string, anchorMerchant: string, retailers: ReadonlyMap<string, string>): string | null {
  const url = publicLink(value);
  if (!url || typeof value !== 'string') return null;
  if (url.hostname === 'www.google.com' || url.hostname === 'google.com') {
    const shoppingSearch = url.pathname === '/search'
      && (url.searchParams.has('prds') || url.searchParams.get('udm') === '28' || url.searchParams.get('tbm') === 'shop');
    return shoppingSearch || /^\/shopping\/product\/\d+\/?$/.test(url.pathname) ? value : null;
  }
  const domain = retailers.get(normalized(seller));
  return url.pathname !== '/' && ((domain && officialHost(url, domain))
    || (seller.toLowerCase() === anchorMerchant && officialHost(url, anchorMerchant)))
    ? value : null;
}

function dollars(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^\s*(?:US\s*)?\$\s*(\d{1,7}|\d{1,3}(?:,\d{3}){1,2})(?:\.(\d{1,2}))?(?:\s*USD)?\s*$/i.exec(value);
  if (!match) return null;
  const amount = Number(match[1].replaceAll(',', '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return amount > 0 && amount <= 100_000_000 ? amount : null;
}

type KnownCondition = Exclude<ComparisonOption['condition'], 'unspecified'>;
const conditionTerms = /\b(?:(open[- ]box)|(refurbished|renewed|reconditioned)|(used|pre[- ]?owned|second[- ]?hand|like[- ]new)|(brand[- ]new|new in box|new condition|new))\b/gi;

function conditionKind(match: RegExpMatchArray): KnownCondition {
  if (match[1]) return 'open_box';
  if (match[2]) return 'refurbished';
  if (match[3]) return 'used';
  return 'new';
}

function productCondition(value: string): ComparisonOption['condition'] {
  const kinds = new Set<KnownCondition>();
  for (const match of value.matchAll(conditionTerms)) {
    const before = value.slice(0, match.index);
    const after = value.slice(match.index + match[0].length);
    if (/^used$/i.test(match[0]) && (/\b(?:be|is|are|was|were|when|never)\s+$/i.test(before)
      || /^\s+(?:to|for|by|as|with)\b/i.test(after) && before.trim())) continue;
    // A bare "new" in a model name or feature description is not a condition label.
    if (/^new$/i.test(match[0]) && !(/^(?:\s*\(new\)|\s*new\s*[-–—|:])|(?:[-–—|:]\s*new|\(new\))\s*$/i.test(value))) continue;
    kinds.add(conditionKind(match));
  }
  return (['open_box', 'refurbished', 'used', 'new'] as const).find(kind => kinds.has(kind)) ?? 'unspecified';
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function category(productName: string): string {
  if (/\b(?:scarlett|audio interface)\b/i.test(productName)) return 'USB audio interface';
  return normalized(productName).split(' ').slice(0, 5).join(' ');
}

function related(title: string, productName: string): boolean {
  const words = normalized(title);
  if (/\b(?:adapter|bag|bracket|case|cover|mount|replacement|repair|skin|stand|sticker)\b/.test(words)) return false;
  const product = normalized(title.split(/\b(?:with|includes?|including|plus)\b|[+&]/i, 1)[0]!);
  if (/\b(?:manuals?|pdf|user guides?)\b/.test(product)) return false;
  if (/audio interface/i.test(category(productName))) {
    const mainItem = product.split(/\bfor\b/, 1)[0]!;
    return !/\bcables?\b/.test(mainItem)
      && /\baudio interface\b|\bscarlett (?:solo|2i2|4i4|8i6|16i16|18i20)\b/.test(mainItem);
  }
  const anchor = new Set(titleKey(productName).split(' ').filter(word => word.length > 2));
  const overlap = new Set(words.split(' ').filter(word => anchor.has(word)));
  return overlap.size >= 2 && overlap.size * 2 >= anchor.size;
}

const leadBudget = /\b(?:under|below|up to|no more than|max(?:imum)?(?: of)?|budget(?: is| of)?:?)\s*(\$\s*)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(?![\p{L}\d%]|[.,]\d)/giu;
const trailingBudget = /(\$)\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*(?:max(?:imum)?|or less)\b/giu;
const measure = /^\s*(?:lbs?|pounds?|oz|kg|g|in|inch(?:es)?|ft|feet|mm|cm|m|gb|tb|mb|ch|channels?|inputs?|outputs?|hz|khz|w|watts?|v|volts?|db|ms|years?|months?)\b/i;

// A number without a dollar sign is read as money only when nothing after it names a unit,
// and only up to four digits so that a ZIP code is not taken for a budget.
function budget(prompt: string): number | null {
  const found = [...prompt.matchAll(leadBudget), ...prompt.matchAll(trailingBudget)]
    .filter(match => match[1] || (!/^\d{5,}$/.test(match[2]) && !measure.test(prompt.slice(match.index + match[0].length))))
    .sort((a, b) => a.index - b.index)[0];
  return found ? dollars(`$${found[2]}${found[3] ?? ''}`) : null;
}

function preferences(input: ComparisonRequest) {
  const prompt = text(input.prompt, 600);
  const budgetCents = budget(prompt);
  const excluded = new Set<ComparisonOption['condition']>();
  const required = new Set<KnownCondition>();
  const matches = [...prompt.matchAll(conditionTerms)];
  // "Only used or refurbished" and "used or refurbished only" constrain the entire list.
  const listJoin = /^\s*(?:,\s*)?(?:or|and)\s+$/i;
  for (let first = 0; first < matches.length; first++) {
    let last = first;
    while (last + 1 < matches.length && listJoin.test(prompt.slice(matches[last].index + matches[last][0].length, matches[last + 1].index))) last++;
    const before = prompt.slice(0, matches[first].index);
    const after = prompt.slice(matches[last].index + matches[last][0].length);
    if (/(?<!\bnot\s)\bonly\s+$/i.test(before) || /^\s+(?:(?:units?|items?|listings?|options?|models?)\s+)?only\b/i.test(after)) {
      for (const match of matches.slice(first, last + 1)) required.add(conditionKind(match));
    }
    first = last;
  }
  let condition = '';
  let excludedEnd = -1;
  for (const match of matches) {
    const kind = conditionKind(match);
    const before = prompt.slice(0, match.index).split(/[.;!?,]|\bbut\b/i).at(-1)!;
    const end = match.index + match[0].length;
    const separator = prompt.slice(excludedEnd, match.index).trim();
    const listContinues = excludedEnd >= 0 && /^(?:,|,?\s*(?:or|and))$/i.test(separator);
    // An affirmative predicate starts a separate request: "no used, refurbished or open-box units are fine".
    const predicate = prompt.slice(end).split(/[.;!?,]|\bbut\b/i, 1)[0]!.replace(conditionTerms, '').trim();
    const accepted = required.has(kind) || /^(?:(?:or|and)\s+)*(?:(?:units?|items?|listings?|options?)\s+)?(?:(?:is|are|would be)\s+)?(?:fine|ok(?:ay)?|acceptable|preferred|works?)\b/i.test(predicate);
    if (/\b(?:no(?! more than)|not|without|avoid|don[’']?t want|do not want|nothing|never)\b(?:\s+\S+){0,3}\s*$/i.test(before)
      || (listContinues && !accepted)) {
      excluded.add(kind);
      excludedEnd = end;
    } else if (!condition || kind === 'open_box') {
      condition = kind === 'open_box' ? 'open box' : match[0];
    }
  }
  function accepts(priceCents: number, kind: ComparisonOption['condition']): boolean {
    return (budgetCents === null || priceCents <= budgetCents)
      && (!required.size || kind !== 'unspecified' && required.has(kind)) && !excluded.has(kind);
  }
  const policy = /\b(?:warranty|protection)\b/i.test(prompt) ? 'warranty returns shipping policy'
    : /\b(?:sale|deals?|discount)\b/i.test(prompt) ? 'deals discounts shipping policy' : 'shipping returns warranty policy';
  if (required.size) condition = [...required].filter(kind => !excluded.has(kind)).map(kind => kind.replace('_', ' ')).join(' OR ');
  return { budgetCents, condition, accepts, policy, zip: /^\d{5}$/.test(input.zip ?? '') ? input.zip : undefined };
}

function optionsFrom(rows: unknown[], card: Card, observedAt: string, accepts: ReturnType<typeof preferences>['accepts'],
  retailers: ReadonlyMap<string, string>): ComparisonOption[] {
  const offers = new Map<string, ComparisonOption>();
  const anchor = titleKey(card.productName);
  for (const row of rows) {
    if (!object(row)) continue;
    const title = text(row.title, 180);
    const merchant = text(row.source, 85);
    const priceCents = dollars(row.price);
    const url = shoppingLink(row.link, merchant, card.merchant, retailers);
    const condition = productCondition(title);
    if (!title || !merchant || !priceCents || !url || !accepts(priceCents, condition)) continue;
    const name = titleKey(title);
    const relation = name === anchor && name ? 'matching_title' : 'alternative';
    if (relation === 'alternative' && !related(title, card.productName)) continue;
    const fingerprint = JSON.stringify([name, normalized(merchant), priceCents]);
    const existing = offers.get(fingerprint);
    if (existing && (!existing.url.includes('google.com/') || url.includes('google.com/'))) continue;
    offers.set(fingerprint, {
      id: createHash('sha256').update(fingerprint).digest('hex').slice(0, 20),
      title, merchant, priceCents, currency: 'USD', url, relation, condition, observedAt,
    });
  }
  const items = [...offers.values()];
  const result: ComparisonOption[] = [];
  for (const relation of ['matching_title', 'alternative'] as const) {
    const merchants = new Map<string, number>();
    let count = 0;
    for (const item of items) {
      if (item.relation !== relation) continue;
      const key = normalized(item.merchant);
      const used = merchants.get(key) ?? 0;
      if (used >= 2) continue;
      merchants.set(key, used + 1);
      result.push(item);
      if (++count === 4) break;
    }
  }
  return result;
}

type MerchantScope = { domain: string; products: { title: string; url: string }[] };

function merchantScopes(card: Card, options: ComparisonOption[], retailers: ReadonlyMap<string, string>): MerchantScope[] {
  const scopes = new Map<string, MerchantScope>();
  const primary = publicLink(card.retailerUrl);
  if (primary && officialHost(primary, card.merchant)) {
    scopes.set(card.merchant, { domain: card.merchant, products: [{ title: card.productName, url: card.retailerUrl }] });
  }
  const limit = scopes.size + 2;
  for (const option of options) {
    const domain = retailers.get(normalized(option.merchant));
    if (!domain || publicLink(`https://${domain}/`)?.hostname !== domain || (!scopes.has(domain) && scopes.size >= limit)) continue;
    const scope = scopes.get(domain) ?? { domain, products: [] };
    scope.products.push({ title: option.title, url: option.url });
    scopes.set(domain, scope);
  }
  return [...scopes.values()];
}

function evidenceFor(scope: MerchantScope, rows: unknown[]): ComparisonEvidence[] {
  const policy = new Map<ComparisonEvidence['field'], ComparisonEvidence>();
  for (const row of rows) {
    if (!object(row)) continue;
    const url = publicLink(row.link);
    const title = text(row.title, 200);
    const excerpt = text(row.snippet, 500);
    if (!url || !officialHost(url, scope.domain) || !excerpt || !title) continue;
    const surface = normalized(`${url.pathname} ${title}`);
    if (/\b(?:privacy|cookies?)\b/.test(surface) || excerpt.split('·').length > 3) continue;
    const terms = normalized(excerpt);
    const withoutCondition = (value: string) => titleKey(value)
      .replace(/^(?:open box|used|refurbished|brand new) /, '')
      .replace(/ (?:open box|used|refurbished|brand new)$/, '');
    const condition = productCondition(title);
    const isItem = scope.products.some(product => {
      const listedCondition = productCondition(product.title);
      if (row.link === product.url && listedCondition === 'unspecified') return true;
      return condition === listedCondition && (row.link === product.url || withoutCondition(title) === withoutCondition(product.title));
    });
    const isPolicy = /\b(?:policy|returns?|refunds?|shipping|delivery|pickup|warranty|help|faq|support|terms|tax)\b/.test(surface);
    const isPromotion = /\b(?:deals?|promotions?|coupons?|discounts?|clearance|special offers?)\b/.test(surface);
    if (!isItem && !isPolicy && !isPromotion) continue;
    const returnWords = /\b(?:return|refund|exchange)(?:s|ed)?\b/;
    const returnsContext = returnWords.test(surface);
    function add(field: ComparisonEvidence['field'], available: boolean, copy: string): void {
      if (available && !policy.has(field)) {
        policy.set(field, { merchant: scope.domain, field, status: 'published', text: copy, url: url!.href });
      }
    }
    add('returns', returnsContext && returnWords.test(terms),
      'The retailer publishes return terms. Check the item-specific window, fees, and exceptions.');
    add('warranty', /\bwarranty\b/.test(surface) && /\b(?:warranty|coverage|guarantee)\b/.test(terms),
      'The retailer publishes warranty information. Confirm product and seller eligibility.');
    add('tax', /\b(?:sales tax|taxes? at checkout|applicable taxes)\b/.test(terms) && !/\b(?:import|customs|canada)\b/.test(terms),
      'The retailer discusses sales tax. Obtain a destination-specific checkout quote.');
    const mentionsOffer = excerpt.split(/[.!?;]/).some(sentence => {
      const words = normalized(sentence);
      if (returnWords.test(words) || /\b(?:no|not|never|cannot|can t|doesn t|don t|unavailable|ineligible|exclu(?:des?|ded|sions?)|expired)\b/.test(words)) return false;
      const offer = /\b(?:coupons?|promo codes?|discounts?|clearance|special offers?)\b/.exec(words);
      if (!offer) return false;
      const before = words.slice(0, offer.index).trimEnd();
      const after = words.slice(offer.index + offer[0].length).trimStart();
      return /\b(?:use|apply|redeem|claim|get|receive|enjoy|take)(?: \w+){0,3}$/.test(before)
        || /^(?:(?:is|are|now) )*(?:available|offered|active|valid)\b/.test(after)
        || /\b\d+(?:\.\d+)?\s*%\s*(?:off|discount)\b/i.test(sentence);
    });
    add('deals', !returnsContext && (isPromotion || isItem) && mentionsOffer,
      'The retailer advertises offer terms. Verify eligibility and the final price in the cart.');
    add('online_availability', isItem && /\b(?:in stock|out of stock|available to order|sold out)\b/.test(terms),
      'An indexed item page mentions availability. Confirm current online stock on that page.');
    add('condition', isItem && condition !== 'unspecified',
      'The retailer item title specifies a condition. Confirm the variant and included items on the product page.');
    add('pickup', !returnsContext && /\b(?:store pickup|curbside pickup|pick up at)\b/.test(terms)
      && /\b(?:available|eligible|pick up at|ready|select|offered)\b/.test(terms),
    'The retailer describes pickup. Store-specific inventory and timing need confirmation.');
    add('delivery', !returnsContext && /\b(?:domestic shipping|free shipping|shipping rates?|delivery options?|ships? within)\b/.test(terms)
      && !/\b(?:return shipping|shipping on (?:your |a )?return|ship it back)\b/.test(terms),
    'The retailer describes shipping terms. Confirm the cost and arrival date for the destination.');
  }
  return (Object.keys(unknowns) as ComparisonEvidence['field'][]).map(field => policy.get(field)
    ?? { merchant: scope.domain, field, status: 'needs_confirmation', text: unknowns[field], url: null });
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Comparison provider unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const blocks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > RESPONSE_LIMIT) throw new Error('Comparison response too large');
      blocks.push(decoder.decode(value, { stream: true }));
    }
    blocks.push(decoder.decode());
    return JSON.parse(blocks.join('')) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export const fixtureComparison: ComparisonAdapter = async (card, input) => {
  const observedAt = '2026-01-01T00:00:00.000Z';
  const options: ComparisonOption[] = [
    { id: 'example-matching', title: card.productName, merchant: 'example.com', priceCents: 14900, currency: 'USD',
      url: 'https://example.com/sample-listing', relation: 'matching_title', condition: 'unspecified', observedAt },
    { id: 'example-alternative', title: `Example alternative: ${category(card.productName)}`, merchant: 'example.org',
      priceCents: 9900, currency: 'USD', url: 'https://example.org/sample-alternative', relation: 'alternative',
      condition: 'open_box', observedAt },
  ];
  const { accepts } = preferences(input);
  const examples = {
    delivery: 'Example data. A sample shipping policy describes delivery options. Confirm a real price and date at checkout.',
    returns: 'Example data. A sample return policy shows where conditions and fees would appear.',
  };
  const evidence: ComparisonEvidence[] = (Object.keys(unknowns) as ComparisonEvidence['field'][]).map(field =>
    field === 'delivery' || field === 'returns'
      ? { merchant: 'example.com', field, status: 'published', text: examples[field], url: `https://example.com/sample-${field}` }
      : { merchant: 'example.com', field, status: 'needs_confirmation', text: unknowns[field], url: null });
  return {
    mode: 'fixture', options: options.filter(option => accepts(option.priceCents, option.condition)), evidence,
    notice: 'Example data. These sample listing prices illustrate comparison. Verify real checkout totals with the retailer.',
  };
};

export function createLiveComparison(
  key: string, {
    fetch: fetchProvider = globalThis.fetch, now = Date.now, retailers = retailerDomains,
  }: { fetch?: typeof fetch; now?: () => number; retailers?: ReadonlyMap<string, string> } = {},
): ComparisonAdapter {
  const credential = key.trim();
  return async (card, input) => {
    if (!credential) {
      const evidence = merchantScopes(card, [], retailers).flatMap(scope => evidenceFor(scope, []));
      return { mode: 'live', options: [], evidence, notice: 'Live comparison is unavailable.' };
    }
    const intent = preferences(input);
    const product = text(card.productName, 120).replace(/[^\p{L}\d\s-]/gu, ' ');
    const price = intent.budgetCents === null ? '' : ` under $${(intent.budgetCents / 100).toFixed(2)}`;
    const exact = [product, intent.condition].filter(Boolean).join(' ');
    const alternatives = `${category(card.productName)} ${intent.condition}${price}`.trim();
    const policy = intent.zip ? `${intent.policy} store pickup ${intent.zip}` : intent.policy;
    const signal = AbortSignal.timeout(TIMEOUT_MS);

    async function query(endpoint: string, q: string, field: 'shopping' | 'organic', deadline: AbortSignal): Promise<unknown[]> {
      const response = await fetchProvider(endpoint, {
        method: 'POST', redirect: 'error', signal: deadline,
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': credential },
        body: JSON.stringify({ q, gl: 'us', hl: 'en', num: 12 }),
      });
      const data = await boundedJson(response);
      if (!object(data) || data.error != null || !Array.isArray(data[field])) throw new Error('Invalid comparison response');
      return data[field].slice(0, 24);
    }

    const shoppingSignal = AbortSignal.any([signal, AbortSignal.timeout(SHOPPING_TIME_MS)]);
    const searches = [...new Set([exact, alternatives])].filter(Boolean)
      .map(q => query(SHOPPING, q, 'shopping', shoppingSignal));
    const shopping = await Promise.allSettled(searches);
    const found = shopping.flatMap(result => result.status === 'fulfilled' ? result.value : []);
    const options = optionsFrom(found, card, new Date(now()).toISOString(), intent.accepts, retailers);
    const scopes = merchantScopes(card, options, retailers);
    const sites = scopes.map(scope => `site:${scope.domain}`);
    const scopeQuery = sites.length === 1 ? sites[0] : `(${sites.join(' OR ')})`;
    const [research] = scopes.length
      ? await Promise.allSettled([query(SEARCH, `${scopeQuery} ${policy}`, 'organic', signal)]) : [];
    if (shopping.every(result => result.status === 'rejected') && research?.status !== 'fulfilled') {
      throw new Error('Comparison provider unavailable');
    }
    const evidence = scopes.flatMap(scope => evidenceFor(scope, research?.status === 'fulfilled' ? research.value : []));
    let notice = 'Google Shopping listing prices can change. Confirm exact configuration, inventory, shipping, tax, and final checkout total with the retailer.';
    if (!options.length) notice = `No usable live listings were found. ${notice}`;
    if (shopping.some(result => result.status === 'rejected') || research?.status === 'rejected') {
      notice = `Some live sources were unavailable. ${notice}`;
    }
    return { mode: 'live', options, evidence, notice };
  };
}

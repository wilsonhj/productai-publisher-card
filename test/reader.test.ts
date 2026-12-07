import assert from 'node:assert/strict';
import test from 'node:test';
import type { Card, Deal, Lookup } from '../src/contract.ts';
import { bindFeedback, bindReturnPrompt, renderLookup, renderLookupError, renderPlaceholders, sendClick } from '../src/reader/client.js';
import { researchForm } from './fixtures/research-form.ts';
import { renderIndex, renderReader } from '../src/reader/page.ts';
import { exampleLookup, revealUrl } from './fixtures/checkout.ts';

const card: Card = {
  id: 'recording-card',
  productName: 'Recording <Interface>',
  claim: 'Two inputs for a singer & guitarist.',
  sourceUrl: 'https://example.com/specifications',
  retailerUrl: 'https://example.com/product?ref=x%2Fy&partner=guide',
  merchant: 'example.com',
};

// The rendered rows of the tested offer list, in document order.
const listRows = (html: string, start: string, end: string, row: string) => {
  const from = html.indexOf(start);
  return from < 0 ? [] : html.slice(from, html.indexOf(end, from)).split(row).slice(1);
};
const offerRows = (html: string) => listRows(html, '<ol class="offer-list">', '</ol>', '<li class="offer');
const dealRows = (html: string) => listRows(html, '<ul class="deal-list">', '</section>', '<li class="deal');
// The provenance section, from its opening tag to its end.
const about = (html: string) => html.slice(html.indexOf('<details class="about'), html.indexOf('</details>', html.indexOf('<details class="about')));
const storeScope = /Savings checks cover the store\. Confirm whether this product qualifies at checkout\./;
const providerLabels = { live: 'Savings provider: SimplyCodes', fixture: 'SimplyCodes demonstration with example data' } as const;
// The scope note the reader shows above the results, outside "About this check": the provider
// label, then the store-scope sentence. The "Source" entry in the provenance section does not count.
function assertScopeNote(html: string, mode: keyof typeof providerLabels, message?: string) {
  const provenance = html.indexOf('<details class="about');
  const shown = provenance < 0 ? html : html.slice(0, provenance);
  const note = shown.match(/<p class="scope"><strong>([^<]*)<\/strong><br>([^<]*)<\/p>/);
  assert(note, `scope note above the results${message ? `: ${message}` : ''}`);
  assert.equal(note[1], providerLabels[mode], message);
  assert.match(note[2], storeScope, message);
}

test('the initial recommendation and original links are available without JavaScript', () => {
  const page = renderReader(card, 'fixture');

  assert.match(page, /<h1[^>]*>Recording &lt;Interface&gt;<\/h1>/);
  assert.match(page, /Two inputs for a singer &amp; guitarist\./);
  assert.match(page, /href="https:\/\/example.com\/specifications"/);
  assert.match(page, /href="https:\/\/example.com\/product\?ref=x%2Fy&amp;partner=guide"[^>]*>Visit retailer/);
  assert.match(page, /Check store savings/);
  assert.match(page, /role="status"/);
  assert.match(page, /Example data/);
  assert.doesNotMatch(renderReader(card, 'live'), /Example data/);
});

test('offer results preserve provider order, exact decoded URLs and separate evidence dates', () => {
  const { html } = renderLookup({ ...exampleLookup, freshness: 'stale' });
  const [first, second] = offerRows(html);

  assert.match(html, /SimplyCodes/);
  assert.match(html, /example\.com/);
  assert.match(html, /Confirm whether this product qualifies at checkout/);
  assert.match(html, /<time datetime="2026-11-30T18:00:00Z">[^<]+<\/time>[^<]*\s*<[^>]+>May be out of date/);
  assert.match(first, /Example offer A/);
  assert.match(second, /Example offer B/);
  assert(html.indexOf('Example offer A') < html.indexOf('Example offer B'));
  assert.match(first, /datetime="2026-11-29T12:00:00Z"/);
  assert.match(first, /Last test worked/);
  assert.match(second, /Test date unavailable/);
  assert.match(second, /Mixed or uncertain test results/);

  const hrefs = Array.from(html.matchAll(/href="([^"]+)"/g), (match) => match[1].replaceAll('&amp;', '&'));
  assert.deepEqual(hrefs, [revealUrl, 'https://example.com/store']);
});

test('a successful check names its provider above the results: SimplyCodes when live, example data in a fixture', () => {
  const fixture = renderLookup(exampleLookup).html;
  assertScopeNote(fixture, 'fixture');
  assert.doesNotMatch(fixture.slice(0, fixture.indexOf('<details class="about')), /Savings provider: SimplyCodes/);

  const live = renderLookup({ ...exampleLookup, mode: 'live' }).html;
  assertScopeNote(live, 'live');
  assert.doesNotMatch(live, /SimplyCodes demonstration with example data|example data/);
});

test('non-offer results explain their own scope and omit handoff actions', () => {
  const expectations = {
    empty: 'No offers returned',
    scoped_negative: 'No offers found in checked channels',
    untested: 'Store offers are untested',
    withheld: 'Offer details withheld',
    unresolved: 'Store could not be matched',
  } as const;

  for (const [state, message] of Object.entries(expectations)) {
    const lookup: Lookup = {
      ...exampleLookup, state: state as Lookup['state'], offers: [], evidenceAt: null,
      freshness: 'unmeasured', channels: state === 'scoped_negative' ? ['public store promotions'] : [],
    };
    const result = renderLookup(lookup);

    assert.equal(result.status, message, state);
    assert.match(result.html, /SimplyCodes/, state);
    assert.match(result.html, storeScope, state);
    assert.doesNotMatch(result.html, /<a\b|Send feedback/, state);
    assert.match(result.html, /Evidence date unavailable/, state);
    if (state === 'scoped_negative') assert.match(result.html, /Public store promotions/);
    assertScopeNote(result.html, 'fixture', state);
    assertScopeNote(renderLookup({ ...lookup, mode: 'live' }).html, 'live', `live ${state}`);
  }
});

test('check failures retain scope and distinguish the pilot allowance, local throttling and provider errors', () => {
  const cases = [
    ['pilot_budget_exhausted', 'This pilot has used its store checks for now. You can still visit the retailer.', 0],
    ['rate_limited', 'SimplyCodes is limiting store checks. Try again in 3 seconds.', 3],
    ['too_many_requests', 'Too many requests from this page. Try again shortly.', 3],
    ['unavailable', 'The store check is unavailable. You can still visit the retailer.', 0],
    ['access', 'Store checks require SimplyCodes access.', 0],
    ['invalid_request', 'This savings check could not start. Reload the page to try again.', 0],
    ['grant', 'Your access to this page has ended. Reload this page and enter the passphrase again.', 0],
  ] as const;

  for (const [code, status, delay] of cases) {
    const error = renderLookupError('live', code, { pilot: true, retryAfterSeconds: 3 });
    assert.equal(error.status, status, code);
    assert.equal(error.delay, delay, code);
    assert.match(error.html, /SimplyCodes/, code);
    assert.match(error.html, storeScope, code);
    assert.doesNotMatch(error.html, /<time|Last verified|<form/);
    assertScopeNote(error.html, 'live', code);
    assertScopeNote(renderLookupError('fixture', code, { pilot: true, retryAfterSeconds: 3 }).html, 'fixture', `fixture ${code}`);
  }

  // Without a usable delay the throttling messages carry no countdown, and the scope note stays.
  for (const retryAfterSeconds of [undefined, 0, -1, 1.5]) {
    const limited = renderLookupError('live', 'rate_limited', { retryAfterSeconds });
    assert.equal(limited.status, 'SimplyCodes is limiting store checks.', String(retryAfterSeconds));
    assert.equal(limited.delay, 0, String(retryAfterSeconds));
    assertScopeNote(limited.html, 'live', `rate_limited ${retryAfterSeconds}`);
    const local = renderLookupError('live', 'too_many_requests', { retryAfterSeconds });
    assert.equal(local.delay, 0, String(retryAfterSeconds));
    assertScopeNote(local.html, 'live', `too_many_requests ${retryAfterSeconds}`);
  }
  // An unknown code reads as unavailable and keeps the scope note.
  const unknown = renderLookupError('live', 'made_up');
  assert.equal(unknown.status, 'The store check is unavailable. You can still visit the retailer.');
  assertScopeNote(unknown.html, 'live', 'unknown code');

  const hosted = renderLookupError('fixture', 'grant');
  assert.match(hosted.status, /Open your access link again/);
  assert.match(hosted.html, /SimplyCodes demonstration with example data/);
  assert.match(hosted.html, storeScope);
  assertScopeNote(hosted.html, 'fixture', 'hosted grant');
});

test('a reused result identifies reuse and preserves its original check time', () => {
  const reused = renderLookup({ ...exampleLookup, reused: true });

  assert.match(reused.status, /Previous answer reused/);
  assert.match(reused.html, /SimplyCodes/);
  assert.match(reused.html, storeScope);
  assert.match(reused.html, /Checked <time datetime="2026-12-02T18:00:00\.000Z">/);
  assert.doesNotMatch(renderLookup(exampleLookup).status, /reused/i);

  // The status line opens with the reuse, then the answer itself.
  assert.equal(reused.status, 'Previous answer reused. 2 store offers found');
  assertScopeNote(reused.html, 'fixture', 'reused');
  // The original check time is shown beside the scope note, ahead of the offers,
  // not only inside "About this check".
  const provenance = reused.html.indexOf('<details class="about');
  const shown = reused.html.slice(0, provenance);
  assert.match(shown, /<\/p>\s*<p class="checked-at">Checked <time datetime="2026-12-02T18:00:00\.000Z">[^<]+<\/time><\/p>\s*<p class="summary">/);
  assert.doesNotMatch(about(reused.html), /Checked </);
  const live = renderLookup({ ...exampleLookup, mode: 'live', reused: true });
  assert.match(live.status, /^Previous answer reused\. /);
  assertScopeNote(live.html, 'live', 'live reused');
  assert.match(live.html.slice(0, live.html.indexOf('<details class="about')), /<p class="checked-at">Checked <time datetime="2026-12-02T18:00:00\.000Z">/);

  // A fresh answer keeps its check time in the provenance section only.
  const fresh = renderLookup(exampleLookup).html;
  assert.doesNotMatch(fresh.slice(0, fresh.indexOf('<details class="about')), /Checked </);
  assert.match(about(fresh), /<p class="checked-at">Checked <time datetime="2026-12-02T18:00:00\.000Z">/);
});

test('date-only evidence keeps its original precision', () => {
  const { html } = renderLookup({ ...exampleLookup, evidenceAt: '2026-11-30' });

  assert.match(html, /<time datetime="2026-11-30">Nov 30, 2026<\/time>/);
});

test('provider text stays inert and an offer without a destination stays visible', () => {
  const { html } = renderLookup({
    ...exampleLookup,
    capsule: '<img onerror="alert(1)">',
    caveats: ['<script>ignored</script>'],
    checkoutLink: null,
    offers: [{ ...exampleLookup.offers[0], title: '<strong>Still present</strong>', destination: null }],
  });

  assert.doesNotMatch(html, /<script|<img|<strong>Still present|<a\b/);
  assert.match(html, /&lt;strong&gt;Still present&lt;\/strong&gt;/);
  assert.match(html, /Offer link unavailable/);
});

test('only eligible live offers render an explicit unselected feedback form', () => {
  const eligibleOffer = { ...exampleLookup.offers[0], feedbackToken: 'opaque-token' };
  const lookup = { ...exampleLookup, offers: [eligibleOffer, exampleLookup.offers[1]] };

  assert.doesNotMatch(renderLookup(lookup).html, /Send feedback/);

  const html = renderLookup({ ...lookup, mode: 'live' }).html;
  assert.equal([...html.matchAll(/Send feedback/g)].length, 1);
  assert.match(html, /<legend>What happened at checkout\?<\/legend>/);
  assert.match(html, /type="radio" name="outcome" value="not_applicable" required>\s*Not tried/);
  assert.match(html, /aria-describedby="feedback-confirmation-0">Send feedback/);
  assert.doesNotMatch(html, /\bchecked\s*=/);
  assert.match(html, /SimplyCodes may earn a commission/);
  assert.doesNotMatch(html, /opaque-token/);
});

test('the pilot feedback form can recover from grant expiry and the page limit, then disappears on a not-sent receipt', async (t) => {
  const responses = [
    Response.json({ mode: 'live', error: 'access' }, { status: 401 }),
    Response.json({ mode: 'live', error: 'too_many_requests', retryAfterSeconds: 1 }, { status: 429 }),
    Response.json({ status: 'not_sent' }, { status: 429 }),
  ];
  const posts: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/outcomes');
    posts.push(JSON.parse(String(init.body)));
    return responses.shift();
  });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });

  const choices = Object.assign(new EventTarget(), { disabled: false, querySelector: () => ({ value: 'worked' }) });
  const confirmation = { textContent: '' };
  const attributes = new Set<string>();
  const button = {
    setAttribute: (name: string) => attributes.add(name),
    hasAttribute: (name: string) => attributes.has(name),
    removeAttribute: (name: string) => attributes.delete(name),
  };
  const status = { textContent: '', focused: false, focus() { this.focused = true; } };
  const details = {
    isConnected: true,
    contains: (node: unknown) => node === button,
    nextElementSibling: status,
    remove() { this.isConnected = false; },
  };
  const elements = { fieldset: choices, '.feedback-confirmation': confirmation, button };
  const form = Object.assign(new EventTarget(), {
    parentElement: details,
    querySelector: (selector: keyof typeof elements) => elements[selector],
    ownerDocument: { activeElement: button },
  });

  let finished: () => void;
  bindFeedback(form, { ...exampleLookup.offers[0], feedbackToken: 'issued-offer-token' }, (change) => {
    if (change === -1) finished();
  }, true);
  const submit = () => new Promise<void>((resolve) => {
    finished = resolve;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
  });

  await submit();
  assert.match(status.textContent, /enter the passphrase again/);
  assert.doesNotMatch(status.textContent, /original access link/);
  assert.equal(choices.disabled, false);

  await submit();
  assert.equal(status.textContent, 'Too many requests from this page. Try again shortly.');
  assert.equal(choices.disabled, true);
  t.mock.timers.tick(1000);
  assert.equal(choices.disabled, false);

  await submit();
  assert.equal(status.textContent, 'Your report was not sent. This pilot has used its allowance.');
  assert.equal(details.isConnected, false);
  assert.equal(status.focused, true);
  assert.equal(choices.disabled, true);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.deepEqual(posts, Array.from({ length: 3 }, () => ({ feedbackToken: 'issued-offer-token', outcome: 'worked' })));
});

const deal: Deal = {
  title: 'Example sale page', percentOff: null, amountOffCents: null,
  minimumSpendCents: null, startsOn: null, endsOn: null, destination: 'https://example.com/sale?ref=a%2Fb&x=1',
};

test('an offer shows its minimum order and end date only when the provider gives them', () => {
  const [first, second] = exampleLookup.offers;
  const { html } = renderLookup({
    ...exampleLookup,
    offers: [{ ...first, minimumSpendCents: 19900, endsOn: '2026-12-31' }, second],
  }, Date.parse('2026-12-05T12:00:00Z'));
  const split = html.indexOf('Example offer B');

  assert.match(html.slice(0, split), /Minimum order \$199\.00/);
  assert.match(html.slice(0, split), /Ends <time datetime="2026-12-31">Dec 31, 2026<\/time>/);
  assert.doesNotMatch(html.slice(split), /Minimum order|Ends |% off/);
  assert.doesNotMatch(renderLookup(exampleLookup).html, /Minimum order|Ends |% off|offer-terms/);
});

test('an end date that has passed reads as ended, and a midnight timestamp is shown as a date', () => {
  const [first] = exampleLookup.offers;
  const at = (endsOn: string, now: string) =>
    renderLookup({ ...exampleLookup, offers: [{ ...first, endsOn }] }, Date.parse(now), 'UTC').html;

  // Shape seen live on December 5: a midnight timestamp three days in the past.
  assert.match(at('2026-12-02T00:00:00Z', '2026-12-05T12:00:00Z'),
    /Ended <time datetime="2026-12-02T00:00:00Z">Dec 2, 2026<\/time>/);
  assert.match(at('2026-12-02', '2026-12-05T12:00:00Z'), /Ended <time datetime="2026-12-02">Dec 2, 2026<\/time>/);
  // An end date covers its whole day.
  assert.match(at('2026-12-05', '2026-12-05T23:59:00Z'), /Ends <time datetime="2026-12-05">Dec 5, 2026<\/time>/);
  assert.match(at('2026-12-05T00:00:00Z', '2026-12-05T23:59:00Z'), /Ends <time[^>]*>Dec 5, 2026<\/time>/);
  assert.match(at('2026-12-05', '2026-12-06T00:00:00Z'), /Ended <time/);
  // A timestamp with a time of day ends at that instant and keeps its time.
  assert.match(at('2026-12-05T15:30:00Z', '2026-12-05T12:00:00Z'), /Ends <time[^>]*>Dec 5, 2026, 3:30 PM UTC<\/time>/);
  assert.match(at('2026-12-05T15:30:00Z', '2026-12-05T16:00:00Z'), /Ended <time[^>]*>Dec 5, 2026, 3:30 PM UTC<\/time>/);
});

test('a code-free store offer that has not started yet says when it starts', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const render = (startsOn: string | null) => renderLookup({
    ...exampleLookup, deals: [{ ...deal, startsOn, endsOn: '2027-01-31' }],
  }, now).html;

  assert.match(render('2027-01-01'), /Starts <time datetime="2027-01-01">Jan 1, 2027<\/time>/);
  assert.match(render('2027-01-01'), /Ends <time datetime="2027-01-31">Jan 31, 2027<\/time>/);
  assert.doesNotMatch(render('2026-12-01'), /Starts /);
  assert.doesNotMatch(render('2026-12-05'), /Starts /);
  assert.doesNotMatch(render(null), /Starts /);
});

test('minimum orders are formatted from cents without floating-point artifacts', () => {
  const amounts: [number, string | null][] = [
    [19900, '$199.00'], [500, '$5.00'], [5, '$0.05'], [1999, '$19.99'], [129900, '$1,299.00'],
    [-500, null], [19.5, null], [Number.NaN, null],
  ];

  for (const [cents, text] of amounts) {
    const { html } = renderLookup({
      ...exampleLookup, offers: [{ ...exampleLookup.offers[0], minimumSpendCents: cents }],
    });
    if (text) assert(html.includes(`Minimum order ${text}<`), String(cents));
    else assert.doesNotMatch(html, /Minimum order/, String(cents));
  }
});

test('a stated percentage is shown once, and never as a price or savings amount', () => {
  const offer = exampleLookup.offers[0];
  const stated = renderLookup({ ...exampleLookup, offers: [{ ...offer, percentOff: 15 }] }).html;
  const repeated = renderLookup({
    ...exampleLookup, offers: [{ ...offer, title: 'Take 15% off amplifiers', percentOff: 15 }],
  }).html;
  const different = renderLookup({
    ...exampleLookup, offers: [{ ...offer, title: 'Take 115% effort', percentOff: 15 }],
  }).html;
  const withDeal = renderLookup({
    ...exampleLookup,
    offers: [{ ...offer, percentOff: 15, minimumSpendCents: 5000 }],
    deals: [{ ...deal, amountOffCents: 2500, percentOff: 10 }],
  }).html;

  assert.equal([...stated.matchAll(/15% off/g)].length, 1);
  assert.equal([...repeated.matchAll(/15% off/g)].length, 2, 'title and its accessible link label only');
  assert.doesNotMatch(repeated, /offer-terms/);
  assert.match(different, /<li>15% off<\/li>/);
  assert.match(withDeal, /<li>10% off<\/li>/);
  assert.deepEqual([...withDeal.matchAll(/\$[\d,.]+/g)].map((match) => match[0]), ['$50.00']);
  assert.doesNotMatch(withDeal, /\$25|sav(e|ing) \$|total/i);
});

test('code-free store offers get their own untested list, links and terms, and no feedback', () => {
  const lookup: Lookup = {
    ...exampleLookup, mode: 'live',
    offers: [{ ...exampleLookup.offers[0], feedbackToken: 'opaque-token' }],
    deals: [
      { ...deal, minimumSpendCents: 500, endsOn: '2026-12-24', percentOff: 20 },
      { ...deal, title: 'Second sale', destination: null },
    ],
  };
  const { html, status } = renderLookup(lookup);
  const start = html.indexOf('Other store offers');
  const deals = html.slice(start);

  assert(start > html.indexOf('class="offer-list"'), 'deals follow the offers');
  assert.equal(status, '1 code offer and 2 code-free store offers found');
  assert.match(deals, /listed by SimplyCodes and have not been tested at checkout/);
  assert.match(deals, /Example sale page/);
  assert.match(deals, /Minimum order \$5\.00/);
  assert.match(deals, /Ends <time datetime="2026-12-24">Dec 24, 2026<\/time>/);
  assert.match(deals, /20% off/);
  assert.match(deals, /<a [^>]*href="https:\/\/example\.com\/sale\?ref=a%2Fb&amp;x=1"[^>]*>View offer<\/a>/);
  assert.match(deals, /<a [^>]*target="_blank" rel="noopener"/);
  assert.equal([...deals.matchAll(/<a\b/g)].length, 1);
  assert.match(deals.slice(deals.indexOf('Second sale')), /Offer link unavailable/);
  assert.doesNotMatch(deals, /<form|Send feedback|Share checkout outcome|Last test|Tested /);
  assert.equal([...html.matchAll(/Send feedback/g)].length, 1, 'feedback stays on the tested offer');
  assert.doesNotMatch(renderLookup(exampleLookup).html, /Other store offers/);
});

test('code-free store offers appear with an empty answer and stay hidden in other states', () => {
  const base: Lookup = { ...exampleLookup, offers: [], checkoutLink: null, deals: [deal] };
  const empty = renderLookup({ ...base, state: 'empty' });

  assert.equal(empty.status, '1 code-free store offer found');
  assert.match(empty.html, /Code-free store offers/);
  assert.match(empty.html, /id="offer-link-note"/);
  assert.match(empty.html, /aria-describedby="offer-link-note"[^>]*>View offer/);
  assert.match(empty.html, /Confirm whether this product qualifies at checkout/);
  assert.match(empty.html, /SimplyCodes demonstration with example data/);
  assert.doesNotMatch(empty.html, /offers are listed by SimplyCodes/);
  assert.doesNotMatch(empty.html, /class="offer-list"|Other store offers/);

  const plural = renderLookup({ ...base, state: 'empty', deals: [deal, { ...deal, destination: null }] });
  assert.equal(plural.status, '2 code-free store offers found');

  // A store whose codes are untested can still list code-free offers, which were never tested anyway.
  const untested = renderLookup({ ...base, state: 'untested' });
  assert.equal(untested.status, 'Store codes are untested; 1 code-free store offer found');
  assert.match(untested.html, /Code-free store offers/);
  assert.match(untested.html, /Example sale page/);
  assert.match(untested.html, /have not been tested at checkout/);
  assert.match(untested.html, /Confirm whether this product qualifies at checkout/);
  assert.doesNotMatch(untested.html, /class="offer-list"|class="summary"|Other store offers|<form/);
  assert.match(untested.html, /<details class="about" open>/);
  assert.equal(renderLookup({ ...base, state: 'untested', deals: [] }).status, 'Store offers are untested');

  assertScopeNote(empty.html, 'fixture', 'empty with deals');
  assertScopeNote(untested.html, 'fixture', 'untested with deals');
  assertScopeNote(renderLookup({ ...base, state: 'empty', mode: 'live' }).html, 'live', 'live empty with deals');

  for (const state of ['scoped_negative', 'withheld', 'unresolved'] as const) {
    const { html } = renderLookup({ ...base, state });
    assert.match(html, storeScope, state);
    assertScopeNote(html, 'fixture', state);
    assert.doesNotMatch(html, /Other store offers|Code-free store offers|Example sale page|<a\b/, state);
  }
});

test('text and links from a code-free store offer stay inert', () => {
  const { html } = renderLookup({
    ...exampleLookup,
    deals: [{
      ...deal, title: '<img src=x onerror="alert(1)">', endsOn: '"><script>x</script>',
      destination: 'https://example.com/"onmouseover="alert(1)',
    }],
  });

  assert.doesNotMatch(html, /<img|<script|"onmouseover=/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /href="https:\/\/example\.com\/&quot;onmouseover=&quot;alert\(1\)"/);
  assert.doesNotMatch(html, /Ends /);
});

test('the fetch time is shown apart from the unchanged evidence dates', () => {
  const { html } = renderLookup(exampleLookup, Date.parse('2026-12-20T12:00:00Z'), 'UTC');

  assert.match(html, /Checked <time datetime="2026-12-02T18:00:00\.000Z">Dec 2, 2026, 6:00\sPM UTC<\/time>/);
  assert.match(html, /<dt>Last verified<\/dt><dd><time datetime="2026-11-30T18:00:00Z">Nov 30, 2026, 6:00\sPM UTC<\/time>/);
  assert.match(html, /Tested <time datetime="2026-11-29T12:00:00Z">Nov 29, 2026, 12:00\sPM UTC<\/time>/);
  assert.equal([...html.matchAll(/datetime="2026-12-02T18:00:00\.000Z"/g)].length, 1);

  const unresolved = renderLookup({ ...exampleLookup, state: 'unresolved', offers: [], evidenceAt: null }).html;
  assert.match(unresolved, /Evidence date unavailable/);
  assert.match(unresolved, /Checked <time datetime="2026-12-02T18:00:00\.000Z">/);

  const { checkedAt: _, ...older } = exampleLookup;
  assert.doesNotMatch(renderLookup(older as Lookup).html, /Checked </);
  assert.doesNotMatch(renderLookup({ ...exampleLookup, checkedAt: '<b>soon</b>' }).html, /Checked <|<b>/);
});

test('outbound links name the click they count', () => {
  const page = renderReader(card, 'live');
  const { html } = renderLookup({
    ...exampleLookup, checkoutLink: 'https://example.com/checkout', deals: [deal],
    offers: [{ ...exampleLookup.offers[0], destination: 'https://simplycodes.com/reveal?offer=a', linkKind: 'reveal_code' }, exampleLookup.offers[1]],
  });
  const events = Array.from(html.matchAll(/<a [^>]*data-event="([a-z_]+)"[^>]*>([^<]+)</g), (match) => [match[1], match[2]]);

  assert.match(page, /<a [^>]*href="https:\/\/example.com\/product\?ref=x%2Fy&amp;partner=guide"[^>]*data-event="retailer_click"[^>]*>Visit retailer/);
  assert.equal([...page.matchAll(/data-event=/g)].length, 1);
  assert.deepEqual(events, [
    ['checkout_click', 'View store offers'],
    ['offer_click', 'Get code at SimplyCodes'],
    // An offer whose link is the store's own page does not promise a SimplyCodes page.
    ['offer_click', 'View offer'],
    ['deal_click', 'View offer'],
  ]);
  assert.equal([...html.matchAll(/<a\b/g)].length, events.length);
});

test('a counted click sends only the card and event name and never throws', async () => {
  const sent: [string, Blob][] = [];
  const agent = { sendBeacon: (url: string, body: Blob) => { sent.push([url, body]); return true; } };

  sendClick('recording-card', 'deal_click', agent);
  sendClick('recording-card', 'made_up', agent);
  sendClick('', 'offer_click', agent);

  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], '/api/events');
  assert.equal(sent[0][1].type, 'application/json');
  assert.deepEqual(JSON.parse(await sent[0][1].text()), { cardId: 'recording-card', event: 'deal_click' });

  assert.doesNotThrow(() => sendClick('recording-card', 'offer_click', {}));
  assert.doesNotThrow(() => sendClick('recording-card', 'offer_click', undefined));
  assert.doesNotThrow(() => sendClick('recording-card', 'offer_click', {
    sendBeacon() { throw new Error('blocked'); },
  }));
});

test('the card index links each recommendation with its claim and escapes card text', () => {
  const cards: Card[] = [
    card,
    { ...card, id: 'amp/2 <b>', productName: 'Practice "Amp"', claim: '<script>alert(1)</script> Quiet at night.' },
  ];
  const page = renderIndex(cards, 'fixture');

  assert.match(page, /<h1[^>]*>Recommendations<\/h1>/);
  assert.match(page, /<a href="\/cards\/recording-card">Recording &lt;Interface&gt;<\/a>/);
  assert.match(page, /Two inputs for a singer &amp; guitarist\./);
  assert.match(page, /<a href="\/cards\/amp%2F2%20%3Cb%3E">Practice &quot;Amp&quot;<\/a>/);
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt; Quiet at night\./);
  assert.doesNotMatch(page, /<script>alert|<b>/);
  assert.equal([...page.matchAll(/<li\b/g)].length, 2);
  assert.match(page, /Example data/);
  assert.doesNotMatch(renderIndex(cards, 'live'), /Example data/);
});

test('a card links back to the index only when there are several cards', () => {
  assert.doesNotMatch(renderReader(card, 'fixture'), /All recommendations/);
  assert.doesNotMatch(renderReader(card, 'fixture', {}), /All recommendations/);
  assert.doesNotMatch(renderReader(card, 'fixture', { index: false }), /All recommendations/);
  assert.match(renderReader(card, 'fixture', { index: true }), /<a [^>]*href="\/"[^>]*>All recommendations<\/a>/);
});

test('only a pilot card tells the script to use passphrase instructions', () => {
  assert.match(renderReader(card, 'fixture', { pilot: true }), /\bdata-pilot="true"/);
  assert.doesNotMatch(renderReader(card, 'fixture'), /\bdata-pilot=/);
});

test('the offers come first and the provenance of the check follows in a closed section', () => {
  const { html } = renderLookup({
    ...exampleLookup, checkoutLink: 'https://example.com/checkout', deals: [deal],
    channels: ['web'], caveats: ['unverified_codes'], freshness: 'stale',
  });
  const order = [
    'SimplyCodes demonstration with example data',
    'Savings checks cover the store. Confirm whether this product qualifies at checkout.',
    '<p class="stale-warning">Offer evidence may be out of date.</p>',
    'id="offer-link-note"', 'View store offers', 'class="offer-list"', 'Other store offers', 'About this check',
  ].map((marker) => html.indexOf(marker));

  assert(order.every((at) => at >= 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(html, /<details class="about">\s*<summary>About this check<\/summary>/);

  const section = about(html);
  for (const text of [
    'example.com', 'SimplyCodes', 'Last verified', 'datetime="2026-11-30T18:00:00Z"', 'May be out of date',
    'Checked <time', 'Illustrative store-level evidence.', 'Checked through', 'Web', 'These codes have not been verified.',
  ]) assert(section.includes(text), text);
  assert.doesNotMatch(html.slice(0, html.indexOf('<details class="about')), /Last verified|Illustrative store-level/);
});

test('a result without offers shows the provenance of the check open', () => {
  for (const state of ['empty', 'scoped_negative', 'untested', 'withheld', 'unresolved'] as const) {
    const { html } = renderLookup({ ...exampleLookup, state, offers: [], channels: ['shopper_extension'] });
    assert.match(html, /<details class="about" open>\s*<summary>About this check<\/summary>/, state);
    assert.match(about(html), /SimplyCodes/, state);
    assert.match(about(html), /Illustrative store-level evidence\./, state);
    assert.match(html, storeScope, state);
  }
});

test('each offer row leads with its test result and date, then its title and a named code link', () => {
  const [a, b] = exampleLookup.offers;
  const { html } = renderLookup({
    ...exampleLookup, offers: [{ ...a, destination: 'https://simplycodes.com/reveal?offer=a', linkKind: 'reveal_code' }, b],
  }, Date.parse('2026-12-20T12:00:00Z'), 'UTC');
  const [first, second] = offerRows(html);

  assert(first.indexOf('Last test worked') < first.indexOf('Tested <time'));
  assert(first.indexOf('Tested <time') < first.indexOf('<h3>Example offer A</h3>'));
  assert(second.indexOf('Test date unavailable') < second.indexOf('<h3>Example offer B</h3>'));
  assert.match(first, /<a [^>]*target="_blank" rel="noopener" data-event="offer_click" aria-label="Get code at SimplyCodes: Example offer A" aria-describedby="offer-link-note">Get code at SimplyCodes<\/a>/);
  // The second offer links to the store itself, so its link is named for the offer, not for SimplyCodes.
  assert.match(second, /aria-label="View offer: Example offer B"[^>]*>View offer<\/a>/);
  assert.doesNotMatch(second, /SimplyCodes/);
});

test('only a confirmed code reveal on SimplyCodes promises a code', () => {
  const offer = exampleLookup.offers[0];
  const cases = [
    { destination: 'https://www.simplycodes.com/example?a=%2F&b=1', linkKind: 'reveal_code', label: 'Get code at SimplyCodes' },
    { destination: 'https://simplycodes.com/store/example', linkKind: 'store_page', label: 'View store offers at SimplyCodes' },
    { destination: 'https://example.com/store', linkKind: 'store_page', label: 'View store offers' },
    { destination: 'https://simplycodes.com/reveal-looking-path', label: 'View offer at SimplyCodes' },
    { destination: 'https://simplycodes.com.example.com/reveal', linkKind: 'reveal_code', label: 'View offer' },
    { destination: 'https://example.com/reveal', linkKind: 'reveal_code', label: 'View offer' },
  ] as const;

  for (const { label, ...link } of cases) {
    const row = offerRows(renderLookup({ ...exampleLookup, offers: [{ ...offer, ...link }] }).html)[0];
    assert.match(row, new RegExp(`>${label}</a>`), link.destination);
    assert.equal(row.match(/href="([^"]+)"/)?.[1].replaceAll('&amp;', '&'), link.destination);
  }
});

test('a code-free offer names SimplyCodes only when its link goes there, and each row says it is not tested', () => {
  const links = [
    ['https://simplycodes.com/store/example?x=1', 'View at SimplyCodes'],
    ['https://www.simplycodes.com/deal', 'View at SimplyCodes'],
    ['https://example.com/sale', 'View offer'],
    ['https://simplycodes.com.example.com/sale', 'View offer'],
    ['not a url', 'View offer'],
  ];
  const { html } = renderLookup({
    ...exampleLookup, deals: links.map(([destination], index) => ({ ...deal, title: `Deal ${index}`, destination })),
  });
  const rows = dealRows(html);

  assert.equal(rows.length, links.length);
  rows.forEach((row, index) => {
    const [, text] = links[index];
    assert.match(row, new RegExp(`aria-label="${text}: Deal ${index}"[^>]*>${text}</a>`), String(index));
    assert.match(row, /<span class="test-status untested">Not tested<\/span>/, String(index));
    assert(row.indexOf('Not tested') < row.indexOf(`Deal ${index}<`), String(index));
  });
});

test('an offer or deal that has ended is marked ended and keeps its link', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const [first, second] = exampleLookup.offers;
  const { html } = renderLookup({
    ...exampleLookup,
    offers: [{ ...first, endsOn: '2026-12-02' }, { ...second, endsOn: '2026-12-31' }],
    deals: [{ ...deal, endsOn: '2026-12-04T00:00:00Z' }, { ...deal, title: 'Current sale', endsOn: null }],
  }, now, 'UTC');
  const [ended, current] = offerRows(html);
  const [endedDeal, currentDeal] = dealRows(html);

  assert.match(ended, /^ offer-ended"/);
  assert.match(ended, /Last test worked<\/span>\s*<span class="ended-label">Ended<\/span>/);
  assert.match(ended, /data-event="offer_click"/);
  assert.match(current, /^">/);
  assert.doesNotMatch(current, /offer-ended|ended-label/);
  assert.match(endedDeal, /^ offer-ended"/);
  assert.match(endedDeal, /Not tested<\/span>\s*<span class="ended-label">Ended<\/span>/);
  assert.match(endedDeal, /data-event="deal_click"/);
  assert.doesNotMatch(currentDeal, /offer-ended|ended-label/);
});

test('a minimum order already stated in the title is not repeated', () => {
  const offer = exampleLookup.offers[0];
  const render = (title: string, minimumSpendCents: number) => renderLookup({
    ...exampleLookup, offers: [{ ...offer, title, minimumSpendCents }],
  }).html;

  assert.doesNotMatch(render('Example 15% off orders over $199', 19900), /Minimum order/);
  assert.doesNotMatch(render('Save on orders of $199.00 or more', 19900), /Minimum order/);
  assert.doesNotMatch(render('Orders over $1,299 ship free', 129900), /Minimum order/);
  assert.doesNotMatch(render('Orders over $19.99', 1999), /Minimum order/);
  assert.doesNotMatch(render('Get $199 off on orders over $199', 19900), /Minimum order/);
  assert.match(render('Get $199 off', 19900), /Minimum order \$199\.00/);
  assert.match(render('Get $199 off on orders over $250', 19900), /Minimum order \$199\.00/);
  assert.match(render('Orders over $1990', 19900), /Minimum order \$199\.00/);
  assert.match(render('Orders over $199.50', 19900), /Minimum order \$199\.00/);
  assert.match(render('Orders over $19', 1999), /Minimum order \$19\.99/);
  assert.match(render('Spend 199 dollars', 19900), /Minimum order \$199\.00/);
});

test('stale evidence stays visible by the action for a deals-only result', () => {
  const result: Lookup = { ...exampleLookup, state: 'empty', offers: [], deals: [deal], freshness: 'stale' };
  const { html } = renderLookup(result);
  const warning = html.indexOf('<p class="stale-warning">');
  assert(warning >= 0 && warning < html.indexOf('data-event="deal_click"'));
  assert.doesNotMatch(renderLookup({ ...result, freshness: 'unmeasured' }).html, /class="stale-warning"/);
  assert.doesNotMatch(renderLookup({ ...result, freshness: 'measured' }).html, /class="stale-warning"/);
});

test('provider wording is replaced with plain labels', () => {
  const render = (lookup: Partial<Lookup>) => renderLookup({ ...exampleLookup, ...lookup }).html;

  assert.match(render({ freshness: 'unmeasured' }), /Freshness not reported/);
  assert.match(render({ freshness: 'stale' }), /May be out of date/);
  assert.doesNotMatch(render({ freshness: 'measured' }), /Freshness not reported|May be out of date/);
  const channels = render({ channels: ['shopper_extension', 'expert_verification', 'public_store_<b>promos'] });
  assert.match(channels, /<strong>Checked through<\/strong> Browser extension, Expert review, Public store &lt;b&gt;promos/);
  assert.doesNotMatch(channels, /shopper_extension|Store evidence|Checked channels|Unmeasured|Stale evidence|<b>/);
  const caveats = render({ caveats: ['unverified_codes', 'private_caveat', '<b>another caveat</b>'] });
  assert.match(caveats, /These codes have not been verified\./);
  assert.match(caveats, /Additional evidence details are unavailable\./);
  assert.doesNotMatch(caveats, /unverified_codes|private_caveat|another caveat/);
});

test('times show in the shopper time zone, while whole days and the machine value stay exact', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const { html } = renderLookup({
    ...exampleLookup, checkedAt: '2026-12-04T14:10:00.000Z', evidenceAt: '2026-11-30T03:00:00Z',
    offers: [{ ...exampleLookup.offers[0], endsOn: '2026-12-25T00:00:00Z' }, { ...exampleLookup.offers[1], endsOn: '2026-12-26T15:30:00Z' }],
  }, now, 'America/New_York');

  assert.match(html, /Checked <time datetime="2026-12-04T14:10:00\.000Z">Dec 4, 2026, 9:10\sAM EST<\/time>/);
  assert.match(html, /<time datetime="2026-11-30T03:00:00Z">Nov 29, 2026, 10:00\sPM EST<\/time>/);
  assert.match(html, /Tested <time datetime="2026-11-29T12:00:00Z">Nov 29, 2026, 7:00\sAM EST<\/time>/);
  assert.match(html, /Ends <time datetime="2026-12-25T00:00:00Z">Dec 25, 2026<\/time>/);
  assert.match(html, /Ends <time datetime="2026-12-26T15:30:00Z">Dec 26, 2026, 10:30\sAM EST<\/time>/);
  assert.match(renderLookup({ ...exampleLookup, evidenceAt: '2026-11-30' }, now, 'America/New_York').html,
    /<time datetime="2026-11-30">Nov 30, 2026<\/time>/);
});

test('a recent test date reads as a relative day in the shopper time zone, with the exact time on hover', () => {
  const now = Date.parse('2026-12-05T14:00:00Z');
  const tested = (testedAt: string, timeZone: string) => {
    const { html } = renderLookup({ ...exampleLookup, offers: [{ ...exampleLookup.offers[0], testedAt }] }, now, timeZone);
    // Locale data may put a narrow no-break space before AM or PM.
    return offerRows(html)[0].match(/Tested <time[^>]*>[^<]*<\/time>/)?.[0].replace(/\s/g, ' ');
  };

  assert.equal(tested('2026-12-05T09:00:00Z', 'UTC'), 'Tested <time datetime="2026-12-05T09:00:00Z" title="Dec 5, 2026, 9:00 AM UTC">today at 9:00 AM</time>');
  assert.equal(tested('2026-12-04T12:00:00Z', 'UTC'), 'Tested <time datetime="2026-12-04T12:00:00Z" title="Dec 4, 2026, 12:00 PM UTC">yesterday at 12:00 PM</time>');
  assert.equal(tested('2026-12-03T23:00:00Z', 'UTC'), 'Tested <time datetime="2026-12-03T23:00:00Z" title="Dec 3, 2026, 11:00 PM UTC">2 days ago</time>');
  assert.match(tested('2026-11-29T12:00:00Z', 'UTC')!, />6 days ago</);
  assert.equal(tested('2026-11-28T12:00:00Z', 'UTC'), 'Tested <time datetime="2026-11-28T12:00:00Z">Nov 28, 2026, 12:00 PM UTC</time>');
  // Early on December 5 in UTC is still the evening of December 4 in New York.
  assert.match(tested('2026-12-05T02:00:00Z', 'UTC')!, />today at 2:00 AM</);
  assert.match(tested('2026-12-05T02:00:00Z', 'America/New_York')!, /title="Dec 4, 2026, 9:00 PM EST">yesterday at 9:00 PM</);
  // A test date in the future is shown as it is.
  assert.match(tested('2026-12-06T12:00:00Z', 'UTC')!, />Dec 6, 2026, 12:00 PM UTC</);
});

test('the waiting placeholders are three offer-shaped rows hidden from assistive technology', () => {
  const html = renderPlaceholders();

  assert.match(html, /^<ol class="[^"]*\boffer-list\b[^"]*"[^>]*\baria-hidden="true"/);
  const rows = [...html.matchAll(/<li class="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(rows.length, 3);
  for (const row of rows) assert.match(row, /\boffer\b/);
  assert.equal([...html.matchAll(/class="offer-main"/g)].length, 3);
});

test('the waiting placeholders carry no readable text and nothing that takes focus', () => {
  const html = renderPlaceholders();

  assert.equal(html.replace(/<[^>]*>/g, '').trim(), '');
  assert.doesNotMatch(html, /<(a|button|input|select|textarea|details|summary)\b|tabindex|href=/);
  assert.doesNotMatch(html, /\b(role|aria-live|aria-label)=/);
  assert.equal(renderPlaceholders(), html);
});

test('the wordmark links home on the card page and on the index', () => {
  const wordmark = /<a class="wordmark" href="\/">Product<span>\.ai<\/span><\/a>/;
  assert.match(renderReader(card, 'fixture'), wordmark);
  assert.match(renderReader(card, 'live', { index: true }), wordmark);
  assert.match(renderIndex([card], 'fixture'), wordmark);
});

test('each index entry names where readers can check savings, escaped', () => {
  const page = renderIndex([
    card,
    { ...card, id: 'second', merchant: 'shop<b>&"co"</b>.example' },
  ], 'fixture');

  assert.match(page, /Check savings at example\.com/);
  assert.match(page, /Check savings at shop&lt;b&gt;&amp;&quot;co&quot;&lt;\/b&gt;\.example/);
  assert.doesNotMatch(page, /<b>|Checked at/);
  assert.equal([...page.matchAll(/Check savings at /g)].length, 2);
});

test('the card page describes itself with its escaped claim and a specific title', () => {
  const page = renderReader({ ...card, claim: 'Quiet "at night" <i>& small</i>' }, 'fixture');

  assert.match(page, /<meta name="description" content="Quiet &quot;at night&quot; &lt;i&gt;&amp; small&lt;\/i&gt;">/);
  assert.doesNotMatch(page, /<i>/);
  assert.match(page, /<title>Recording &lt;Interface&gt; \| Product\.ai<\/title>/);
  assert.match(renderIndex([card], 'fixture'), /<title>Recommendations \| Product\.ai<\/title>/);
});

test('an untitled code-free offer with no link and only a start date shows when it starts', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const render = (startsOn: string) => renderLookup({
    ...exampleLookup, offers: [], checkoutLink: null, state: 'empty',
    deals: [{ ...deal, title: 'Store deal', destination: null, startsOn }],
  }, now, 'UTC').html;
  const item = (html: string) => html.match(/<ul class="deal-list">([\s\S]*)<\/ul>\s*<\/section>/)?.[1] ?? '';

  const future = item(render('2027-01-01'));
  assert.match(future, /<h4>Store deal<\/h4>/);
  assert.match(future, /Not tested/);
  assert.match(future, /Starts <time datetime="2027-01-01">Jan 1, 2027<\/time>/);
  assert.match(future, /Offer link unavailable/);
  assert.doesNotMatch(future, /<a\b|href=/);

  // Once the start has passed the reader prints no terms: the deal reads as a bare "Store deal".
  const started = item(render('2026-12-01'));
  assert.match(started, /<h4>Store deal<\/h4>/);
  assert.doesNotMatch(started, /offer-terms|Starts |<a\b/);
});

test('a summary line above the offers says how many passed their last checkout test', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const [a] = exampleLookup.offers;
  const offer = (testStatus: string, endsOn: string | null = null) => ({ ...a, testStatus, endsOn });
  const summary = (offers: unknown[], extra: object = {}) => {
    const { html } = renderLookup({ ...exampleLookup, offers, ...extra } as Lookup, now, 'UTC');
    const line = html.match(/<p class="summary">([^<]*)<\/p>/)?.[1];
    if (line !== undefined) assert(html.indexOf('class="summary"') < html.indexOf('class="offer-list"'), 'summary comes before the offers');
    return line;
  };

  assert.equal(summary([offer('green'), offer('green'), offer('yellow')]), '2 of 3 offers passed their last checkout test.');
  assert.equal(summary([offer('green'), offer('green')]), 'Both offers passed their last checkout test.');
  assert.equal(summary([offer('green'), offer('green'), offer('green')]), 'All 3 offers passed their last checkout test.');
  assert.equal(summary([offer('yellow'), offer('red'), offer('untested')]), 'None of the 3 offers shows a passing result on its latest checkout test.');
  assert.equal(summary([offer('green')]), 'This offer passed its last checkout test.');
  assert.equal(summary([offer('red')]), 'This offer failed its last checkout test.');
  assert.equal(summary([offer('yellow')]), 'This offer has mixed or uncertain checkout test results.');
  assert.equal(summary([offer('untested')]), 'This offer has no checkout test on record.');
  // An offer that has ended does not count as passing, whatever its last test said.
  // It is set apart as ended, so the line never contradicts a row that says its last test worked.
  assert.equal(summary([offer('green'), offer('green', '2026-12-02')]),
    'The one current offer passed its last checkout test. 1 offer has ended.');
  assert.equal(summary([offer('yellow'), offer('green', '2026-12-02'), offer('green', '2026-12-01')]),
    'The one current offer has mixed or uncertain checkout test results. 2 offers have ended.');
  assert.equal(summary([offer('green'), offer('red'), offer('green'), offer('green', '2026-12-02')]),
    '2 of 3 current offers passed their last checkout test. 1 offer has ended.');
  assert.equal(summary([offer('green'), offer('green'), offer('red', '2026-12-02')]),
    'Both current offers passed their last checkout test. 1 offer has ended.');
  assert.equal(summary([offer('green', '2026-12-02'), offer('green', '2026-12-01')]), 'Both offers have ended.');
  assert.equal(summary([offer('green', '2026-12-02')]), 'This offer has ended.');
  assert.equal(summary([offer('red', '2026-12-02'), offer('green', '2026-12-01'), offer('green', '2026-12-01')]), 'All 3 offers have ended.');
  // No offers, no summary: other states and code-free deals make no claim about tests.
  assert.equal(summary([], { state: 'empty', deals: [deal] }), undefined);
  assert.equal(summary([], { state: 'unresolved' }), undefined);
});

test('a live offer that takes feedback carries a hidden prompt for the shopper who returns from the store', () => {
  const [a, b] = exampleLookup.offers;
  const live = renderLookup({ ...exampleLookup, mode: 'live', offers: [{ ...a, feedbackToken: 'token-a' }, b] }).html;
  const [first, second] = offerRows(live);
  assert.match(first, /<p class="feedback-prompt" hidden>Back from the store\? Tell us whether it worked\.<\/p>/);
  assert(first.indexOf('feedback-prompt') > first.indexOf('<details class="feedback"'), 'the prompt sits inside the feedback section');
  assert.doesNotMatch(second, /feedback-prompt/);
  assert.doesNotMatch(renderLookup(exampleLookup).html, /feedback-prompt/);
});

test('the return prompt follows the latest offer link', async (t) => {
  const cases = [
    { name: 'another eligible offer becomes the prompt target', actions: [['first', 0], ['second', 0]], expected: 'second' },
    { name: 'an ineligible offer clears the pending prompt', actions: [['first', 0], ['ineligible', 0]], expected: null },
    { name: 'a code-free deal clears the pending prompt', actions: [['first', 0], ['deal', 0]], expected: null },
    { name: 'an unrelated click preserves the pending prompt', actions: [['first', 0], ['unrelated', 0]], expected: 'first' },
    { name: 'a middle click follows the offer link', actions: [['first', 1]], expected: 'first' },
    { name: 'a right click leaves the pending prompt alone', actions: [['first', 0], ['second', 2]], expected: 'first' },
    { name: 'a right click alone does not open the prompt', actions: [['first', 2]], expected: null },
  ] as const;

  function outboundLink(event: string, row: { querySelector: (selector: string) => unknown } | null) {
    const link = { dataset: { event }, closest: (selector: string) => selector === '.offer' ? row : null };
    return { closest: (selector: string) => selector === 'a[data-event]' || selector === `a[data-event="${event}"]` ? link : null };
  }

  function offer(eligible: boolean) {
    const prompt = { hidden: true };
    const section = {
      isConnected: true,
      open: false,
      querySelector: (selector: string) => selector === '.feedback-prompt' ? prompt : null,
      scrollIntoView() {},
    };
    const row = { querySelector: (selector: string) => selector === 'details.feedback' && eligible ? section : null };
    return { target: outboundLink('offer_click', row), section, prompt };
  }

  for (const { name, actions, expected } of cases) {
    await t.test(name, () => {
      const ownerDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' });
      const results = Object.assign(new EventTarget(), { ownerDocument });
      bindReturnPrompt(results);

      const first = offer(true);
      const second = offer(true);
      const targets = {
        first: first.target,
        second: second.target,
        ineligible: offer(false).target,
        deal: outboundLink('deal_click', null),
        unrelated: { closest: () => null },
      };
      for (const [target, button] of actions) {
        const event = new Event(button === 0 ? 'click' : 'auxclick');
        Object.defineProperties(event, { target: { value: targets[target] }, button: { value: button } });
        results.dispatchEvent(event);
      }

      ownerDocument.visibilityState = 'hidden';
      ownerDocument.dispatchEvent(new Event('visibilitychange'));
      assert.equal(first.section.open, false);
      assert.equal(second.section.open, false);

      ownerDocument.visibilityState = 'visible';
      ownerDocument.dispatchEvent(new Event('visibilitychange'));
      assert.equal(first.section.open, expected === 'first');
      assert.equal(first.prompt.hidden, expected !== 'first');
      assert.equal(second.section.open, expected === 'second');
      assert.equal(second.prompt.hidden, expected !== 'second');
    });
  }
});

test('each recommendation links to its own buying-options worksheet', () => {
  const page = renderReader({ ...card, id: 'interface/test' }, 'live');
  assert.match(page, /href="\/cards\/interface%2Ftest\/compare">Compare buying options<\/a>/);
});

test('a live store check names SimplyCodes, states its finding and date, and sits after the scope', () => {
  const store = { verdict: 'VERIFIED_OK', workingCount: 1, lastTestedAt: '2026-12-05T15:00:20.790Z', stale: false } as const;
  const { html } = renderLookup({ ...exampleLookup, mode: 'live', store });
  assert.match(html, /<p class="store-check"><strong>Store check by SimplyCodes:<\/strong> 1 code listed as working · Last tested <time datetime="2026-12-05T15:00:20.790Z">Dec 5, 2026<\/time><\/p>/);
  assert.ok(html.indexOf('class="scope"') < html.indexOf('class="store-check"'));
  assert.ok(html.indexOf('class="store-check"') < html.indexOf('class="summary"'));
  // No rate, price or saving: the working rate the provider also returns is never shown.
  assert.doesNotMatch(html.match(/<p class="store-check">.*?<\/p>/)?.[0] ?? '', /%|\$|rate/);

  const plural = renderLookup({ ...exampleLookup, mode: 'live', store: { ...store, workingCount: 3 } }).html;
  assert.match(plural, /3 codes listed as working/);
  const negative = renderLookup({ ...exampleLookup, mode: 'live', store: { ...store, verdict: 'CONFIDENT_NO', workingCount: 0 } }).html;
  assert.match(negative, /Store check by SimplyCodes:<\/strong> Codes tested and not working · Last tested/);
  const untested = renderLookup({ ...exampleLookup, mode: 'live', store: { verdict: 'UNTESTED', workingCount: null, lastTestedAt: null, stale: true } }).html;
  assert.match(untested, /No passing checkout test on record · Test date unavailable · May be out of date<\/p>/);
});

test('a store check stays inert and is absent when there is none, after an error or with an unknown verdict', () => {
  const hostile = renderLookup({
    ...exampleLookup, mode: 'live',
    store: { verdict: 'VERIFIED_OK', workingCount: '<b>9</b>', lastTestedAt: '2026-12-05"><script>x</script>', stale: false },
  } as unknown as Lookup).html;
  assert.match(hostile, /Store check by SimplyCodes:<\/strong> Codes listed as working · Test date unavailable/);
  assert.doesNotMatch(hostile, /<b>|<script>/);

  for (const store of [null, undefined, { verdict: 'WITHHELD', workingCount: null, lastTestedAt: null, stale: false }]) {
    assert.doesNotMatch(renderLookup({ ...exampleLookup, mode: 'live', store } as Lookup).html, /store-check|Store check/);
  }
  for (const code of ['unavailable', 'rate_limited', 'access']) {
    assert.doesNotMatch(renderLookupError('live', code).html, /store-check|Store check/);
  }
});

test('the example store check is labelled as an example', () => {
  const store = { verdict: 'VERIFIED_OK', workingCount: 2, lastTestedAt: '2026-11-29T12:00:00Z', stale: false } as const;
  const { html } = renderLookup({ ...exampleLookup, store });
  assert.match(html, /<strong>Example store check:<\/strong> 2 codes listed as working/);
  assert.doesNotMatch(html, /Store check by SimplyCodes/);
});

const worksheetNote = 'You can still compare your checkout quotes below.';
const researchStatus = {
  invalid: 'Enter a research request and, if helpful, a five-digit US ZIP.',
  loading: 'Looking up listings and retailer information…',
  fixture: 'Example research results ready.',
  live: 'Research results ready.',
  busy: `Another research request is running or the page is sending too many. Try again in a moment. ${worksheetNote}`,
  allowance: `This server has used its research runs until it restarts. ${worksheetNote}`,
  unavailable: `Research is unavailable. ${worksheetNote}`,
  unreadable: `The research response could not be read. ${worksheetNote}`,
  unreached: `Research could not be reached. ${worksheetNote}`,
};
const researchAnswer = (mode: string) => ({ mode, options: [], evidence: [] });

test('research sends no request for an empty or oversized prompt or a malformed ZIP', async () => {
  let sent = 0;
  const harness = researchForm(async () => { sent++; return Response.json(researchAnswer('fixture')); });
  const attempts: Array<[string, string]> = [['', ''], ['   ', ''], ['x'.repeat(601), ''], ['Compare sound cards', '9021'], ['Compare sound cards', '9021a'], ['Compare sound cards', '902101']];
  for (const [prompt, zip] of attempts) {
    harness.form.elements.prompt.value = prompt;
    harness.form.elements.zip.value = zip;
    harness.status.textContent = '';
    await harness.submit();
    assert.equal(harness.status.textContent, researchStatus.invalid, `prompt ${prompt.length} chars, zip "${zip}"`);
    assert.equal(harness.button.disabled, false);
  }
  assert.equal(sent, 0);
  harness.form.elements.prompt.value = 'x'.repeat(600);
  harness.form.elements.zip.value = '90210';
  await harness.submit();
  assert.equal(sent, 1, 'a 600 character prompt is the longest accepted');
});

test('research shows a loading state and ignores a second submit while a request is in flight', async () => {
  let sent = 0;
  let finish!: (response: Response) => void;
  const harness = researchForm(() => { sent++; return new Promise<Response>(resolve => { finish = resolve; }); });
  const first = harness.submit();
  assert.equal(harness.status.textContent, researchStatus.loading);
  assert.equal(harness.button.disabled, true);
  assert.equal(harness.results.attrs['aria-busy'], 'true');
  // Not awaited: without the guard this second request would never settle, and the test must fail, not hang.
  void harness.submit();
  assert.equal(sent, 1);
  assert.equal(harness.status.textContent, researchStatus.loading);
  finish(Response.json(researchAnswer('fixture')));
  await first;
  assert.equal(harness.status.textContent, researchStatus.fixture);
  assert.equal(harness.button.disabled, false);
  assert.equal(harness.results.attrs['aria-busy'], 'false');
});

test('research says whether results are example data or live', async () => {
  const fixture = researchForm(async () => Response.json(researchAnswer('fixture')), 'fixture');
  await fixture.submit();
  assert.equal(fixture.status.textContent, researchStatus.fixture);
  const live = researchForm(async () => Response.json(researchAnswer('live')), 'live');
  await live.submit();
  assert.equal(live.status.textContent, researchStatus.live);
  for (const harness of [fixture, live]) {
    assert.equal(harness.button.disabled, false);
    assert.equal(harness.results.attrs['aria-busy'], 'false');
  }
});

test('research failures show their own wording, keep the worksheet usable and re-enable the form', async () => {
  const text = (body: string, status: number) => new Response(body, { status });
  const cases: Array<[string, () => Promise<Response>, string]> = [
    ['busy', async () => Response.json({ error: 'busy' }, { status: 429 }), researchStatus.busy],
    ['too many requests', async () => Response.json({ error: 'too_many_requests' }, { status: 429 }), researchStatus.busy],
    ['429 without JSON', async () => text('slow down', 429), researchStatus.busy],
    ['allowance used', async () => Response.json({ error: 'allowance_used' }, { status: 429 }), researchStatus.allowance],
    ['502', async () => Response.json({ error: 'unavailable' }, { status: 502 }), researchStatus.unavailable],
    ['404', async () => text('missing', 404), researchStatus.unavailable],
    ['200 without JSON', async () => text('<html>', 200), researchStatus.unreadable],
    ['wrong mode', async () => Response.json(researchAnswer('live')), researchStatus.unreadable],
    ['no options', async () => Response.json({ mode: 'fixture', evidence: [] }), researchStatus.unreadable],
    ['no evidence', async () => Response.json({ mode: 'fixture', options: [] }), researchStatus.unreadable],
    ['request throws', async () => { throw new TypeError('offline'); }, researchStatus.unreached],
  ];
  for (const [name, answer, expected] of cases) {
    const harness = researchForm(answer);
    await harness.submit();
    assert.equal(harness.status.textContent, expected, name);
    assert.equal(harness.button.disabled, false, `${name}: button enabled again`);
    assert.equal(harness.results.attrs['aria-busy'], 'false', `${name}: not busy`);
    assert.equal(harness.results.children.length, 0, `${name}: no results shown`);
  }
});

test('a failed research retry preserves and labels results only for the same request', async () => {
  let attempts = 0;
  const harness = researchForm(async () => {
    if (attempts++ > 0) return Response.json({ error: 'unavailable' }, { status: 502 });
    return Response.json({ ...researchAnswer('live'), notice: 'First search completed.' });
  }, 'live');
  await harness.submit();
  await harness.submit();
  assert.ok(harness.results.descendants.some(node => node.textContent === 'First search completed.'));
  assert.match(harness.status.textContent, /previous search/i);
  harness.form.elements.zip.value = '02139';
  await harness.submit();
  assert.equal(harness.results.childElementCount, 0);
  assert.doesNotMatch(harness.status.textContent, /previous search/i);
});

test('an invalid research attempt clears earlier results before either validation path returns', async () => {
  for (const field of ['prompt', 'zip'] as const) {
    let sent = 0;
    const harness = researchForm(async () => {
      sent++;
      return sent === 1 ? Response.json(researchAnswer('fixture')) : new Response(null, { status: 502 });
    });
    await harness.submit();
    assert.ok(harness.results.childElementCount > 0);
    const original = harness.form.elements[field].value;
    if (field === 'prompt') {
      harness.form.elements.prompt.value = '   ';
      await harness.submit();
    } else {
      harness.form.elements.zip.value = '021';
      harness.invalidField(); // Native pattern validation prevents the submit event.
    }
    assert.equal(harness.results.childElementCount, 0, field);
    assert.equal(harness.status.textContent, researchStatus.invalid, field);
    assert.equal(sent, 1, field);
    harness.form.elements[field].value = original;
    await harness.submit();
    assert.equal(harness.status.textContent, researchStatus.unavailable, 'cleared results cannot be described as visible');
  }
});

test('research headings call fixture policy text an example and keep live policy text as published by the retailer', async () => {
  const evidence = [
    { merchant: 'Example', field: 'pickup', status: 'published', text: 'Pickup in store.' },
    { merchant: 'Example', field: 'delivery', status: 'needs_confirmation', text: 'Ask the store.' },
  ];
  const headings = async (mode: string) => {
    const harness = researchForm(async () => Response.json({ mode, options: [], evidence }), mode);
    await harness.submit();
    return harness.results.descendants.map(node => node.textContent).filter(line => /^(Example policy text|Published by retailer|Needs confirmation)$/.test(line));
  };
  assert.deepEqual(await headings('fixture'), ['Example policy text', 'Needs confirmation']);
  assert.deepEqual(await headings('live'), ['Published by retailer', 'Needs confirmation']);
});

test('a shortlist pick identifies the selected listing when retailers use the same title', async () => {
  const common = { title: 'Scarlett 2i2', relation: 'matching_title', currency: 'USD' };
  const options = [
    { ...common, id: 'a', merchant: 'First seller', priceCents: 12000, url: 'https://example.com/first' },
    { ...common, id: 'b', merchant: 'Second seller', priceCents: 15000, url: 'https://example.org/second' },
  ];
  const decision = { summary: 'Selected listing', picks: [{ id: 'b', reason: 'Check the listed price.' }] };
  const harness = researchForm(async () => Response.json({ mode: 'live', options, evidence: [], decision }), 'live');
  await harness.submit();
  const shortlist = harness.results.descendants.find(node => node.className === 'research-picks');
  assert.ok(shortlist);
  const visible = shortlist.descendants.map(node => node.textContent).join(' ');
  assert.match(visible, /Second seller/);
  assert.match(visible, /\$150\.00 listed/);
  assert.doesNotMatch(visible, /First seller/);
  assert.deepEqual(shortlist.descendants.filter(node => node.tag === 'a').map(node => node.attrs.href),
    ['https://example.org/second']);
});

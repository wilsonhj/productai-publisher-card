import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bindResultUpdates, bindRetailerClicks, compareQuotes } from '../src/reader/compare.js';
import { renderComparison } from '../src/reader/page.ts';
import { cards } from '../src/cards.ts';
import { researchForm } from './fixtures/research-form.ts';

const pickup = { seller: 'Pickup', base: '3052.00', plan: '216.91', eligibility: 'confirmed' };
const delivery = { seller: 'Delivery', base: '3105.00', plan: '', eligibility: 'confirmed' };

test('rank comparable checkout totals, report gaps, and handle ties to the cent', () => {
  assert.match(compareQuotes([delivery, pickup], false), /Pickup.*\$3,052\.00.*Delivery.*\$53\.00 more/);
  assert.match(compareQuotes([pickup, { ...delivery, base: pickup.base }], false), /tie at \$3,052\.00/);
  assert.match(compareQuotes([pickup, { ...delivery, plan: '163.90' }], true), /Delivery.*\$3,268\.90.*\$0\.01 more/);
});

test('ranks repeat-seller quotes by their original option numbers', () => {
  const empty = { seller: '', base: '', plan: '', eligibility: 'pending' };
  const result = compareQuotes([{ ...delivery, seller: 'Pickup' }, empty, { ...pickup, seller: 'pickup' }], false);
  assert.match(result, /pickup \(Option 3\) has the lowest confirmed total at \$3,052\.00/);
  assert.match(result, /Pickup \(Option 1\) is \$3,105\.00 \(\$53\.00 more\)/);
});

test('identifies each option in a repeat-seller tie', () => {
  const result = compareQuotes([pickup, { ...pickup }], false);
  assert.match(result, /Pickup \(Option 1\) and Pickup \(Option 2\) tie at \$3,052\.00/);
});

test('identifies repeat-seller options in exclusion notes', () => {
  const result = compareQuotes([pickup, { ...pickup, eligibility: 'unavailable' }], false);
  assert.match(result, /^Pickup \(Option 1\) is the only confirmed total/);
  assert.match(result, /Pickup \(Option 2\): unavailable by your deadline\./);
});

test('unknown amounts and ineligible quotes cannot become the cheapest confirmed option', () => {
  for (const eligibility of ['pending', 'unavailable', 'different', 'excluded']) {
    assert.match(compareQuotes([{ ...pickup, eligibility }, delivery], false), /Delivery is the only confirmed/);
  }
  assert.match(compareQuotes([pickup, delivery], true), /Pickup is the only confirmed.*\$3,268\.91\.[\s\S]*Delivery: enter the protection quote/);
  assert.match(compareQuotes([{ ...pickup, base: '' }], false), /enter the checkout total/);
  // A zero checkout total is a slip, not a quote, and may not win. A zero plan is a real answer.
  assert.match(compareQuotes([{ ...pickup, base: '0', plan: '0' }, delivery], false), /^Delivery is the only confirmed total[\s\S]*Pickup: enter the checkout total/);
  assert.match(compareQuotes([{ ...pickup, base: '0.00' }], false), /Pickup: enter the checkout total/);
  assert.match(compareQuotes([{ ...pickup, plan: '0' }], true), /at \$3,052\.00/);
});

test('totals written the way checkouts print them are ranked, and malformed ones are unknown, never zero', () => {
  for (const base of ['$3,052.00', '3,052.00', '$ 3052', ' 3052.00 ']) {
    assert.match(compareQuotes([{ ...pickup, base }, delivery], false), /Pickup has the lowest confirmed total at \$3,052\.00/, base);
  }
  for (const base of ['3,05.00', '$', '30,52', '1,234,567,890.00', '-3052', '3052.001', 'N/A']) {
    assert.match(compareQuotes([{ ...pickup, base }, delivery], false), /Pickup: enter the checkout total/, base);
  }
});

test('a quote that is not confirmed is reported by its status whatever its total says', () => {
  const result = compareQuotes([{ ...pickup, base: 'N/A', eligibility: 'unavailable' }, delivery], false);
  assert.match(result, /^Delivery is the only confirmed total/);
  assert.match(result, /Pickup: unavailable by your deadline\./);
});

test('a plan typed before protection was switched off does not turn an empty row into a note', () => {
  const leftover = { seller: '', base: '', plan: '100', eligibility: 'pending' };
  assert.doesNotMatch(compareQuotes([pickup, delivery, leftover], false), /Option 3/);
  assert.match(compareQuotes([pickup, delivery, leftover], true), /Option 3: confirm the item/);
});

test('the worksheet counts a retailer click for its card and sends no quote', async () => {
  const listeners = {};
  const root = { addEventListener: (type, listener) => { listeners[type] = listener; } };
  const beacons = [];
  const agent = { sendBeacon: (url, body) => { beacons.push([url, body]); return true; } };
  bindRetailerClicks(root, 'scarlett-2i2', agent);
  const link = { dataset: { event: 'retailer_click' } };
  listeners.click({ target: { closest: () => link } });
  listeners.auxclick({ button: 1, target: { closest: () => link } });
  listeners.click({ target: { closest: () => null } });
  assert.equal(beacons.length, 2);
  assert.equal(beacons[0][0], '/api/events');
  assert.deepEqual(JSON.parse(await beacons[0][1].text()), { cardId: 'scarlett-2i2', event: 'retailer_click' });

  const html = renderComparison({ ...cards[0], id: 'interface/test' }, 'live');
  assert.match(html, /<a class="source" href="[^"]+"[^>]*data-event="retailer_click">Check price at/);
  assert.match(html, /<form id="quote-comparison" data-card-id="interface\/test" hidden>/);
  assert.doesNotMatch(html, /pattern=/);
});

test('after the first comparison the result follows committed changes, never keystrokes', () => {
  const form = new EventTarget();
  const result = { textContent: '' };
  let updates = 0;
  bindResultUpdates(form, result, () => { updates += 1; result.textContent = 'Pickup is the only confirmed total at $3,052.00.'; });

  form.dispatchEvent(new Event('change'));
  assert.equal(updates, 0, 'nothing is compared before the shopper asks');

  const submit = new Event('submit', { cancelable: true });
  form.dispatchEvent(submit);
  assert.equal(submit.defaultPrevented, true);
  assert.equal(updates, 1);

  // Typing "2,799.99" passes through "2" and "2,": neither may be ranked or announced.
  form.dispatchEvent(new Event('input'));
  assert.equal(updates, 1);
  form.dispatchEvent(new Event('change'));
  assert.equal(updates, 2);
});

test('a ranking that includes extra protection says so', () => {
  const insured = { ...delivery, plan: '163.90' };
  assert.match(compareQuotes([pickup, insured], true), /^Delivery has the lowest confirmed total with extra protection at \$3,268\.90\./);
  assert.match(compareQuotes([pickup, delivery], true), /^Pickup is the only confirmed total with extra protection at \$3,268\.91\./);
  assert.match(compareQuotes([pickup, { ...pickup, seller: 'Other' }], true), /^Pickup and Other tie at \$3,268\.91 with extra protection\./);
  assert.doesNotMatch(compareQuotes([pickup, insured], false), /extra protection/);
});

test('the worksheet and the skill calculator agree on the same quote', () => {
  const helper = fileURLToPath(new URL('../.agents/skills/compare-purchase-options/scripts/quote-totals.mjs', import.meta.url));
  const quote = { name: 'Pickup', itemCents: 280000, taxCents: 25200, shippingCents: 0, feesCents: 0, planIncrementCents: 21691 };
  const run = spawnSync(process.execPath, [helper], { input: JSON.stringify([quote]), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const [{ baseCents, protectedCents }] = JSON.parse(run.stdout);
  const usd = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

  const row = { seller: 'Pickup', base: '3052.00', plan: '216.91', eligibility: 'confirmed' };
  assert.ok(compareQuotes([row], false).includes(`at ${usd(baseCents)}.`));
  assert.ok(compareQuotes([row], true).includes(`at ${usd(protectedCents)}.`));
});

test('every seller tied for second place is named', () => {
  const mail = { ...delivery, seller: 'Mail' };
  assert.match(compareQuotes([delivery, pickup, mail], false), /Pickup has the lowest confirmed total at \$3,052\.00\. Delivery and Mail are \$3,105\.00 \(\$53\.00 more\)\./);
});

test('a row holding only spaces is still an empty row', () => {
  const spaces = { seller: '', base: '  ', plan: ' ', eligibility: 'pending' };
  assert.doesNotMatch(compareQuotes([pickup, delivery, spaces], false), /Option 3/);
  assert.doesNotMatch(compareQuotes([pickup, delivery, spaces], true), /Option 3/);
});

test('automatic research is opt-in, labels fixtures, and escapes the card-seeded prompt', () => {
  assert.doesNotMatch(renderComparison(cards[0], 'fixture'), /automatic-comparison/);
  const html = renderComparison({ ...cards[0], productName: '</textarea><img src=x>' }, 'fixture', { automatic: true });
  assert.match(html, /Research buying options/);
  assert.match(html, /automatic-comparison[^>]*data-mode="fixture" hidden/);
  assert.match(html, /Example data/);
  assert.match(html, /&lt;\/textarea&gt;&lt;img src=x&gt;/);
  assert.doesNotMatch(html, /<img src=x>/);
  assert.match(html, /Compare your checkout quotes/);
  assert.match(html, /id="quote-comparison"/);
  assert.match(renderComparison(cards[0], 'live', { automatic: true }), /Claude receives the priorities you enter/);
});

test('research starts only on submit, sends the expected fields, and renders safe attributed listings', async () => {
  const permitted = 'https://shop.example.com/items/%2f';
  const body = {
    mode: 'fixture', notice: 'Example listings.',
    options: [
      { id: 'allowed', title: '<img src=x>', relation: 'matching_title', merchant: 'Example', url: permitted,
        priceCents: 12900, currency: 'USD', condition: 'open_box', observedAt: '2026-12-06' },
      { id: 'unsafe', title: 'Unsafe listing', relation: 'alternative', url: 'javascript:alert(1)' },
    ],
    evidence: [
      { merchant: 'Example', field: 'pickup', status: 'needs_confirmation', text: 'Ask the store.', url: 'https://127.0.0.1/' },
    ],
    decision: { model: 'example', summary: 'Compare the listings.', picks: [
      { id: 'allowed', reason: 'Check the open-box terms.' },
      { id: 'missing', reason: 'Unbound recommendation.' },
    ] },
  };
  const requests: RequestInit[] = [];
  const harness = researchForm(async (path, init) => {
    assert.equal(path, '/api/comparison');
    assert.equal(harness.button.disabled, true);
    requests.push(init!);
    return Response.json(body);
  });
  assert.equal(harness.form.hidden, false);
  assert.equal(requests.length, 0);
  harness.form.elements.zip.value = '90210';
  await harness.submit();
  assert.deepEqual(JSON.parse(String(requests[0].body)), { cardId: 'scarlett-2i2', prompt: 'Compare sound cards', zip: '90210' });
  assert.equal(requests[0].method, 'POST');
  assert.equal(harness.status.textContent, 'Example research results ready.');
  const rendered = harness.results.descendants;
  // The shortlist and the listing both link to the selected source.
  assert.deepEqual(rendered.filter(node => node.tag === 'a').map(node => node.attrs.href), [permitted, permitted]);
  assert.ok(rendered.some(node => node.textContent === 'Open example listing'));
  assert.deepEqual(rendered.filter(node => node.tag === 'img'), []);
  assert.ok(rendered.some(node => node.textContent === '<img src=x>'));
  assert.ok(rendered.some(node => node.textContent === 'Example · $129.00 listed · Open box'));
  // An example listing was never observed anywhere, so it carries no date.
  assert.ok(rendered.some(node => node.textContent === 'Example listing'));
  assert.ok(!rendered.some(node => /Dec 6, 2026/.test(node.textContent)));
  assert.ok(rendered.some(node => node.textContent === 'Needs confirmation'));
  assert.ok(!rendered.some(node => node.textContent === 'Unbound recommendation.'));
});

test('research leaves the quote worksheet usable on rate limit, offline failure, and a wrong-mode answer', async () => {
  let requests = 0;
  const harness = researchForm(async (_path, init) => {
    assert.equal(Object.hasOwn(JSON.parse(String(init!.body)), 'zip'), false);
    if (++requests === 1) return Response.json({}, { status: 429 });
    if (requests === 2) throw new TypeError('network unavailable');
    return Response.json({ mode: 'live', options: [{
      id: 'shopping', title: 'Shopping listing', relation: 'matching_title',
      url: 'https://www.google.com/shopping/product/123',
    }], evidence: [] });
  });
  await harness.submit();
  assert.match(harness.status.textContent, /Try again in a moment\. You can still compare your checkout quotes below\.$/);
  await harness.submit();
  assert.match(harness.status.textContent, /could not be reached/);
  await harness.submit();
  assert.match(harness.status.textContent, /could not be read/);
  assert.equal(harness.results.children.length, 0);
  assert.equal(harness.button.disabled, false);
  assert.equal(harness.results.attrs['aria-busy'], 'false');
  harness.form.dataset.mode = 'live';
  await harness.submit();
  assert.equal(harness.results.descendants.find(node => node.tag === 'a')?.textContent, 'Open Google Shopping result');
});

test('a live listing is dated by when the search ran, and a second run replaces the first results', async () => {
  const listing = (id: string, title: string) => ({ id, title, relation: 'matching_title', merchant: 'Example',
    url: 'https://shop.example.com/' + id, priceCents: 12900, currency: 'USD', observedAt: '2026-12-06' });
  let run = 0;
  const harness = researchForm(async () => Response.json({
    mode: 'live', options: [listing('a' + ++run, 'Listing from run ' + run)], evidence: [],
  }), 'live');
  await harness.submit();
  const first = harness.results.descendants;
  // The date is the server's clock when it searched, not when the retailer last set the price.
  assert.ok(first.some(node => node.textContent === 'Searched Dec 6, 2026'));
  assert.ok(!first.some(node => /^Observed/.test(node.textContent)));
  await harness.submit();
  const titles = harness.results.descendants.filter(node => node.tag === 'h4').map(node => node.textContent);
  assert.deepEqual(titles, ['Listing from run 2']);
});

test('an answer whose listings or evidence are not objects is unreadable, not unreachable', async () => {
  for (const body of [{ options: [null], evidence: [] }, { options: [], evidence: [null] }, { options: ['x'], evidence: [] }]) {
    const harness = researchForm(async () => Response.json({ mode: 'fixture', ...body }));
    await harness.submit();
    assert.match(harness.status.textContent, /^The research response could not be read\./, JSON.stringify(body));
    assert.equal(harness.results.children.length, 0);
  }
});

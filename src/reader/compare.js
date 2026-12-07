import { onFollow, sendClick } from './client.js';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = cents => usd.format(cents / 100);

// Accepts amounts written the way checkouts and this page print them: "2799.99",
// "2,799.99" or "$2,799.99". Anything else is unknown, never zero.
function cents(input) {
  const amount = String(input ?? '').trim().replace(/^\$\s*/, '');
  if (!/^([0-9]{1,9}|[0-9]{1,3}(,[0-9]{3}){1,2})(\.[0-9]{1,2})?$/.test(amount)) return null;
  const [dollars, fraction = ''] = amount.replaceAll(',', '').split('.');
  return Number(dollars) * 100 + Number(fraction.padEnd(2, '0'));
}

const blank = value => !String(value ?? '').trim();

// Only shopper-confirmed quotes with all amounts for the selected coverage enter the ranking.
export function compareQuotes(quotes, withProtection) {
  const sellerCounts = new Map();
  for (const quote of quotes) {
    const seller = quote.seller?.toLowerCase();
    if (seller) sellerCounts.set(seller, (sellerCounts.get(seller) ?? 0) + 1);
  }

  const eligible = [];
  const notes = [];
  for (const [index, quote] of quotes.entries()) {
    // A plan typed before protection was switched off is hidden and does not count.
    const planEntered = withProtection && !blank(quote.plan);
    if (!quote.seller && blank(quote.base) && !planEntered && quote.eligibility === 'pending') continue;
    const option = `Option ${index + 1}`;
    const repeatedSeller = quote.seller && sellerCounts.get(quote.seller.toLowerCase()) > 1;
    const name = repeatedSeller ? `${quote.seller} (${option})` : quote.seller || option;
    // A zero checkout total is a slip, not a quote, and may not win. A zero plan is a real answer.
    const base = cents(quote.base) || null;
    const plan = withProtection ? cents(quote.plan) : 0;
    if (quote.eligibility !== 'confirmed') {
      const reasons = { pending: 'confirm the item, availability and price', unavailable: 'unavailable by your deadline',
        different: 'different configuration or condition', excluded: 'ineligible price or match' };
      notes.push(`${name}: ${reasons[quote.eligibility] || reasons.pending}.`);
    } else if (!quote.seller || base === null || plan === null) {
      const missing = !quote.seller ? 'seller name' : base === null ? 'checkout total' : 'protection quote';
      notes.push(`${name}: enter the ${missing}.`);
    } else {
      eligible.push({ name, total: base + plan });
    }
  }
  eligible.sort((a, b) => a.total - b.total);
  const [first, next] = eligible;
  // A total that includes a plan matches no retailer's checkout total, so the result says so.
  const total = withProtection ? 'confirmed total with extra protection' : 'confirmed total';
  let decision;
  if (!first) decision = 'Add a confirmed checkout quote to compare.';
  else if (!next) decision = `${first.name} is the only ${total} at ${money(first.total)}.`;
  else if (first.total === next.total) {
    const tied = eligible.filter(item => item.total === first.total);
    decision = `${tied.map(item => item.name).join(' and ')} tie at ${money(first.total)}${withProtection ? ' with extra protection' : ''}.`;
  } else {
    const second = eligible.filter(item => item.total === next.total).map(item => item.name);
    decision = `${first.name} has the lowest ${total} at ${money(first.total)}. ${second.join(' and ')} ${second.length > 1 ? 'are' : 'is'} ${money(next.total)} (${money(next.total - first.total)} more).`;
  }
  return [decision, ...notes].join('\n');
}

// Retailer links on this page count as retailer clicks, as they do on the card.
export function bindRetailerClicks(root, cardId, agent) {
  onFollow(root, (event) => {
    const link = event.target?.closest?.('a[data-event]');
    if (link) sendClick(cardId, link.dataset.event, agent);
  });
}

// Once a result is showing it follows each committed change: a field the shopper has left, a new
// status, the protection choice. It does not follow keystrokes, so a half-typed amount such as the
// "2" of "2,799.99" is never ranked or announced.
export function bindResultUpdates(form, result, update) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    update();
  });
  form.addEventListener('change', () => {
    if (result.textContent) update();
  });
}

function initComparison(form) {
  bindRetailerClicks(form.closest('main') ?? document, form.dataset.cardId);
  const grid = form.querySelector('.quote-grid');
  const template = document.querySelector('#quote-row');
  const coverage = form.elements.protected;
  const result = form.querySelector('.quote-result');
  function setProtectionField(row) {
    row.querySelector('.plan-field').hidden = !coverage.checked;
    row.elements.plan.disabled = !coverage.checked;
  }
  function addRow() {
    const row = template.content.firstElementChild.cloneNode(true);
    row.querySelector('legend').textContent = `Option ${grid.children.length + 1}`;
    setProtectionField(row);
    grid.append(row);
    return row;
  }
  addRow();
  addRow();
  form.querySelector('.add-quote').addEventListener('click', () => addRow().querySelector('input').focus());
  coverage.addEventListener('change', () => {
    for (const row of grid.children) setProtectionField(row);
  });
  function updateResult() {
    const quotes = Array.from(grid.children, row => {
      const fields = row.elements;
      return { seller: fields.seller.value.trim(), base: fields.base.value, plan: fields.plan.value, eligibility: fields.eligibility.value };
    });
    const decision = compareQuotes(quotes, coverage.checked);
    if (result.textContent !== decision) result.textContent = decision;
  }
  bindResultUpdates(form, result, updateResult);
  form.hidden = false;
}

const researchDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const researchFields = {
  availability: 'Availability',
  online_availability: 'Online availability',
  pickup: 'Pickup and store stock',
  delivery: 'Delivery',
  condition: 'Condition',
  returns: 'Returns',
  warranty: 'Warranty',
  deals: 'Deals',
  tax: 'Tax',
};
const listingConditions = { new: 'New', open_box: 'Open box', used: 'Used', refurbished: 'Refurbished' };

function researchElement(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function researchLink(document, value, label) {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value) || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    const publicName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
    if (url.username || url.password || url.port || !publicName.test(url.hostname)
        || /(?:^|\.)(?:local|internal|localhost|invalid)$/i.test(url.hostname)) return null;
    const shopping = url.hostname === 'google.com' || url.hostname === 'www.google.com';
    const anchor = researchElement(document, 'a', 'source', label || (shopping ? 'Open Google Shopping result' : 'Open retailer listing'));
    anchor.setAttribute('href', value);
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  } catch {
    return null;
  }
}

// The date on a live listing is when the server ran the search, not when the retailer last set the
// price. An example listing was never observed anywhere, so it carries a label and no date.
function researchDateText(date, mode) {
  if (mode === 'fixture') return 'Example listing';
  return typeof date === 'string' && Number.isFinite(Date.parse(date)) ? 'Searched ' + researchDate.format(new Date(date)) : '';
}

function listedPrice(row) {
  return row.currency === 'USD' && Number.isSafeInteger(row.priceCents) && row.priceCents > 0
    ? money(row.priceCents) + ' listed'
    : 'Listed price unavailable';
}

function listingGroup(document, title, rows, mode) {
  const section = researchElement(document, 'section', 'research-group');
  section.append(researchElement(document, 'h3', '', title));
  if (!rows.length) {
    section.append(researchElement(document, 'p', 'muted', 'No listings found in this group.'));
    return section;
  }
  const list = researchElement(document, 'ul', 'research-list');
  for (const row of rows) {
    const item = researchElement(document, 'li', 'research-listing');
    const condition = Object.hasOwn(listingConditions, row.condition) ? listingConditions[row.condition] : 'Condition unconfirmed';
    const details = [row.merchant, listedPrice(row), condition];
    item.append(researchElement(document, 'h4', '', row.title),
      researchElement(document, 'p', '', details.filter(Boolean).join(' · ')));
    const dated = researchDateText(row.observedAt, mode);
    if (dated) item.append(researchElement(document, 'p', 'muted', dated));
    const anchor = researchLink(document, row.url, mode === 'fixture' ? 'Open example listing' : undefined);
    if (anchor) item.append(anchor);
    list.append(item);
  }
  section.append(list);
  return section;
}

function evidenceGroup(document, evidence, mode) {
  const section = researchElement(document, 'section', 'research-group');
  section.append(researchElement(document, 'h3', '', 'Retailer evidence'));
  if (!evidence.length) {
    section.append(researchElement(document, 'p', 'muted', 'Retailer-specific details need confirmation.'));
    return section;
  }
  const list = researchElement(document, 'ul', 'research-list');
  for (const fact of evidence) {
    const item = researchElement(document, 'li', 'research-listing');
    const field = Object.hasOwn(researchFields, fact.field) ? researchFields[fact.field] : 'Retailer information';
    item.append(researchElement(document, 'h4', '', [fact.merchant, field].filter(Boolean).join(' · ')),
      // No retailer published the example text, so example data may not carry that heading.
      researchElement(document, 'p', 'muted', fact.status !== 'published' ? 'Needs confirmation'
        : mode === 'fixture' ? 'Example policy text' : 'Published by retailer'),
      researchElement(document, 'p', '', fact.text));
    const anchor = researchLink(document, fact.url, mode === 'fixture' ? 'Example retailer source' : 'Retailer source');
    if (anchor) item.append(anchor);
    list.append(item);
  }
  section.append(list);
  return section;
}

function renderResearch(results, answer) {
  const document = results.ownerDocument;
  const rows = answer.options;
  if (answer.notice) results.append(researchElement(document, 'p', 'research-notice muted', answer.notice));
  if (answer.decision?.summary) {
    const decision = researchElement(document, 'section', 'research-decision');
    decision.append(researchElement(document, 'h3', '', 'AI recommendation'),
      researchElement(document, 'p', '', answer.decision.summary));
    if (answer.decision.model) decision.append(researchElement(document, 'p', 'muted', answer.decision.model));
    const picks = researchElement(document, 'ol', 'research-picks');
    for (const pick of Array.isArray(answer.decision.picks) ? answer.decision.picks : []) {
      const row = rows.find(option => option.id === pick.id);
      if (!row || !pick.reason) continue;
      const item = researchElement(document, 'li');
      item.append(researchElement(document, 'strong', '', row.title),
        researchElement(document, 'p', '', [row.merchant, listedPrice(row)].filter(Boolean).join(' · ')),
        researchElement(document, 'p', '', pick.reason));
      const anchor = researchLink(document, row.url, answer.mode === 'fixture' ? 'Open example listing' : undefined);
      if (anchor) item.append(anchor);
      picks.append(item);
    }
    if (picks.childElementCount) decision.append(picks);
    results.append(decision);
  }
  results.append(listingGroup(document, 'Possible same-item listings', rows.filter(row => row.relation === 'matching_title'), answer.mode),
    listingGroup(document, 'Alternatives', rows.filter(row => row.relation === 'alternative'), answer.mode),
    evidenceGroup(document, answer.evidence, answer.mode));
}

export function initAutomaticComparison(form, request = globalThis.fetch) {
  const status = form.querySelector('.research-status');
  const results = form.querySelector('.research-results');
  const button = form.querySelector('button[type="submit"]');
  let displayedRequest;
  function showInvalidInput() {
    displayedRequest = undefined;
    results.replaceChildren();
    status.textContent = 'Enter a research request and, if helpful, a five-digit US ZIP.';
  }
  // Native validation fires on each invalid field, before submit, and does not bubble.
  form.addEventListener('invalid', showInvalidInput, true);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    const prompt = form.elements.prompt.value.trim();
    const zip = form.elements.zip.value.trim();
    if (!prompt || prompt.length > 600 || (zip && !/^[0-9]{5}$/.test(zip))) {
      showInvalidInput();
      return;
    }
    const input = { cardId: form.dataset.cardId, prompt };
    if (zip) input.zip = zip;
    const body = JSON.stringify(input);
    const previousNote = displayedRequest === body ? ' Showing results from your previous search.' : '';
    if (!previousNote) {
      results.replaceChildren();
      displayedRequest = undefined;
    }
    button.disabled = true;
    results.setAttribute('aria-busy', 'true');
    status.textContent = 'Looking up listings and retailer information…' + previousNote;
    try {
      const response = await request('/api/comparison', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(60_000),
      });
      // A body that is not JSON is an unreadable answer, not an unreachable server.
      const answer = await response.json().catch(() => null);
      if (!response.ok) {
        status.textContent = (response.status !== 429 ? 'Research is unavailable.'
          : answer?.error === 'allowance_used' ? 'This server has used its research runs until it restarts.'
          : 'Another research request is running or the page is sending too many. Try again in a moment.')
          + ' You can still compare your checkout quotes below.' + previousNote;
        return;
      }
      const rows = value => Array.isArray(value) && value.every(row => row && typeof row === 'object');
      if (answer?.mode !== form.dataset.mode || !rows(answer.options) || !rows(answer.evidence)) {
        status.textContent = 'The research response could not be read. You can still compare your checkout quotes below.' + previousNote;
        return;
      }
      const nextResults = results.ownerDocument.createElement('div');
      renderResearch(nextResults, answer);
      results.replaceChildren(...nextResults.children);
      displayedRequest = body;
      status.textContent = answer.mode === 'fixture' ? 'Example research results ready.' : 'Research results ready.';
    } catch {
      status.textContent = 'Research could not be reached. You can still compare your checkout quotes below.' + previousNote;
    } finally {
      button.disabled = false;
      results.setAttribute('aria-busy', 'false');
    }
  });
  form.hidden = false;
}

if (typeof document !== 'undefined') {
  const worksheet = document.querySelector('#quote-comparison');
  const research = document.querySelector('#automatic-comparison');
  if (worksheet) initComparison(worksheet);
  if (research) initAutomaticComparison(research);
}

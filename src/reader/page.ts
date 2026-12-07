import type { Card, SourceMode } from '../contract.ts';
import { escapeHtml } from './client.js';

const wordmark = '<a class="wordmark" href="/">Product<span>.ai</span></a>';

// Matches --canvas in each colour scheme, so the browser chrome blends with the masthead.
const themeColor = '<meta name="theme-color" content="#eef2f6" media="(prefers-color-scheme: light)">\n  ' +
  '<meta name="theme-color" content="#10151e" media="(prefers-color-scheme: dark)">';

// A generic two-input desktop audio interface, drawn in the page's colours. Decorative only.
const interfaceDrawing = `<svg class="interface-drawing" viewBox="0 64 520 200" focusable="false">
  <g fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path class="art-desk" d="M16 254h488"/>
    <path class="art-top" d="M58 108 80 80h360l22 28z"/>
    <rect class="art-body" x="40" y="106" width="440" height="128" rx="16"/>
    <path d="M58 240v12M462 240v12" stroke-width="6"/>
    <g class="art-socket">
      <circle cx="104" cy="170" r="30"/><circle cx="104" cy="170" r="19"/>
      <circle cx="104" cy="170" r="5" class="art-dot"/>
      <circle cx="176" cy="170" r="30"/><circle cx="176" cy="170" r="19"/>
      <circle cx="176" cy="170" r="5" class="art-dot"/>
    </g>
    <g class="art-knob">
      <path class="art-ring" d="M233 186a21 21 0 1 1 30 0M291 186a21 21 0 1 1 30 0"/>
      <circle cx="248" cy="171" r="13"/><path d="m248 171-6-9"/>
      <circle cx="306" cy="171" r="13"/><path d="m306 171 7-8"/>
    </g>
    <g class="art-meter">
      <rect x="346" y="134" width="10" height="8" rx="2"/><rect x="346" y="147" width="10" height="8" rx="2" class="art-lit"/>
      <rect x="346" y="160" width="10" height="8" rx="2" class="art-lit"/><rect x="346" y="173" width="10" height="8" rx="2" class="art-lit"/>
      <rect x="346" y="186" width="10" height="8" rx="2" class="art-lit"/><rect x="346" y="199" width="10" height="8" rx="2" class="art-lit"/>
      <rect x="361" y="134" width="10" height="8" rx="2"/><rect x="361" y="147" width="10" height="8" rx="2"/>
      <rect x="361" y="160" width="10" height="8" rx="2" class="art-lit"/><rect x="361" y="173" width="10" height="8" rx="2" class="art-lit"/>
      <rect x="361" y="186" width="10" height="8" rx="2" class="art-lit"/><rect x="361" y="199" width="10" height="8" rx="2" class="art-lit"/>
    </g>
    <g class="art-knob">
      <circle cx="420" cy="170" r="32"/><circle cx="420" cy="170" r="24"/><path d="M420 170v-17"/>
    </g>
    <path class="art-rule" d="M68 216h384" stroke-width="1.5" stroke-dasharray="2 7"/>
  </g>
</svg>`;

// `index` adds a link back to the card list. Set it when the catalog holds several cards.
export function renderReader(card: Card, mode: SourceMode, options: { index?: boolean; pilot?: boolean } = {}): string {
  const { id, productName, claim, sourceUrl, retailerUrl, merchant } = card;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(productName)} | Product.ai</title>
  <meta name="description" content="${escapeHtml(claim)}">
  ${themeColor}
  <link rel="stylesheet" href="/style.css">
  <script type="module" src="/client.js"></script>
</head>
<body>
  <div class="layout" data-reader data-card-id="${escapeHtml(id)}" data-mode="${mode}"${options.pilot ? ' data-pilot="true"' : ''}>
    <header class="masthead">
      ${wordmark}
      ${mode === 'fixture' ? '<span class="fixture-label">Example data</span>' : ''}
    </header>

    <main>
      ${options.index ? '<nav class="index-nav" aria-label="Recommendations"><a class="index-link" href="/">All recommendations</a></nav>' : ''}
      <article class="recommendation" aria-labelledby="product-name">
        <div class="editorial">
          <p class="category">Recording gear</p>
          <h1 id="product-name">${escapeHtml(productName)}</h1>
          <h2>Why we picked it</h2>
          <p class="claim">${escapeHtml(claim)}</p>
          <div class="actions recommendation-actions">
            <a class="action action-retailer" href="/cards/${encodeURIComponent(id)}/compare">Compare buying options</a>
            <a class="source" href="${escapeHtml(sourceUrl)}">Manufacturer specifications</a>
          </div>
        </div>
        <div class="hero-art" aria-hidden="true">${interfaceDrawing}</div>
      </article>

      <section class="savings" aria-labelledby="savings-heading">
        <div class="savings-header">
          <div>
            <h2 id="savings-heading">Store savings</h2>
            <p>${mode === 'fixture' ? 'Preview a store-level offer check.' : `Check offers at <strong>${escapeHtml(merchant)}</strong>.`}</p>
          </div>
          <div class="actions">
            <a class="action action-retailer" href="${escapeHtml(retailerUrl)}" data-event="retailer_click">Visit retailer</a>
            <button class="action action-check" id="check-offers" type="button" aria-controls="offer-results" disabled>Check store savings</button>
          </div>
        </div>
        <noscript><p class="status">Turn on JavaScript to check store offers.</p></noscript>
        <p class="status" id="check-status" role="status"></p>
        <div id="offer-results" aria-busy="false"></div>
      </section>
    </main>
  </div>
</body>
</html>`;
}

// Lists the cards when the catalog holds more than one.
export function renderIndex(cards: Card[], mode: SourceMode): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Recommendations | Product.ai</title>
  <meta name="description" content="Recording gear we recommend, each with a check for savings at the store that sells it.">
  ${themeColor}
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <div class="layout">
    <header class="masthead">
      ${wordmark}
      ${mode === 'fixture' ? '<span class="fixture-label">Example data</span>' : ''}
    </header>
    <main>
      <div class="index-intro">
        <h1 class="index-heading">Recommendations</h1>
        <p>Recording gear we would buy, each with a check for savings at the store that sells it.</p>
      </div>
      <ul class="card-list">
        ${cards.map((card) => `<li class="card-entry">
          <h2><a href="/cards/${encodeURIComponent(card.id)}">${escapeHtml(card.productName)}</a></h2>
          <p class="card-claim">${escapeHtml(card.claim)}</p>
          <p class="card-store">Check savings at ${escapeHtml(card.merchant)}</p>
        </li>`).join('')}
      </ul>
    </main>
  </div>
</body>
</html>`;
}

export function renderComparison(card: Card, mode: SourceMode, options: { automatic?: boolean } = {}): string {
  const product = escapeHtml(card.productName);
  const research = options.automatic ? `
      <section class="buying-research" aria-labelledby="buying-research-heading">
        <h2 id="buying-research-heading">Research buying options</h2>
        <p>Find listings and published retailer policies. Confirm the exact item, current stock, price and eligibility with the retailer.</p>
        ${mode === 'fixture' ? '<p><span class="fixture-label">Example data</span></p>' : ''}
        <noscript><p>Turn on JavaScript to research buying options.</p></noscript>
        <form id="automatic-comparison" data-card-id="${escapeHtml(card.id)}" data-mode="${mode}" hidden>
          <label>What matters to you?
            <textarea name="prompt" maxlength="600" rows="3" required${mode === 'live' ? ' aria-describedby="research-privacy"' : ''}>${escapeHtml(('Compare listings and alternatives for ' + card.productName + '.').slice(0, 600))}</textarea>
          </label>
          ${mode === 'live' ? '<p class="research-privacy muted" id="research-privacy">When AI is enabled, Claude receives the priorities you enter. Leave out personal details.</p>' : ''}
          <div class="research-actions">
            <label>US ZIP (optional)
              <input name="zip" type="text" inputmode="numeric" autocomplete="postal-code" pattern="[0-9]{5}" maxlength="5">
            </label>
            <button class="action action-check" type="submit">Find buying options</button>
          </div>
          <p class="research-status" role="status" aria-atomic="true"></p>
          <div class="research-results"></div>
        </form>
      </section>
      <h2>Compare your checkout quotes</h2>` : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Compare buying options for ${product} | Product.ai</title>
  ${themeColor}
  <link rel="stylesheet" href="/style.css">
  <script type="module" src="/compare.js"></script>
</head>
<body>
  <div class="layout">
    <header class="masthead">${wordmark}${mode === 'fixture' ? '<span class="fixture-label">Example data</span>' : ''}</header>
    <main class="comparison">
      <nav class="index-nav"><a class="index-link" href="/cards/${encodeURIComponent(card.id)}">Back to recommendation</a></nav>
      <h1>Compare buying options</h1>
      <h2>${product}</h2>
      ${research}
      <p>Enter checkout quotes for this exact configuration and condition. Include tax, shipping and required fees in each total. Your quotes stay in this tab.</p>
      <a class="source" href="${escapeHtml(card.retailerUrl)}" target="_blank" rel="noopener noreferrer" data-event="retailer_click">Check price at ${escapeHtml(card.merchant)} (opens in a new tab)</a>
      <noscript><p>Turn on JavaScript to compare quotes.</p></noscript>
      <form id="quote-comparison" data-card-id="${escapeHtml(card.id)}" hidden>
        <div class="quote-grid"></div>
        <button class="action action-retailer add-quote" type="button">Add a retailer</button>
        <label class="coverage"><input type="checkbox" name="protected"> Include extra protection</label>
        <button class="action action-check" type="submit">Compare quotes</button>
        <p class="quote-result" role="status"></p>
      </form>
      <template id="quote-row">
        <fieldset class="quote">
          <legend></legend>
          <label>Retailer or seller<input name="seller" autocomplete="off" maxlength="100"></label>
          <label>Checkout total (USD)<input name="base" type="text" inputmode="decimal" placeholder="0.00" title="A dollar amount such as 2,799.99"></label>
          <label class="plan-field" hidden>Extra protection, including tax (USD)<input name="plan" type="text" inputmode="decimal" placeholder="Unknown" title="The extra amount added at checkout"></label>
          <label>Offer status<select name="eligibility">
            <option value="pending">Needs confirmation</option>
            <option value="confirmed">Exact item, available at this price</option>
            <option value="unavailable">Unavailable by my deadline</option>
            <option value="different">Different configuration or condition</option>
            <option value="excluded">Price or match ineligible</option>
          </select></label>
        </fieldset>
      </template>
    </main>
  </div>
</body>
</html>`;
}

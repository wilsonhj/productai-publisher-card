import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveComparison, fixtureComparison } from '../src/comparison.ts';
import type { Card } from '../src/contract.ts';

const card: Card = {
  id: 'example', productName: 'Scarlett 2i2', claim: 'Example claim.',
  sourceUrl: 'https://example.org/product', retailerUrl: 'https://example.com/item', merchant: 'example.com',
};

function compareTitles(titles: string[], prompt: string) {
  const shopping = titles.map((title, index) => ({
    title, source: card.merchant, link: `https://example.com/item-${index}`, price: '$90',
  }));
  const compare = createLiveComparison('fixture-key', {
    fetch: async url => Response.json(String(url).endsWith('/shopping') ? { shopping } : { organic: [] }),
  });
  return compare(card, { prompt });
}

test('a compatibility statement leaves condition unknown and passes an exclusion of used listings', async () => {
  const titles = ['USB audio interface that can be used with Mac', 'Used USB audio interface for Mac'];
  const { options } = await compareTitles(titles, 'No preowned listings');
  assert.deepEqual(options.map(option => [option.title, option.condition]), [[titles[0], 'unspecified']]);
});

test('the shopper can exclude each name for a listed condition', async () => {
  for (const term of ['preowned', 'pre-owned', 'secondhand', 'second-hand', 'like-new', 'renewed', 'reconditioned']) {
    const title = `${term} USB audio interface`;
    const { options } = await compareTitles([title, 'Brand-new USB audio interface'], `Avoid ${term} options`);
    assert.deepEqual(options.map(option => option.condition), ['new'], term);
  }
});

test('condition-only requests filter provider and fixture listings, including listings with no condition', async () => {
  const titles = ['USB audio interface', 'Pre-owned USB audio interface', 'Renewed USB audio interface',
    'Open-box USB audio interface', 'USB audio interface (New)'];
  for (const [prompt, expected] of [
    ['Open-box only', ['open_box']], ['Only preowned options', ['used']], ['Refurbished listings only', ['refurbished']],
    ['New only', ['new']], ['Only used or refurbished', ['used', 'refurbished']],
    ['Used or renewed only', ['used', 'refurbished']], ['No used, open-box only', ['open_box']],
  ] as const) {
    const { options } = await compareTitles(titles, prompt);
    assert.deepEqual(options.map(option => option.condition), expected, prompt);
  }
  const examples = await fixtureComparison(card, { prompt: 'Open-box only' });
  assert.deepEqual(examples.options.map(option => option.condition), ['open_box']);
});

test('a manual for the interface is excluded and an interface supplied with its manual qualifies', async () => {
  const titles = ['Scarlett 2i2 USB Audio Interface User Manual PDF', 'User manual for Scarlett 2i2',
    'Scarlett Solo USB audio interface with user manual'];
  const { options } = await compareTitles(titles, 'Compare interfaces');
  assert.deepEqual(options.map(option => option.title), [titles[2]]);
});

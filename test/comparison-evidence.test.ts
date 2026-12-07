import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveComparison } from '../src/comparison.ts';
import type { Card } from '../src/contract.ts';

const card: Card = {
  id: 'test', productName: 'Focusrite Scarlett 2i2', claim: 'Example claim.',
  sourceUrl: 'https://example.net/manufacturer', retailerUrl: 'https://example.com/item', merchant: 'example.com',
};
const listing = {
  title: 'Open-box Scarlett Solo', source: 'Example Seller', price: '$90', link: 'https://example.org/solo',
};

async function retailerEvidence(organic: { title: string; snippet: string; link: string }[]) {
  const compare = createLiveComparison('test-only', {
    retailers: new Map([['example seller', 'example.org']]),
    fetch: async url => Response.json(String(url).endsWith('/shopping') ? { shopping: [listing] } : { organic }),
  });
  const result = await compare(card, { prompt: 'Compare open-box items and discounts.' });
  assert.equal(result.options[0]?.title, listing.title);
  return result.evidence.filter(row => row.merchant === 'example.org');
}

test('indexed item evidence respects the listing condition, even on a shared product URL', async () => {
  for (const link of ['https://example.org/refurbished-solo', listing.link]) {
    const evidence = await retailerEvidence([{ title: 'Refurbished Scarlett Solo', snippet: 'In stock.', link }]);
    for (const field of ['online_availability', 'condition']) {
      assert.equal(evidence.find(row => row.field === field)?.status, 'needs_confirmation', field);
    }
  }
  const link = 'https://example.org/open-box-solo';
  const evidence = await retailerEvidence([{ title: 'Open Box Scarlett Solo', snippet: 'Available to order.', link }]);
  for (const field of ['online_availability', 'condition']) {
    assert.equal(evidence.find(row => row.field === field)?.url, link, field);
  }
});

test('retailer discounts require an advertised offer on the item or promotion page', async () => {
  const item = { title: listing.title, link: listing.link, snippet: 'This item is excluded from coupon discounts.' };
  const promotion = { title: 'Discounts', link: 'https://example.org/promotions',
    snippet: 'Discounts are not available for this product. You cannot use a promo code.' };
  const evidence = await retailerEvidence([item, promotion]);
  assert.equal(evidence.find(row => row.field === 'deals')?.status, 'needs_confirmation');

  const advertised = await retailerEvidence([item, { ...promotion, snippet: 'Use a promo code on eligible purchases.' }]);
  assert.equal(advertised.find(row => row.field === 'deals')?.url, promotion.link);
});

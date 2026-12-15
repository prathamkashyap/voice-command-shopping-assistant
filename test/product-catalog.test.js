import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ProductCatalog } from '../public/js/product-catalog.js';
import { formatMoney } from '../public/js/i18n.js';

function validateCatalog(products) {
  assert.ok(Array.isArray(products) && products.length > 0, 'catalog must be a nonempty array');
  const ids = new Set();
  const names = new Set();
  const normalizedNames = new Set();
  for (const [index, product] of products.entries()) {
    const at = `products[${index}]`;
    assert.ok(product && typeof product === 'object', `${at}: expected a product`);
    assert.ok(Number.isSafeInteger(product.id) && product.id > 0 && !ids.has(product.id), `${at}.id: expected a unique positive integer`);
    ids.add(product.id);
    for (const field of ['name', 'category', 'brand', 'size']) {
      assert.ok(typeof product[field] === 'string' && product[field].trim() === product[field] && product[field], `${at}.${field}: expected a trimmed nonempty string`);
    }
    const normalized = product.name.toLowerCase();
    assert.ok(!normalizedNames.has(normalized), `${at}.name: duplicate product name`);
    names.add(product.name);
    normalizedNames.add(normalized);
    assert.ok(Number.isFinite(product.price) && product.price >= 0, `${at}.price: expected a nonnegative finite price`);
    if (product.regional !== undefined) {
      assert.ok(product.regional && typeof product.regional === 'object' && !Array.isArray(product.regional), `${at}.regional: expected an object`);
      for (const [regionCode, offer] of Object.entries(product.regional)) {
        assert.ok(offer && typeof offer === 'object', `${at}.regional.${regionCode}: expected an offer object`);
        assert.ok(typeof offer.currency === 'string' && offer.currency.trim() === offer.currency && offer.currency, `${at}.regional.${regionCode}.currency: expected nonempty string`);
        assert.ok(Number.isFinite(offer.price) && offer.price > 0, `${at}.regional.${regionCode}.price: expected positive finite price`);
        assert.ok(typeof offer.size === 'string' && offer.size.trim() === offer.size && offer.size, `${at}.regional.${regionCode}.size: expected nonempty string`);
        if (offer.brand !== undefined) {
          assert.ok(typeof offer.brand === 'string' && offer.brand.trim() === offer.brand && offer.brand, `${at}.regional.${regionCode}.brand: expected nonempty string`);
        }
      }
    }
    for (const field of ['keywords', 'substitutes']) {
      const values = product[field];
      assert.ok(Array.isArray(values) && values.every(value => typeof value === 'string' && value.trim() === value && value), `${at}.${field}: expected an array of nonempty strings`);
      assert.equal(new Set(values.map(value => value.toLowerCase())).size, values.length, `${at}.${field}: duplicate entry`);
    }
  }
  for (const [index, product] of products.entries()) {
    for (const name of product.substitutes) {
      assert.ok(name !== product.name && names.has(name), `products[${index}].substitutes: invalid reference "${name}"`);
    }
  }
}

describe('shipped product catalog', () => {
  const products = JSON.parse(readFileSync(new URL('../public/data/products.json', import.meta.url), 'utf8'));

  it('validates the complete dataset used by the browser', () => {
    validateCatalog(products);
  });

  it('identifies a malformed price and an unresolved substitute by field and row', () => {
    assert.throws(() => validateCatalog([{ ...products[0], price: -1 }]), /products\[0\]\.price/);
    assert.throws(() => validateCatalog([{ ...products[0], substitutes: ['Unknown'] }]), /products\[0\]\.substitutes: invalid reference "Unknown"/);
  });

  it('matches Hinglish aliases cleanly without false positives on ambiguous queries', () => {
    const catalog = new ProductCatalog();
    catalog.products = products;

    assert.equal(catalog.findBestMatch('doodh')?.name, 'Milk');
    assert.equal(catalog.findBestMatch('aam')?.name, 'Mangoes');
    assert.equal(catalog.findBestMatch('nariyal paani')?.name, 'Coconut Water');
    assert.equal(catalog.findBestMatch('machli')?.name, 'Fish');
    assert.equal(catalog.findBestMatch('manjan')?.name, 'Toothpaste');

    assert.equal(catalog.findBestMatch('seb')?.name, 'Apples');
    assert.equal(catalog.findBestMatch('headphones'), null);
    assert.equal(catalog.findBestMatch('zzz'), null);
  });

  it('resolves regional offers and preserves sample USD fallback for unlocalized items/regions', () => {
    const catalog = new ProductCatalog();
    catalog.products = products;

    const eggs = catalog.findBestMatch('Eggs');
    const usEggs = catalog.getRegionalOffer(eggs, 'US');
    assert.equal(usEggs.isSampleUsdFallback, true);
    assert.equal(usEggs.currency, 'USD');
    assert.equal(usEggs.size, '12 pcs');

    const inEggs = catalog.getRegionalOffer(eggs, 'IN');
    assert.equal(inEggs.isSampleUsdFallback, false);
    assert.equal(inEggs.currency, 'INR');
    assert.equal(inEggs.price, 48);
    assert.equal(inEggs.size, '6 pcs');

    const gbEggs = catalog.getRegionalOffer(eggs, 'GB');
    assert.equal(gbEggs.isSampleUsdFallback, false);
    assert.equal(gbEggs.currency, 'GBP');
    assert.equal(gbEggs.size, '6 pcs');

    const jpEggs = catalog.getRegionalOffer(eggs, 'JP');
    assert.equal(jpEggs.isSampleUsdFallback, false);
    assert.equal(jpEggs.currency, 'JPY');
    assert.equal(jpEggs.size, '10 pcs');

    const frEggs = catalog.getRegionalOffer(eggs, 'FR');
    assert.equal(frEggs.isSampleUsdFallback, true);
    assert.equal(frEggs.currency, 'USD');
    assert.equal(frEggs.size, '12 pcs');

    const summaryIn = catalog.getCatalogPricingSummary('IN');
    assert.equal(summaryIn.region, 'IN');
    assert.equal(summaryIn.total, products.length);
    assert.ok(summaryIn.regionalCount > 0 && summaryIn.fallbackCount > 0);
    assert.equal(summaryIn.mode, 'mixed');
  });
});

describe('ProductCatalog', () => {
  let catalog;

  beforeEach(() => {
    catalog = new ProductCatalog();
    catalog.products = [
      { id: 1, name: 'Milk', category: 'Dairy', brand: 'Amul', size: '1L', price: 3.49, keywords: ['milk', 'dairy'], substitutes: ['Almond Milk'] },
      { id: 2, name: 'Almond Milk', category: 'Dairy', brand: 'Silk', size: '1L', price: 4.99, keywords: ['almond milk', 'organic'], substitutes: ['Milk'] },
      { id: 3, name: 'Apples', category: 'Produce', brand: 'Local', size: '1kg', price: 2.99, keywords: ['apples', 'fruit'], substitutes: ['Pears'] },
      { id: 4, name: 'Organic Apples', category: 'Produce', brand: 'Organic India', size: '1kg', price: 4.99, keywords: ['organic apples', 'fruit'], substitutes: ['Apples'] },
      { id: 5, name: 'Bread', category: 'Bakery', brand: 'Britannia', size: '400g', price: 2.49, keywords: ['bread'], substitutes: [] }
    ];
  });

  it('finds exact matches before fuzzy matches', () => {
    assert.equal(catalog.findBestMatch('milk').name, 'Milk');
    assert.equal(catalog.findBestMatch('apples').name, 'Apples');
  });

  it('matches keywords and returns null-safe best match', () => {
    assert.equal(catalog.findBestMatch('dairy').name, 'Milk');
    assert.equal(catalog.findBestMatch('zzz'), null);
  });

  it('filters search by query, brand, category, price, and organic', () => {
    const results = catalog.search({ query: 'apples', isOrganic: true, maxPrice: 5 });
    assert.deepEqual(results.map(p => p.name), ['Organic Apples']);

    const dairy = catalog.search({ category: 'Dairy', brand: 'silk' });
    assert.deepEqual(dairy.map(p => p.name), ['Almond Milk']);
  });

  it('returns substitutes and seasonal products that exist', () => {
    assert.deepEqual(catalog.getSubstitutes('Milk').map(p => p.name), ['Almond Milk']);
    const seasonal = catalog.getSeasonal(1);
    assert.ok(seasonal.length > 0);
    assert.ok(seasonal.every(p => catalog.products.includes(p)));
  });

  it('parses imperial and pack measures and estimates regional item prices accurately', () => {
    assert.equal(catalog.parseMeasure('1 lb')?.dim, 'mass');
    assert.equal(catalog.parseMeasure('16 oz')?.dim, 'mass');
    assert.equal(catalog.parseMeasure('1 gal')?.dim, 'vol');
    assert.equal(catalog.parseMeasure('6 pcs')?.dim, 'count');
    assert.equal(catalog.parseMeasure('2 packs')?.dim, 'count');

    const milk = {
      id: 1,
      name: 'Milk',
      category: 'Dairy',
      brand: 'Organic Valley',
      size: '1L',
      price: 3.49,
      regional: {
        IN: { currency: 'INR', price: 66, size: '1L', brand: 'Amul' },
      },
    };
    catalog.setRegion('IN');
    const inOffer = catalog.getRegionalOffer(milk, 'IN');
    assert.equal(catalog.getDefaultSize(milk), '1L');
    assert.equal(catalog.getEffectiveBrand(milk), 'Amul');
    const est = catalog.estimateItemPrice({ name: 'Milk', quantity: 2, unit: '1L' }, milk);
    assert.ok(Math.abs(est - inOffer.priceUsd * 2) < 0.02);

    const eggs = {
      id: 6,
      name: 'Eggs',
      category: 'Dairy',
      brand: 'Local',
      size: '12 pcs',
      price: 3.99,
      regional: {
        IN: { currency: 'INR', price: 48, size: '6 pcs', brand: 'Farm Fresh' },
      },
    };
    const milkUsd = catalog.estimateItemPrice({ name: 'Milk', quantity: 1, unit: '1L' }, milk);
    const eggsUsd = catalog.estimateItemPrice({ name: 'Eggs', quantity: 1, unit: '6 pcs' }, eggs);
    assert.equal(formatMoney(milkUsd + eggsUsd, 'INR'), '₹114.00');
  });
});

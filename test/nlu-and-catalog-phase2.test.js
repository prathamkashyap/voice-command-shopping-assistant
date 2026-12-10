import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CommandParser } from '../public/js/command-parser.js';
import { ProductCatalog } from '../public/js/product-catalog.js';
import { RecommendationEngine } from '../public/js/recommendation-engine.js';

describe('Phase 2 NLU, Department Inference & Recommendations', () => {
  it('corrects phonetic speech mishearings and Hinglish grocery commands', () => {
    const parser = new CommandParser();

    const phonetic = parser.parseIntent('at 2 hotels of doodh');
    assert.equal(phonetic.action, 'add');
    assert.deepEqual(phonetic.items, [{ item: 'milk', quantity: 2, unit: 'bottles' }]);

    const hinglishAdd = parser.parseIntent('2 pockets atta jodo');
    assert.equal(hinglishAdd.action, 'add');
    assert.deepEqual(hinglishAdd.items, [{ item: 'wheat flour', quantity: 2, unit: 'packets' }]);

    const hinglishRemove = parser.parseIntent('roti hatao');
    assert.equal(hinglishRemove.action, 'remove');
    assert.deepEqual(hinglishRemove.items, [{ item: 'bread', quantity: 1, unit: null }]);

    const inrSearch = parser.parseIntent('find apples under ₹50');
    assert.equal(inrSearch.action, 'search');
    assert.equal(inrSearch.searchFilters.query, 'apples');
    assert.equal(inrSearch.searchFilters.maxPrice, 50);
  });

  it('infers grocery departments for custom items and guards empty lookups', () => {
    const catalog = new ProductCatalog();
    catalog.products = [{ id: 1, name: 'Milk', category: 'Dairy', keywords: ['milk'], substitutes: [] }];

    assert.equal(catalog.findBestMatch('   '), null);
    assert.equal(catalog.inferCategory('Fresh Paneer'), 'Dairy');
    assert.equal(catalog.inferCategory('Basmati Rice'), 'Pantry');
    assert.equal(catalog.inferCategory('Herbal Toothpaste'), 'Personal Care');
    assert.equal(catalog.inferCategory('Mystery Gadget'), 'Other');
  });

  it('recovers from malformed recommendation history and deduplicates suggestions', () => {
    global.localStorage = {
      getItem: () => '{"corrupt": true}',
      setItem: () => {},
    };
    const list = { getAll: () => [] };
    const catalog = {
      products: [{ id: 1, name: 'Apples', category: 'Produce', price: 2.99 }],
      getById: (id) => (id === 1 ? { id: 1, name: 'Apples', category: 'Produce', price: 2.99 } : null),
      findBestMatch: () => null,
      getSeasonal: () => [{ id: 1, name: 'Apples', category: 'Produce', price: 2.99 }],
      getSubstitutes: () => [],
    };
    const engine = new RecommendationEngine(list, catalog);
    engine.recordPurchase([{ name: 'Apples', category: 'Produce', productId: 1 }]);

    const suggestions = engine.getSuggestions();
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0].reason, 'Purchased Apples once recently — reorder?');
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandParser } from '../public/js/command-parser.js';
import { ProductCatalog } from '../public/js/product-catalog.js';
import { RecommendationEngine } from '../public/js/recommendation-engine.js';

describe('Phase 2 & Stage 7 NLU, Department Inference & Recommendations', () => {
  it('keeps public/js/command-parser.js and functions/command-parser.mjs byte-for-byte synchronized', () => {
    const clientParser = readFileSync(new URL('../public/js/command-parser.js', import.meta.url), 'utf8');
    const fnParser = readFileSync(new URL('../functions/command-parser.mjs', import.meta.url), 'utf8');
    assert.equal(clientParser, fnParser);
  });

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

  it('parses Devanagari digits, Hindi vocabulary, and Hinglish suffix verbs', () => {
    const parser = new CommandParser();

    const devanagariAdd = parser.parseIntent('२ दूध जोड़ो');
    assert.equal(devanagariAdd.action, 'add');
    assert.deepEqual(devanagariAdd.items, [{ item: 'milk', quantity: 2, unit: null }]);

    const devanagariUnit = parser.parseIntent('३ किलो सेब जोड़ो');
    assert.equal(devanagariUnit.action, 'add');
    assert.deepEqual(devanagariUnit.items, [{ item: 'apples', quantity: 3, unit: 'kg' }]);

    const devanagariRemove = parser.parseIntent('रोटी हटाओ');
    assert.equal(devanagariRemove.action, 'remove');
    assert.deepEqual(devanagariRemove.items, [{ item: 'bread', quantity: 1, unit: null }]);

    const hinglishSuffixAdd = parser.parseIntent('2 kilo seb daal do');
    assert.equal(hinglishSuffixAdd.action, 'add');
    assert.deepEqual(hinglishSuffixAdd.items, [{ item: 'apples', quantity: 2, unit: 'kg' }]);

    const hinglishSuffixRemove = parser.parseIntent('tamatar nikal do');
    assert.equal(hinglishSuffixRemove.action, 'remove');
    assert.deepEqual(hinglishSuffixRemove.items, [{ item: 'tomatoes', quantity: 1, unit: null }]);

    const hinglishModify = parser.parseIntent('doodh ko 3 kar do');
    assert.equal(hinglishModify.action, 'modify');
    assert.deepEqual(hinglishModify.items, [{ item: 'milk', quantity: 3, unit: null }]);

    const hinglishSearch = parser.parseIntent('100 se kam seb dikha do');
    assert.equal(hinglishSearch.action, 'search');
    assert.equal(hinglishSearch.searchFilters.query, 'apples');
    assert.equal(hinglishSearch.searchFilters.maxPrice, 100);
  });

  it('handles "aur" contextually and preserves unknown words without destructive normalization', () => {
    const parser = new CommandParser();

    const multi = parser.parseIntent('doodh aur seb add karo');
    assert.equal(multi.action, 'multi');
    assert.deepEqual(multi.items, [
      { item: 'milk', quantity: 1, unit: null },
      { item: 'apples', quantity: 1, unit: null },
    ]);

    const unknownDevanagari = parser.parseIntent('खिलौना जोड़ो');
    assert.equal(unknownDevanagari.action, 'add');
    assert.equal(unknownDevanagari.items[0].item, 'खिलौना');

    const unknownEnglish = parser.parseIntent('add 2 dragonfruit');
    assert.equal(unknownEnglish.action, 'add');
    assert.deepEqual(unknownEnglish.items, [{ item: 'dragonfruit', quantity: 2, unit: null }]);
  });

  it('infers grocery departments for English and Hinglish custom items and guards empty lookups', () => {
    const catalog = new ProductCatalog();
    catalog.products = [{ id: 1, name: 'Milk', category: 'Dairy', keywords: ['milk'], substitutes: [] }];

    assert.equal(catalog.findBestMatch('   '), null);
    assert.equal(catalog.inferCategory('Fresh Paneer'), 'Dairy');
    assert.equal(catalog.inferCategory('Basmati Rice'), 'Pantry');
    assert.equal(catalog.inferCategory('Herbal Toothpaste'), 'Personal Care');
    assert.equal(catalog.inferCategory('Kesar Aam'), 'Produce');
    assert.equal(catalog.inferCategory('Rohu Machli'), 'Meat');
    assert.equal(catalog.inferCategory('Nariyal Paani'), 'Beverages');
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

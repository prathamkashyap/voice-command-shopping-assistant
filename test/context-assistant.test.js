import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RecommendationEngine } from '../public/js/recommendation-engine.js';
import { ProductCatalog } from '../public/js/product-catalog.js';
import { App } from '../public/js/app.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PRODUCTS = JSON.parse(
  fs.readFileSync(path.resolve('public/data/products.json'), 'utf8')
);

function createMockLocalStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
}

function createCatalog() {
  const catalog = new ProductCatalog();
  catalog.products = JSON.parse(JSON.stringify(PRODUCTS));
  return catalog;
}

function createList(initialItems = []) {
  const items = [...initialItems];
  return {
    getAll: () => items,
    add: (item) => {
      items.push(item);
      return true;
    },
    findByName: (name) => items.find(i => i.name.toLowerCase() === String(name).toLowerCase()),
  };
}

describe('Stage 8 — Context-Aware Shopping Assistant', () => {
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    globalThis.localStorage = createMockLocalStorage();
  });

  afterEach(() => {
    globalThis.localStorage = originalStorage;
  });

  it('combines replenishment, co-occurrence, history, and deal signals deterministically and excludes list items', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const bread = catalog.findBestMatch('Bread');
    const eggs = catalog.findBestMatch('Eggs');
    const milk = catalog.findBestMatch('Milk');

    // Current list already has Bread (so Bread must NOT be recommended as an add)
    const list = createList([
      { id: '1', name: bread.name, productId: bread.id, quantity: 1, unit: bread.size, completed: false }
    ]);
    const engine = new RecommendationEngine(list, catalog);

    // Record 4 trips buying Bread + Eggs together, and Milk every 5 days (now 8 days overdue)
    engine.recordPurchase([
      { id: 'h1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 23 * MS_PER_DAY, basketId: 'b1' },
      { id: 'h2', name: bread.name, productId: bread.id, quantity: 1, timestamp: now - 23 * MS_PER_DAY, basketId: 'b1' },
      { id: 'h3', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 23 * MS_PER_DAY, basketId: 'b1' },

      { id: 'h4', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 18 * MS_PER_DAY, basketId: 'b2' },
      { id: 'h5', name: bread.name, productId: bread.id, quantity: 1, timestamp: now - 18 * MS_PER_DAY, basketId: 'b2' },
      { id: 'h6', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 18 * MS_PER_DAY, basketId: 'b2' },

      { id: 'h7', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 13 * MS_PER_DAY, basketId: 'b3' },
      { id: 'h8', name: bread.name, productId: bread.id, quantity: 1, timestamp: now - 13 * MS_PER_DAY, basketId: 'b3' },
      { id: 'h9', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 13 * MS_PER_DAY, basketId: 'b3' },

      { id: 'h10', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 8 * MS_PER_DAY, basketId: 'b4' },
    ]);

    const recs = engine.getContextualRecommendations({ now, limit: 4 });
    assert.ok(recs.length > 0);
    assert.equal(recs.some(r => r.product.name === 'Bread' && r.actionType === 'add'), false);

    const milkRec = recs.find(r => r.product.name === 'Milk');
    assert.ok(milkRec, 'Milk should be recommended');
    assert.ok(milkRec.signals.includes('replenishment'));
    assert.ok(milkRec.signals.includes('history'));
    assert.ok(milkRec.signals.includes('deal'));

    const eggsRec = recs.find(r => r.product.name === 'Eggs');
    assert.ok(eggsRec, 'Eggs should be recommended via co-occurrence with Bread');
    assert.ok(eggsRec.signals.includes('cooccurrence'));

    // Backward compatibility: getSuggestions() still works
    const legacy = engine.getSuggestions({ now });
    assert.ok(Array.isArray(legacy) && legacy.length > 0);
  });

  it('respects snoozed and dismissed replenishment reminders and dismissSuggestion()', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const milk = catalog.findBestMatch('Milk');
    const list = createList([]);
    const engine = new RecommendationEngine(list, catalog);

    engine.recordPurchase([
      { id: 'm1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'm2', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'm3', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'm4', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' },
    ]);

    const milkKey = engine.getProductIdentity({ productId: milk.id, name: milk.name });
    let recs = engine.getContextualRecommendations({ now, limit: 6 });
    assert.ok(recs.some(r => r.product.name === 'Milk'));

    // Snoozing Milk reminder suppresses Milk from contextual recommendations
    engine.snoozeReminder(milkKey, { days: 3, now });
    recs = engine.getContextualRecommendations({ now, limit: 6 });
    assert.equal(recs.some(r => r.product.name === 'Milk'), false);

    // Clear reminder state, then test dismissSuggestion()
    engine.clearReminderState(milkKey);
    recs = engine.getContextualRecommendations({ now, limit: 6 });
    assert.ok(recs.some(r => r.product.name === 'Milk'));

    engine.dismissSuggestion('Milk');
    recs = engine.getContextualRecommendations({ now, limit: 6 });
    assert.equal(recs.some(r => r.product.name === 'Milk'), false);
    assert.equal(list.getAll().length, 0);
  });

  it('prioritizes budget swaps when over budget and never treats unpriced products as free', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    // Mark seasonal Oranges as unpriced to verify it is flagged 'unpriced' (never treated as free)
    const orangesProduct = catalog.products.find(p => p.name === 'Oranges');
    assert.ok(orangesProduct, 'Oranges should exist in catalog');
    orangesProduct.price = null;

    const organicApples = catalog.findBestMatch('Organic Apples');
    const list = createList([
      { id: '1', name: organicApples.name, productId: organicApples.id, quantity: 1, unit: organicApples.size, completed: false },
      { id: '2', name: 'Mystery Saffron', quantity: 1, unit: 'pack', completed: false }
    ]);
    const engine = new RecommendationEngine(list, catalog);
    // Cap below Organic Apples price ($4.99) so list is over_budget
    engine.setBudgetCap(3.0, 'USD', { now });

    const recs = engine.getContextualRecommendations({ now, limit: 6 });
    const swapRec = recs.find(r => r.actionType === 'swap');
    assert.ok(swapRec, 'Over-budget list should surface a cheaper swap');
    assert.equal(recs[0].actionType, 'swap');
    assert.ok(swapRec.signals.includes('budget_swap'));

    const orangesRec = recs.find(r => r.product.name === 'Oranges');
    assert.ok(orangesRec, 'Unpriced seasonal Oranges should be included in recommendations');
    assert.equal(orangesRec.budgetFit, 'unpriced');

    const briefing = engine.getAssistantBriefing({ now, lang: 'en-US', currency: 'USD' });
    assert.match(briefing.summaryText, /Over budget/i);
    assert.equal(briefing.budgetSummary.unpricedItemCount, 1);
  });

  it('generates localized explanations and briefings across EN, HI, TE, and TA', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const milk = catalog.findBestMatch('Milk');
    const list = createList([]);
    const engine = new RecommendationEngine(list, catalog);

    engine.recordPurchase([
      { id: 'm1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'm2', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'm3', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'm4', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' },
    ]);

    for (const lang of ['en-US', 'hi-IN', 'te-IN', 'ta-IN']) {
      const exp = engine.explainRecommendation('Milk', { now, lang, currency: 'INR' });
      assert.equal(exp.found, true);
      assert.ok(exp.message.includes('Milk'));

      const briefing = engine.getAssistantBriefing({ now, lang, currency: 'INR' });
      assert.ok(briefing.summaryText.length > 10);
      assert.ok(briefing.recommendations.length > 0);
    }

    const unknownExp = engine.explainRecommendation('Unicorn Dust', { now, lang: 'en-US' });
    assert.equal(unknownExp.found, false);
  });

  it('routes English and Hinglish contextual meta-commands without mutating the shopping list', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const milk = catalog.findBestMatch('Milk');
    const list = createList([]);
    const engine = new RecommendationEngine(list, catalog);

    engine.recordPurchase([
      { id: 'm1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'm2', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'm3', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'm4', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' },
    ]);

    const spoken = [];
    const toasts = [];
    const fakeApp = {
      shoppingList: list,
      recommendationEngine: engine,
      ui: {
        currentLanguage: 'en-US',
        currentCurrency: 'USD',
        formatPrice: (usd) => `$${Number(usd).toFixed(2)}`,
        showToast: (msg, type) => toasts.push({ msg, type }),
        renderSuggestions: () => {},
      },
      speak: (msg) => spoken.push(msg),
    };

    assert.equal(App.prototype.handleMetaCommand.call(fakeApp, 'what should I buy?'), true);
    assert.equal(App.prototype.handleMetaCommand.call(fakeApp, 'kya lena chahiye?'), true);
    assert.equal(App.prototype.handleMetaCommand.call(fakeApp, 'why did you recommend milk?'), true);
    assert.equal(App.prototype.handleMetaCommand.call(fakeApp, 'milk kyun suggest kiya?'), true);
    assert.equal(spoken.length, 4);
    assert.equal(toasts.length, 4);
    assert.equal(list.getAll().length, 0);
  });
});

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

function createList(initialItems = [], { failOnName = null } = {}) {
  const items = [...initialItems];
  return {
    getAll: () => items,
    add: (item) => {
      if (failOnName && item.name.toLowerCase() === failOnName.toLowerCase()) {
        return false;
      }
      items.push(item);
      return true;
    },
    findByName: (name) => items.find(i => i.name.toLowerCase() === String(name).toLowerCase()),
  };
}

describe('Stage 9 — Weekly Shopping Plan & Approval Workflow', () => {
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    globalThis.localStorage = createMockLocalStorage();
  });

  afterEach(() => {
    globalThis.localStorage = originalStorage;
  });

  it('generates a deterministic 7-day non-mutating draft combining replenishment, frequency, and co-occurrence', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const milk = catalog.findBestMatch('Milk');
    const bread = catalog.findBestMatch('Bread');
    const eggs = catalog.findBestMatch('Eggs');

    const list = createList([
      { id: 'cur-1', name: bread.name, productId: bread.id, quantity: 1, unit: bread.size, completed: false }
    ]);
    const engine = new RecommendationEngine(list, catalog);

    engine.recordPurchase([
      { id: 'h1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'h2', name: bread.name, productId: bread.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'h3', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'h4', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'h5', name: bread.name, productId: bread.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'h6', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'h7', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'h8', name: bread.name, productId: bread.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'h9', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'h10', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' }
    ]);

    const plan = engine.generateWeeklyPlan({ now, horizonDays: 7 });
    assert.ok(plan);
    assert.equal(plan.horizonDays, 7);
    assert.equal(list.getAll().length, 1, 'Generating a draft must not mutate the shopping list');
    assert.equal(plan.items.some(i => i.name === bread.name), false, 'Already-on-list items should be excluded');
    assert.ok(plan.items.some(i => i.name === milk.name && i.signals.includes('replenishment')));
    assert.ok(plan.items.some(i => i.name === eggs.name && i.signals.includes('cooccurrence')));
    assert.ok(plan.planEstimatedTotalUsd > 0);
    assert.ok(plan.existingListEstimatedTotalUsd > 0);
    assert.equal(
      plan.projectedListTotalUsd,
      Number((plan.existingListEstimatedTotalUsd + plan.planEstimatedTotalUsd).toFixed(2))
    );
  });

  it('validates quantities (preserving fractional >= 1) and recalculates all derived totals on edits', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const milk = catalog.findBestMatch('Milk');
    const list = createList([]);
    const engine = new RecommendationEngine(list, catalog);

    engine.recordPurchase([
      { id: 'm1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'm2', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'm3', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'm4', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' }
    ]);

    engine.setBudgetCap(25, 'USD', { now });
    const plan = engine.generateWeeklyPlan({ now });
    const milkItem = plan.items.find(i => i.name === milk.name);
    assert.ok(milkItem);

    // Fractional quantity >= 1 is preserved without silent rounding
    const updatedFractional = engine.updateWeeklyPlanItem(milkItem.id, { quantity: 1.5 });
    const updatedMilk = updatedFractional.items.find(i => i.id === milkItem.id);
    assert.equal(updatedMilk.quantity, 1.5);
    assert.equal(updatedMilk.estimatedTotalUsd, Number((milk.price * 1.5).toFixed(2)));

    // Invalid quantities are rejected
    for (const badQty of [0, -1, 0.5, Number.NaN, Infinity]) {
      assert.throws(() => engine.updateWeeklyPlanItem(milkItem.id, { quantity: badQty }));
    }

    // Unchecking recalculates planEstimatedTotalUsd and projectedListTotalUsd
    const beforeTotal = updatedFractional.planEstimatedTotalUsd;
    const afterUncheck = engine.updateWeeklyPlanItem(milkItem.id, { included: false });
    assert.ok(afterUncheck.planEstimatedTotalUsd < beforeTotal);
    assert.equal(afterUncheck.projectedListTotalUsd, Number((afterUncheck.existingListEstimatedTotalUsd + afterUncheck.planEstimatedTotalUsd).toFixed(2)));

    // Removing item removes it from draft
    const afterRemove = engine.updateWeeklyPlanItem(milkItem.id, { remove: true });
    assert.equal(afterRemove.items.some(i => i.id === milkItem.id), false);
  });

  it('discloses unpriced items without treating them as $0 and enforces dimension-compatible swaps', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const sensodyne = catalog.findBestMatch('Sensodyne');
    const oranges = catalog.products.find(p => p.name === 'Oranges');
    assert.ok(sensodyne && oranges);
    oranges.price = null;

    const list = createList([]);
    const engine = new RecommendationEngine(list, catalog);
    engine.recordPurchase([
      { id: 'a1', name: sensodyne.name, productId: sensodyne.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'a2', name: sensodyne.name, productId: sensodyne.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'a3', name: sensodyne.name, productId: sensodyne.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'a4', name: sensodyne.name, productId: sensodyne.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' }
    ]);

    const plan = engine.generateWeeklyPlan({ now });
    const orangesItem = plan.items.find(i => i.name === 'Oranges');
    assert.ok(orangesItem, 'Unpriced seasonal Oranges should appear in plan');
    assert.equal(orangesItem.estimatedTotalUsd, null);
    assert.ok(plan.unpricedItemCount >= 1);
    assert.ok(plan.unpricedItemNames.includes('Oranges'));

    const sensodyneItem = plan.items.find(i => i.name === sensodyne.name);
    assert.ok(sensodyneItem);
    assert.ok(sensodyneItem.swapOptions.length > 0, 'Sensodyne should have a compatible cheaper swap');

    // Incompatible unit dimension swap (e.g. Milk 1L for Sensodyne 100g) must throw
    const milk = catalog.findBestMatch('Milk');
    assert.throws(() => engine.swapWeeklyPlanItem(sensodyneItem.id, milk.id));

    // Valid compatible swap succeeds and updates totals
    const swapped = engine.swapWeeklyPlanItem(sensodyneItem.id, sensodyneItem.swapOptions[0].productId);
    const replaced = swapped.items.find(i => i.id === sensodyneItem.id);
    assert.equal(replaced.name, sensodyneItem.swapOptions[0].name);
    assert.ok(swapped.planEstimatedTotalUsd < plan.planEstimatedTotalUsd);
  });

  it('detects stale drafts, skips duplicates, and handles partial approval failures atomically', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const milk = catalog.findBestMatch('Milk');
    const eggs = catalog.findBestMatch('Eggs');

    const list = createList([], { failOnName: eggs.name });
    const engine = new RecommendationEngine(list, catalog);

    engine.recordPurchase([
      { id: 'h1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'h2', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'h3', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'h4', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'h5', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'h6', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'h7', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' },
      { id: 'h8', name: eggs.name, productId: eggs.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' }
    ]);

    const plan = engine.generateWeeklyPlan({ now });
    assert.equal(plan.isStale, false);

    // Mutate list externally to trigger stale state
    const bread = catalog.findBestMatch('Bread');
    list.add({ id: 'ext-1', name: bread.name, productId: bread.id, quantity: 1, unit: bread.size, completed: false });
    const refreshed = engine.refreshWeeklyPlanDerivedTotals();
    assert.equal(refreshed.isStale, true);

    // Approve: Milk succeeds, Eggs fails
    const result = engine.approveWeeklyPlan({ now });
    assert.equal(result.approved, false);
    assert.equal(result.partial, true);
    assert.equal(result.wasStale, true);
    assert.ok(result.addedItems.some(i => i.name === milk.name));
    assert.ok(result.failedItems.some(f => f.item.name === eggs.name));
    assert.ok(result.remainingPlan);
    assert.equal(result.remainingPlan.items.some(i => i.name === milk.name), false);
    assert.equal(result.remainingPlan.items.some(i => i.name === eggs.name), true);

    // Reminder state should be marked added for Milk, NOT for failed Eggs
    const milkKey = engine.getProductIdentity({ productId: milk.id, name: milk.name });
    const eggsKey = engine.getProductIdentity({ productId: eggs.id, name: eggs.name });
    assert.equal(engine.reminderState.get(milkKey)?.status, 'added');
    assert.equal(engine.reminderState.get(eggsKey), undefined);
  });

  it('respects snoozed/dismissed reminders and routes English/Hinglish/Hindi weekly plan commands', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const catalog = createCatalog();
    const milk = catalog.findBestMatch('Milk');
    const list = createList([]);
    const engine = new RecommendationEngine(list, catalog);

    engine.recordPurchase([
      { id: 'm1', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 20 * MS_PER_DAY, basketId: 'b1' },
      { id: 'm2', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 15 * MS_PER_DAY, basketId: 'b2' },
      { id: 'm3', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 10 * MS_PER_DAY, basketId: 'b3' },
      { id: 'm4', name: milk.name, productId: milk.id, quantity: 1, timestamp: now - 7 * MS_PER_DAY, basketId: 'b4' }
    ]);

    const milkKey = engine.getProductIdentity({ productId: milk.id, name: milk.name });
    engine.snoozeReminder(milkKey, { days: 3, now });
    const snoozedPlan = engine.generateWeeklyPlan({ now });
    assert.equal(snoozedPlan.items.some(i => i.name === milk.name), false);

    engine.clearReminderState(milkKey);
    const toasts = [];
    const fakeApp = {
      shoppingList: list,
      recommendationEngine: engine,
      ui: {
        currentLanguage: 'en-US',
        currentCurrency: 'USD',
        formatPrice: (usd) => `$${Number(usd).toFixed(2)}`,
        showToast: (msg, type) => toasts.push({ msg, type }),
        render: () => {},
        renderWeeklyPlan: () => {},
      },
      speak: () => {},
      generateWeeklyPlan: App.prototype.generateWeeklyPlan,
      approveWeeklyPlan: App.prototype.approveWeeklyPlan,
      dismissWeeklyPlan: App.prototype.dismissWeeklyPlan,
    };

    assert.equal(App.prototype.handleMetaCommand.call(fakeApp, 'hafte ka plan dikhao'), true);
    assert.ok(engine.getWeeklyPlan());
    assert.equal(list.getAll().length, 0);

    assert.equal(App.prototype.handleMetaCommand.call(fakeApp, 'weekly plan approve karo'), true);
    assert.equal(engine.getWeeklyPlan(), null);
    assert.ok(list.getAll().length > 0);
  });
});

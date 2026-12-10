import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { RecommendationEngine, normalizeHistoryEntry } from '../public/js/recommendation-engine.js';
import { SyncManager } from '../public/js/sync-manager.js';

describe('RecommendationEngine', () => {
  let storage;
  let engine;
  let catalog;

  beforeEach(() => {
    storage = {};
    global.localStorage = {
      getItem: key => storage[key] ?? null,
      setItem: (key, value) => { storage[key] = String(value); },
      removeItem: key => { delete storage[key]; }
    };

    const shoppingList = {
      getAll: () => [{ id: '1', name: 'Bread', category: 'Bakery', quantity: 1, unit: 'loaf' }]
    };
    catalog = {
      products: [
        { id: 1, name: 'Milk', category: 'Dairy', size: '1L', price: 3.49, keywords: ['milk'] },
        { id: 2, name: 'Almond Milk', category: 'Dairy', size: '1L', price: 4.99, keywords: ['almond milk'] }
      ],
      getById(id) { return this.products.find(p => p.id === id) || null; },
      findBestMatch(name) { return this.products.find(p => p.name.toLowerCase() === String(name).toLowerCase()) || null; },
      getSeasonal() { return []; },
      getSubstitutes() { return []; },
      estimateItemPrice(item, product = null) {
        const matched = product || this.getById(item.productId) || this.findBestMatch(item.name);
        if (!matched) return null;
        return Number((matched.price * (item.quantity || 1)).toFixed(2));
      }
    };

    engine = new RecommendationEngine(shoppingList, catalog);
  });

  it('suggests frequently purchased items across distinct baskets that are not already on the list', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = Date.now();
    engine.recordCompletion({ id: 'm1', name: 'Milk', category: 'Dairy', productId: 1, basketId: 'b1', timestamp: now - 14 * dayMs });
    engine.recordCompletion({ id: 'm2', name: 'Milk', category: 'Dairy', productId: 1, basketId: 'b2', timestamp: now - 7 * dayMs });
    engine.recordCompletion({ id: 'm3', name: 'Milk', category: 'Dairy', productId: 1, basketId: 'b3', timestamp: now - 1 * dayMs });

    const suggestions = engine.getSuggestions({ now });
    const milk = suggestions.find(s => s.product?.name === 'Milk');

    assert.ok(milk);
    assert.equal(milk.type, 'history');
    assert.ok(milk.reason.includes('Milk'));
    assert.equal(milk.metadata.purchaseOccasions, 3);
    assert.equal(milk.metadata.confidence, 'medium');
  });

  it('does not suggest items already on the shopping list', () => {
    engine.recordPurchase([{ name: 'Bread', category: 'Bakery' }]);
    const names = engine.getSuggestions().map(s => s.product?.name);
    assert.ok(!names.includes('Bread'));
  });

  it('persists only the most recent history entries', () => {
    for (let i = 0; i < 55; i += 1) {
      engine.recordPurchase([{ name: `Item ${i}`, category: 'Pantry' }]);
    }

    const saved = JSON.parse(storage.voice_shopping_history);
    assert.equal(saved.length, 50);
    assert.equal(saved[0].name, 'Item 5');
    assert.equal(saved.at(-1).name, 'Item 54');
  });

  it('records full purchase metadata on completion and prevents duplicates in the same basket', () => {
    const item = { id: 'item-milk-1', name: 'Milk', category: 'Dairy', quantity: 2, unit: '1L', productId: 1 };
    const first = engine.recordCompletion(item);
    const duplicate = engine.recordCompletion(item);

    assert.ok(first);
    assert.equal(duplicate, null);
    assert.equal(engine.getVerifiedPurchases().length, 1);
    assert.equal(first.itemId, 'item-milk-1');
    assert.equal(first.productId, 1);
    assert.equal(first.quantity, 2);
    assert.equal(first.unit, '1L');
    assert.equal(first.unitPrice, 3.49);
    assert.equal(first.estimatedTotal, 6.98);
    assert.equal(first.status, 'purchased');
    assert.equal(first.verified, true);
    assert.ok(first.basketId);
  });

  it('reverts purchase history when an item is unchecked and allows re-completion', () => {
    const item = { id: 'item-milk-2', name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', productId: 1 };
    const recorded = engine.recordCompletion(item);
    assert.equal(engine.getVerifiedPurchases().length, 1);

    const reverted = engine.revertCompletion('item-milk-2');
    assert.equal(reverted.id, recorded.id);
    assert.equal(reverted.status, 'reverted');
    assert.equal(reverted.deleted, true);
    assert.equal(engine.getVerifiedPurchases().length, 0);

    const rechecked = engine.recordCompletion(item);
    assert.ok(rechecked);
    assert.notEqual(rechecked.id, recorded.id);
    assert.equal(engine.getVerifiedPurchases().length, 1);
  });

  it('handles uncatalogued or deleted products without fabricating prices', () => {
    const customItem = { id: 'custom-1', name: 'Local Honey', category: 'Pantry', quantity: 1, unit: 'jar', productId: 999 };
    const event = engine.recordCompletion(customItem);

    assert.ok(event);
    assert.equal(event.name, 'Local Honey');
    assert.equal(event.unitPrice, null);
    assert.equal(event.estimatedTotal, null);
    assert.doesNotThrow(() => engine.getSuggestions());
  });

  it('rotates basketId via startNewBasket so new trips are distinct', () => {
    const firstBasket = engine.getCurrentBasketId();
    const first = engine.recordCompletion({ id: 'a1', name: 'Milk', category: 'Dairy', quantity: 1, productId: 1 });
    const nextBasket = engine.startNewBasket();
    const second = engine.recordCompletion({ id: 'a1', name: 'Milk', category: 'Dairy', quantity: 1, productId: 1 });

    assert.notEqual(firstBasket, nextBasket);
    assert.equal(first.basketId, firstBasket);
    assert.equal(second.basketId, nextBasket);
    assert.equal(engine.getVerifiedPurchases().length, 2);
  });

  it('migrates legacy history entries without silently treating them as verified purchases', () => {
    const legacy = [
      { name: 'Milk', category: 'Dairy', productId: 1, timestamp: Date.now() - 1000 },
      { name: 'Milk', category: 'Dairy', productId: 1, timestamp: Date.now() - 500 }
    ];
    storage.voice_shopping_history = JSON.stringify(legacy);

    const migrated = new RecommendationEngine({ getAll: () => [] }, catalog);
    assert.equal(migrated.getAllHistory().length, 2);
    assert.equal(migrated.getVerifiedPurchases().length, 0);
    assert.equal(migrated.getFrequentItems().length, 0);
    assert.equal(migrated.getFrequentItems({ includeLegacy: true }).length, 1);

    const normalized = normalizeHistoryEntry(legacy[0], 0);
    assert.equal(normalized.source, 'legacy');
    assert.equal(normalized.verified, false);
  });

  it('does not record purchases when adding items from suggestions or search results in ui.js', async () => {
    const uiSource = await fs.readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8');
    assert.equal(uiSource.includes('recordPurchase'), false);
    assert.equal(uiSource.includes('recordCompletion'), false);
  });

  it('queues offline history changes through SyncManager and isolates account history', async () => {
    const queuedGroups = [];
    const outbox = {
      async append(owner, groups) {
        const entries = groups.map((group, idx) => ({ ...structuredClone(group), owner, sequence: queuedGroups.length + idx + 1 }));
        queuedGroups.push(...entries);
        return entries;
      },
      async list(owner) {
        return queuedGroups.filter(g => g.owner === owner);
      },
      async acknowledge(sequence) {
        const idx = queuedGroups.findIndex(g => g.sequence === sequence);
        if (idx !== -1) queuedGroups.splice(idx, 1);
      },
      withSender(_owner, send) { return send(); }
    };

    const sync = new SyncManager({ outbox });
    sync.enabled = true;
    sync.isOnline = false;
    sync.userId = 'acct-1';

    const acctEngine = new RecommendationEngine({ getAll: () => [] }, catalog, { syncManager: sync });
    sync.recommendationEngine = acctEngine;
    acctEngine.enterAccount('acct-1', []);

    const event = acctEngine.recordCompletion({ id: 'i1', name: 'Milk', category: 'Dairy', quantity: 2, productId: 1 });
    await new Promise(resolve => setTimeout(resolve, 0));

    assert.equal(queuedGroups.length, 1);
    assert.equal(queuedGroups[0].historyItems.length, 1);
    assert.equal(queuedGroups[0].historyItems[0].id, event.id);

    acctEngine.revertCompletion('i1');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(queuedGroups.length, 2);
    assert.deepEqual(queuedGroups[1].deletedHistoryIds, [event.id]);

    assert.equal(acctEngine.leaveAccount(), true);
    assert.equal(acctEngine.getVerifiedPurchases().length, 0);
  });

  it('propagates remote purchase receipts and remote tombstones while preserving pending and unrelated local history', async () => {
    const sync = new SyncManager({
      outbox: {
        async mergeRemote() {}
      }
    });
    sync.enabled = true;
    sync.userId = 'acct-1';

    const acctEngine = new RecommendationEngine({ getAll: () => [] }, catalog, { syncManager: sync });
    sync.recommendationEngine = acctEngine;

    const existingRemote = {
      id: 'hist-remote-1',
      itemId: 'i1',
      productId: 1,
      name: 'Milk',
      category: 'Dairy',
      quantity: 1,
      unit: '1L',
      timestamp: 1000,
      updatedAt: 1000,
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false
    };
    const localOnly = {
      id: 'hist-local-only',
      itemId: 'i2',
      productId: 2,
      name: 'Almond Milk',
      category: 'Dairy',
      quantity: 1,
      unit: '1L',
      timestamp: 1500,
      updatedAt: 1500,
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false
    };
    const pendingLocal = {
      id: 'hist-pending-1',
      itemId: 'i3',
      productId: 1,
      name: 'Milk',
      category: 'Dairy',
      quantity: 3,
      unit: '1L',
      timestamp: 2000,
      updatedAt: 2000,
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false
    };
    const addedRemote = {
      id: 'hist-remote-2',
      itemId: 'i4',
      productId: 2,
      name: 'Almond Milk',
      category: 'Dairy',
      quantity: 2,
      unit: '1L',
      timestamp: 2500,
      updatedAt: 2500,
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false
    };

    const legacyLocal = {
      id: 'legacy_0_500_eggs',
      itemId: null,
      productId: null,
      name: 'Eggs',
      category: 'Dairy',
      quantity: 1,
      unit: null,
      timestamp: 500,
      updatedAt: 500,
      status: 'legacy',
      source: 'legacy',
      verified: false,
      deleted: false
    };

    acctEngine.enterAccount('acct-1', [legacyLocal, existingRemote, localOnly]);
    sync.offlineQueue = [{
      items: [],
      deletedItemIds: [],
      historyItems: [pendingLocal],
      deletedHistoryIds: []
    }];

    // Remote reverts hist-remote-1 (newer updatedAt) and adds hist-remote-2
    await sync.handleRemoteHistory([
      { ...existingRemote, deleted: true, status: 'reverted', updatedAt: 3000 },
      addedRemote
    ], true);

    const ids = acctEngine.getVerifiedPurchases().map(e => e.id);
    assert.ok(!ids.includes('hist-remote-1'), 'remotely reverted purchase must be removed from memory');
    assert.ok(ids.includes('hist-local-only'), 'unrelated local history must remain intact');
    assert.ok(ids.includes('hist-pending-1'), 'pending local unsynchronized event must survive reconciliation');
    assert.ok(ids.includes('hist-remote-2'), 'newly received remote purchase must be present');

    const allIds = acctEngine.getAllHistory().map(e => e.id);
    assert.ok(allIds.includes('legacy_0_500_eggs'), 'legacy local record must survive remote replacement');
    assert.equal(acctEngine.history.find(e => e.id === 'legacy_0_500_eggs')?.source, 'legacy');
    assert.equal(acctEngine.history.find(e => e.id === 'hist-remote-2')?.source, 'verified');
  });

  it('App.toggleItemCompleted records/reverts history and App.clearCompleted rotates basketId', async () => {
    const prevDoc = global.document;
    global.document = { addEventListener: () => {} };
    try {
      const { App } = await import('../public/js/app.js');
      let completedState = false;
      const item = { id: 'milk-app-1', name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', productId: 1, completed: false };
      const mockApp = {
        shoppingList: {
          toggleCompleted(id) {
            if (id !== item.id) return null;
            completedState = !completedState;
            item.completed = completedState;
            return item;
          },
          clearCompleted() {
            return ['milk-app-1'];
          }
        },
        recommendationEngine: engine,
        updateSuggestionsCalled: 0,
        updateSuggestions() { this.updateSuggestionsCalled += 1; },
        ui: {
          renderCount: 0,
          renderShoppingList() { this.renderCount += 1; },
          showToast() {}
        },
        speak() {}
      };

      const initialBasket = engine.getCurrentBasketId();
      App.prototype.toggleItemCompleted.call(mockApp, item.id);
      assert.equal(engine.getVerifiedPurchases().length, 1);

      App.prototype.toggleItemCompleted.call(mockApp, item.id);
      assert.equal(engine.getVerifiedPurchases().length, 0);

      App.prototype.clearCompleted.call(mockApp);
      assert.notEqual(engine.getCurrentBasketId(), initialBasket);
      assert.ok(mockApp.updateSuggestionsCalled >= 3);
      assert.ok(mockApp.ui.renderCount >= 3);
    } finally {
      if (prevDoc === undefined) delete global.document;
      else global.document = prevDoc;
    }
  });

  it('counts distinct purchase occasions per basket and computes frequency over configurable windows', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    engine.history = [
      { id: 'e1', itemId: 'i1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 40 * dayMs, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 1 },
      { id: 'e2', itemId: 'i2', productId: 1, name: 'Milk', category: 'Dairy', quantity: 2, timestamp: now - 20 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 2 },
      { id: 'e3', itemId: 'i3', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 20 * dayMs + 1000, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 3 },
      { id: 'e4', itemId: 'i4', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 5 * dayMs, basketId: 'b3', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 4 }
    ];

    const stats30 = engine.getProductPurchaseStats({ productId: 1, name: 'Milk' }, { windowDays: 30, now });
    const stats60 = engine.getProductPurchaseStats({ productId: 1, name: 'Milk' }, { windowDays: 60, now });

    assert.equal(stats30.totalPurchases, 4);
    assert.equal(stats30.purchaseOccasions, 3, 'same-basket events must count as 1 occasion');
    assert.equal(stats30.totalQuantity, 5);
    assert.equal(stats30.purchasesInWindow, 2);
    assert.equal(stats60.purchasesInWindow, 3);
    assert.equal(stats30.firstPurchasedAt, now - 40 * dayMs);
    assert.equal(stats30.lastPurchasedAt, now - 5 * dayMs);
  });

  it('computes median and average intervals and resists outlier gaps using median', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    // Occasions at -44d, -14d (30d outlier gap), -8d (6d), -2d (6d) -> intervals [6, 6, 30]
    engine.history = [
      { id: 'e1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 44 * dayMs, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 1 },
      { id: 'e2', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 14 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 2 },
      { id: 'e3', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 8 * dayMs, basketId: 'b3', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 3 },
      { id: 'e4', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 2 * dayMs, basketId: 'b4', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: 4 }
    ];

    const stats = engine.getProductPurchaseStats('catalog:1', { windowDays: 60, now });
    assert.equal(stats.medianIntervalDays, 6);
    assert.equal(stats.averageIntervalDays, 14);
    assert.equal(stats.isInconsistent, true);
    assert.equal(stats.confidence, 'low', 'inconsistent intervals must lower confidence');
  });

  it('assigns sparse-history confidence levels and avoids interval predictions for single purchases', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const makeVerified = (id, productId, name, daysAgo, basketId) => ({
      id, productId, name, category: 'Dairy', quantity: 1,
      timestamp: now - daysAgo * dayMs, basketId,
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });

    assert.equal(engine.getProductPurchaseStats('catalog:999', { now }), null);

    engine.history = [
      makeVerified('s1', 1, 'Milk', 3, 'b1'),
      makeVerified('t1', 2, 'Almond Milk', 10, 'b2'),
      makeVerified('t2', 2, 'Almond Milk', 3, 'b3'),
      makeVerified('h1', 3, 'Soy Milk', 24, 'b4'),
      makeVerified('h2', 3, 'Soy Milk', 17, 'b5'),
      makeVerified('h3', 3, 'Soy Milk', 10, 'b6'),
      makeVerified('h4', 3, 'Soy Milk', 3, 'b7')
    ];

    const single = engine.getProductPurchaseStats('catalog:1', { now });
    const two = engine.getProductPurchaseStats('catalog:2', { now });
    const four = engine.getProductPurchaseStats('catalog:3', { now });

    assert.equal(single.confidence, 'historical');
    assert.equal(single.medianIntervalDays, null);
    assert.equal(single.averageIntervalDays, null);
    assert.ok(single.reason.includes('once'));

    assert.equal(two.confidence, 'low');
    assert.equal(two.medianIntervalDays, 7);
    assert.ok(two.reason.includes('preliminary'));

    assert.equal(four.confidence, 'high');
    assert.equal(four.medianIntervalDays, 7);
    assert.equal(four.averageIntervalDays, 7);
  });

  it('scores overdue frequent items higher than recently purchased items deterministically', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const makeVerified = (id, productId, name, daysAgo, basketId) => ({
      id, productId, name, category: 'Dairy', quantity: 1,
      timestamp: now - daysAgo * dayMs, basketId,
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });

    // Milk: 7-day cycle, last bought 9 days ago (overdue)
    // Almond Milk: 7-day cycle, last bought 1 day ago (recently purchased)
    engine.history = [
      makeVerified('m1', 1, 'Milk', 30, 'b1'),
      makeVerified('m2', 1, 'Milk', 23, 'b2'),
      makeVerified('m3', 1, 'Milk', 16, 'b3'),
      makeVerified('m4', 1, 'Milk', 9, 'b4'),
      makeVerified('a1', 2, 'Almond Milk', 22, 'b5'),
      makeVerified('a2', 2, 'Almond Milk', 15, 'b6'),
      makeVerified('a3', 2, 'Almond Milk', 8, 'b7'),
      makeVerified('a4', 2, 'Almond Milk', 1, 'b8')
    ];

    const frequent = engine.getFrequentItems({ windowDays: 40, now });
    assert.equal(frequent[0].name, 'Milk');
    assert.equal(frequent[0].isOverdue, true);
    assert.ok(frequent[0].reason.includes('due to restock'));
    assert.equal(frequent[1].name, 'Almond Milk');
    assert.equal(frequent[1].isOverdue, false);
    assert.ok(frequent[0].recencyScore > frequent[1].recencyScore);

    // Deterministic repeat call
    const repeat = engine.getFrequentItems({ windowDays: 40, now });
    assert.deepEqual(frequent, repeat);
  });

  it('excludes legacy, reverted, deleted, and invalid-timestamp events from behavioral calculations', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    engine.history = [
      { id: 'leg1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 5 * dayMs, basketId: 'b1', status: 'legacy', source: 'legacy', verified: false, deleted: false, updatedAt: now },
      { id: 'rev1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 4 * dayMs, basketId: 'b2', status: 'reverted', source: 'verified', verified: true, deleted: true, updatedAt: now },
      { id: 'del1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 3 * dayMs, basketId: 'b3', status: 'purchased', source: 'verified', verified: true, deleted: true, updatedAt: now },
      { id: 'bad1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: 0, basketId: 'b4', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'ok1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 2 * dayMs, basketId: 'b5', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now }
    ];

    const stats = engine.getProductPurchaseStats('catalog:1', { now });
    assert.equal(stats.purchaseOccasions, 1);
    assert.equal(stats.totalPurchases, 1);
  });

  it('supports custom products without catalog IDs and keeps distinct custom names separate', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    engine.history = [
      { id: 'c1', productId: null, name: 'Local Honey', category: 'Pantry', quantity: 1, timestamp: now - 10 * dayMs, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'c2', productId: null, name: ' local   honey ', category: 'Pantry', quantity: 1, timestamp: now - 3 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'c3', productId: null, name: 'Raw Honey', category: 'Pantry', quantity: 1, timestamp: now - 4 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now }
    ];

    const localHoney = engine.getProductPurchaseStats({ name: 'Local Honey' }, { now });
    const rawHoney = engine.getProductPurchaseStats({ name: 'Raw Honey' }, { now });

    assert.equal(localHoney.purchaseOccasions, 2);
    assert.equal(localHoney.medianIntervalDays, 7);
    assert.equal(rawHoney.purchaseOccasions, 1);
  });
});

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
      getAll() { return [...this.products]; },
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

  it('groups trips deterministically by basketId, unbasketed time window, and bounded cross-device window', () => {
    const minMs = 60 * 1000;
    const base = 1_800_000_000_000;
    const ev = (id, name, productId, offsetMin, basketId = null) => ({
      id,
      productId,
      name,
      category: 'Pantry',
      quantity: 1,
      timestamp: base + offsetMin * minMs,
      basketId,
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false,
      updatedAt: base
    });

    // 1. Cross-device baskets at 09:00 and 09:25 merge (25m <= 30m),
    //    but 09:50 does NOT merge (50m > 30m from anchor 09:00 -> prevents transitive chaining).
    // 2. Unbasketed events at 13:00 (240m) and 13:45 (285m) merge (<= 2h),
    //    while 15:30 (390m) is > 2h from anchor 13:00 and starts a new trip.
    // 3. Unbasketed event at 09:30 (30m) cannot bridge basketB (09:25) and basketC (09:50).
    const events = [
      ev('u3', 'Coffee', 10, 390, null),
      ev('b3', 'Oats', 4, 50, 'basket-C'),
      ev('u0', 'Jam', 5, 30, null),
      ev('b2', 'Sauce', 3, 25, 'basket-B'),
      ev('u2', 'Butter', 9, 285, null),
      ev('b1', 'Pasta', 1, 0, 'basket-A'),
      ev('b1dup', 'Pasta', 1, 2, 'basket-A'),
      ev('u1', 'Milk', 8, 240, null)
    ];

    engine.history = events;
    const tripsForward = engine.getShoppingTrips();

    engine.history = [...events].reverse();
    const tripsReversed = engine.getShoppingTrips();

    assert.deepEqual(tripsForward, tripsReversed, 'trip grouping must be independent of input order');
    assert.equal(tripsForward.length, 4);

    // Trip 1: basket-A + basket-B + unbasketed Jam (30m), deduplicating Pasta
    assert.deepEqual(tripsForward[0].basketIds, ['basket-A', 'basket-B']);
    assert.deepEqual(tripsForward[0].productKeys, ['catalog:1', 'catalog:3', 'catalog:5']);

    // Trip 2: basket-C (50m from 09:00 anchor, not bridged by Jam)
    assert.deepEqual(tripsForward[1].basketIds, ['basket-C']);
    assert.deepEqual(tripsForward[1].productKeys, ['catalog:4']);

    // Trip 3: unbasketed Milk + Butter (45m apart)
    assert.deepEqual(tripsForward[2].basketIds, []);
    assert.deepEqual(tripsForward[2].productKeys, ['catalog:8', 'catalog:9']);

    // Trip 4: unbasketed Coffee (150m from 13:00 anchor > 120m)
    assert.deepEqual(tripsForward[3].productKeys, ['catalog:10']);
  });

  it('includes single-product trips in totalTrips and computes exact support, confidence, and lift', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const ev = (id, productId, name, basketId, daysAgo) => ({
      id, productId, name, category: 'Pantry', quantity: 1,
      timestamp: now - daysAgo * dayMs, basketId,
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });

    // Exact 5-trip example:
    // Trip 1: Pasta, Sauce | Trip 2: Pasta | Trip 3: Pasta, Sauce | Trip 4: Bread | Trip 5: Pasta
    // Plus legacy/reverted/deleted/invalid events that must be ignored
    engine.history = [
      ev('p1', 10, 'Pasta', 't1', 20),
      ev('s1', 11, 'Sauce', 't1', 20),
      ev('s1dup', 11, 'Sauce', 't1', 20),
      ev('p2', 10, 'Pasta', 't2', 15),
      ev('p3', 10, 'Pasta', 't3', 10),
      ev('s3', 11, 'Sauce', 't3', 10),
      ev('b4', 12, 'Bread', 't4', 5),
      ev('p5', 10, 'Pasta', 't5', 1),
      { id: 'leg', productId: 11, name: 'Sauce', category: 'Pantry', quantity: 1, timestamp: now - 2 * dayMs, basketId: 't4', status: 'legacy', source: 'legacy', verified: false, deleted: false, updatedAt: now },
      { id: 'rev', productId: 11, name: 'Sauce', category: 'Pantry', quantity: 1, timestamp: now - 2 * dayMs, basketId: 't5', status: 'reverted', source: 'verified', verified: true, deleted: true, updatedAt: now },
      { id: 'bad', productId: 11, name: 'Sauce', category: 'Pantry', quantity: 1, timestamp: 0, basketId: 't2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now }
    ];

    const stats = engine.getCooccurrenceStats({ now });
    assert.equal(stats.totalTrips, 5, 'single-product trips must be included in totalTrips');
    assert.equal(stats.pairs.length, 1);

    const pair = stats.pairs[0];
    assert.equal(pair.pairTrips, 2);
    assert.equal(pair.support, 0.4);
    assert.equal(pair.confidenceAtoB, 0.5);
    assert.equal(pair.liftAtoB, 1.25);

    const recs = engine.getComplementaryItems({
      anchorItems: [{ productId: 10, name: 'Pasta' }],
      excludeCurrentList: false,
      now
    });
    assert.equal(recs.length, 1);
    assert.equal(recs[0].name, 'Sauce');
    assert.equal(recs[0].reason, 'Frequently purchased together with Pasta.');
    assert.equal(recs[0].lift, 1.25);
  });

  it('enforces minimum thresholds on sparse histories and popular staples while supporting custom products', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const ev = (id, productId, name, basketId, daysAgo) => ({
      id, productId, name, category: 'Pantry', quantity: 1,
      timestamp: now - daysAgo * dayMs, basketId,
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });

    // Sparse history (< 3 trips): returns []
    engine.history = [
      ev('a1', 10, 'Pasta', 't1', 5),
      ev('b1', 11, 'Sauce', 't1', 5),
      ev('a2', 10, 'Pasta', 't2', 2),
      ev('b2', 11, 'Sauce', 't2', 2)
    ];
    assert.deepEqual(engine.getComplementaryItems({ anchorItems: [{ productId: 10, name: 'Pasta' }], now }), []);

    // 4 trips:
    // - Popular staple "Milk" appears in ALL 4 trips (baseline = 1.0 -> lift with Pasta = 1.0 < 1.2, filtered out!)
    // - Custom "Artisan Pesto" (productId: null) appears in 2 of 2 Pasta trips (confidence 1.0, lift 2.0)
    // - "Garlic" appears once with Pasta (pairTrips = 1 < 2, filtered out!)
    engine.history = [
      ev('t1-p', null, 'Fresh Pasta', 't1', 20),
      ev('t1-pesto', null, 'Artisan Pesto', 't1', 20),
      ev('t1-m', 1, 'Milk', 't1', 20),
      ev('t2-p', null, ' fresh  pasta ', 't2', 15),
      ev('t2-pesto', null, 'Artisan Pesto', 't2', 15),
      ev('t2-m', 1, 'Milk', 't2', 15),
      ev('t2-g', 20, 'Garlic', 't2', 15),
      ev('t3-m', 1, 'Milk', 't3', 10),
      ev('t4-m', 1, 'Milk', 't4', 5)
    ];

    const customRecs = engine.getComplementaryItems({
      anchorItems: [{ name: 'Fresh Pasta' }],
      excludeCurrentList: true,
      now
    });
    assert.equal(customRecs.length, 1);
    assert.equal(customRecs[0].name, 'Artisan Pesto');
    assert.equal(customRecs[0].lift, 2);

    // getSuggestions must NOT fabricate prices for uncatalogued custom products
    const suggestions = engine.getSuggestions({ now });
    assert.equal(suggestions.some(s => s.product?.name === 'Artisan Pesto'), false);
  });

  it('blends complementary suggestions into getSuggestions with deduplication, list exclusion, and 4-item cap', async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    catalog.products.push(
      { id: 3, name: 'Eggs', category: 'Dairy', size: '12 pcs', price: 3.99, keywords: ['eggs'] },
      { id: 4, name: 'Butter', category: 'Dairy', size: '250g', price: 2.99, keywords: ['butter'] },
      { id: 5, name: 'Jam', category: 'Pantry', size: '250g', price: 3.49, keywords: ['jam'] },
      { id: 6, name: 'Cheese', category: 'Dairy', size: '200g', price: 4.49, keywords: ['cheese'] }
    );
    catalog.getSeasonal = () => [catalog.products[4], catalog.products[5]];

    const ev = (id, productId, name, basketId, daysAgo) => ({
      id, productId, name, category: 'Dairy', quantity: 1,
      timestamp: now - daysAgo * dayMs, basketId,
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });

    // Current list has Bread (from beforeEach).
    // Bread + Butter (3 trips), Bread + Milk (2 trips), plus standalone Cheese trips -> Butter & Milk strongly lift with Bread.
    engine.history = [
      ev('t1-br', null, 'Bread', 't1', 25),
      ev('t1-bu', 4, 'Butter', 't1', 25),
      ev('t1-mi', 1, 'Milk', 't1', 25),
      ev('t2-br', null, 'Bread', 't2', 18),
      ev('t2-bu', 4, 'Butter', 't2', 18),
      ev('t2-mi', 1, 'Milk', 't2', 18),
      ev('t3-br', null, 'Bread', 't3', 10),
      ev('t3-bu', 4, 'Butter', 't3', 10),
      ev('t4-ch', 6, 'Cheese', 't4', 5),
      ev('t5-ch', 6, 'Cheese', 't5', 2)
    ];

    const suggestions = engine.getSuggestions({ now });
    assert.ok(suggestions.length <= 4);

    const names = suggestions.map(s => s.product.name);
    assert.equal(new Set(names).size, names.length, 'suggestions must be deduplicated across types');
    assert.ok(!names.includes('Bread'), 'current list items must be excluded');

    const complementary = suggestions.filter(s => s.type === 'complementary');
    assert.ok(complementary.length >= 1 && complementary.length <= 2);
    assert.equal(complementary[0].product.name, 'Butter');
    assert.ok(complementary[0].reason.includes('Bread'));

    const uiSource = await fs.readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8');
    assert.ok(uiSource.includes("complementary: translate('signalCooccurrence', this.currentLanguage)"));
  });

  it('computes Stage 4 replenishment predictions across confidence tiers, >30-day intervals, and inconsistency', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const ev = (id, productId, name, daysAgo, basketId) => ({
      id, productId, name, category: 'Pantry', quantity: 1,
      timestamp: now - daysAgo * dayMs, basketId,
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });

    engine.history = [
      // 1 occasion -> insufficient_history (hidden unless includeInsufficient: true)
      ev('o1', 1, 'Milk', 4, 'b1'),
      // 2 occasions -> low_confidence / preliminary (not proactive eligible)
      ev('a1', 2, 'Almond Milk', 14, 'b2'),
      ev('a2', 2, 'Almond Milk', 6, 'b3'),
      // 3 consistent occasions with 35-day median, last bought 36 days ago -> overdue, medium confidence
      ev('d1', 10, 'Detergent', 106, 'b4'),
      ev('d2', 10, 'Detergent', 71, 'b5'),
      ev('d3', 10, 'Detergent', 36, 'b6'),
      // 4 consistent occasions with 45-day median, last bought 43 days ago -> due_soon (2d left), high confidence
      ev('c1', 11, 'Cooking Oil', 178, 'b7'),
      ev('c2', 11, 'Cooking Oil', 133, 'b8'),
      ev('c3', 11, 'Cooking Oil', 88, 'b9'),
      ev('c4', 11, 'Cooking Oil', 43, 'b10'),
      // 4 consistent occasions with 10-day median, last bought 2 days ago -> upcoming (8d left)
      ev('y1', 12, 'Yogurt', 32, 'b11'),
      ev('y2', 12, 'Yogurt', 22, 'b12'),
      ev('y3', 12, 'Yogurt', 12, 'b13'),
      ev('y4', 12, 'Yogurt', 2, 'b14'),
      // 4 inconsistent occasions (intervals: 5, 5, 35 -> CV >= 0.5) -> suppressed
      ev('v1', 13, 'Coffee Beans', 55, 'b15'),
      ev('v2', 13, 'Coffee Beans', 20, 'b16'),
      ev('v3', 13, 'Coffee Beans', 15, 'b17'),
      ev('v4', 13, 'Coffee Beans', 10, 'b18'),
      // Legacy & reverted events must be ignored
      { id: 'leg1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 11 * dayMs, basketId: 'b19', status: 'legacy', source: 'legacy', verified: false, deleted: false, updatedAt: now },
      { id: 'rev1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 18 * dayMs, basketId: 'b20', status: 'reverted', source: 'verified', verified: true, deleted: true, updatedAt: now }
    ];

    const defaultPreds = engine.getReplenishmentPredictions({ now });
    assert.equal(defaultPreds.some(p => p.name === 'Milk'), false);

    const allPreds = engine.getReplenishmentPredictions({ now, includeInsufficient: true });
    const byName = Object.fromEntries(allPreds.map(p => [p.name, p]));

    assert.equal(byName.Milk.dueStatus, 'insufficient_history');
    assert.equal(byName.Milk.isProactiveEligible, false);

    assert.equal(byName['Almond Milk'].dueStatus, 'low_confidence');
    assert.equal(byName['Almond Milk'].predictionStatus, 'preliminary');
    assert.equal(byName['Almond Milk'].isProactiveEligible, false);

    assert.equal(byName.Detergent.dueStatus, 'overdue');
    assert.equal(byName.Detergent.confidence, 'medium');
    assert.equal(byName.Detergent.medianIntervalDays, 35);
    assert.equal(byName.Detergent.daysOverdue, 1);
    assert.equal(byName.Detergent.isProactiveEligible, true);

    assert.equal(byName['Cooking Oil'].dueStatus, 'due_soon');
    assert.equal(byName['Cooking Oil'].confidence, 'high');
    assert.equal(byName['Cooking Oil'].medianIntervalDays, 45);
    assert.equal(byName['Cooking Oil'].daysUntilDue, 2);
    assert.equal(byName['Cooking Oil'].isProactiveEligible, true);

    assert.equal(byName.Yogurt.dueStatus, 'upcoming');
    assert.equal(byName.Yogurt.isProactiveEligible, false);

    assert.equal(byName['Coffee Beans'].dueStatus, 'inconsistent');
    assert.equal(byName['Coffee Beans'].predictionStatus, 'suppressed');
    assert.equal(byName['Coffee Beans'].isProactiveEligible, false);

    const reminders = engine.getReplenishmentReminders({ now });
    assert.deepEqual(reminders.map(r => r.name), ['Detergent', 'Cooking Oil']);
  });

  it('supports custom products, dismiss/snooze/added lifecycle, and new-purchase reset', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    let currentList = [];
    const customEngine = new RecommendationEngine({ getAll: () => currentList }, catalog);

    const ev = (id, name, daysAgo, basketId) => ({
      id, productId: null, name, category: 'Pantry', quantity: 1,
      timestamp: now - daysAgo * dayMs, basketId,
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });

    // Custom product "Local Honey" on a 7-day cycle, last bought 8 days ago (overdue by 1 day)
    customEngine.history = [
      ev('h1', 'Local Honey', 29, 'b1'),
      ev('h2', 'Local Honey', 22, 'b2'),
      ev('h3', 'Local Honey', 15, 'b3'),
      ev('h4', 'Local Honey', 8, 'b4')
    ];

    let reminders = customEngine.getReplenishmentReminders({ now });
    assert.equal(reminders.length, 1);
    assert.equal(reminders[0].productKey, 'custom:local honey');

    // Invalid snooze durations must throw
    assert.throws(() => customEngine.snoozeReminder('custom:local honey', { days: 0, now }), /between 1 and 90/);
    assert.throws(() => customEngine.snoozeReminder('custom:local honey', { days: -2, now }), /between 1 and 90/);
    assert.throws(() => customEngine.snoozeReminder('custom:local honey', { days: 91, now }), /between 1 and 90/);
    assert.equal(customEngine.snoozeReminder('custom:unknown', { days: 3, now }), null);

    // Snooze for 3 days: hidden before expiry, reappears at/after expiry
    customEngine.snoozeReminder('custom:local honey', { days: 3, now });
    assert.equal(customEngine.getReplenishmentReminders({ now: now + 2 * dayMs }).length, 0);
    assert.equal(customEngine.getReplenishmentReminders({ now: now + 3 * dayMs }).length, 1);

    // markReminderAdded does not create a purchase event; hidden while on list, reappears if removed without purchase
    const historyLenBefore = customEngine.history.length;
    const addedRecord = customEngine.markReminderAdded('custom:local honey', { now });
    assert.equal(addedRecord.status, 'added');
    assert.equal(customEngine.history.length, historyLenBefore);

    currentList = [{ id: 'list-1', name: 'Local Honey', category: 'Pantry', quantity: 1 }];
    assert.equal(customEngine.getReplenishmentReminders({ now }).length, 0);

    currentList = [];
    assert.equal(customEngine.getReplenishmentReminders({ now }).length, 1);

    // Dismiss hides for current cycle, then resets after a newer verified purchase
    customEngine.dismissReminder('custom:local honey', { now });
    assert.equal(customEngine.getReplenishmentReminders({ now }).length, 0);

    customEngine.history.push({
      id: 'h5', productId: null, name: 'Local Honey', category: 'Pantry', quantity: 1,
      timestamp: now, basketId: 'b5',
      status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now
    });
    // 7 days later (due_soon / overdue again), dismissed state from previous cycle is cleared
    const laterReminders = customEngine.getReplenishmentReminders({ now: now + 8 * dayMs });
    assert.equal(laterReminders.length, 1);
  });

  it('persists reminder state per account and reloads cleanly on enterAccount / leaveAccount', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const makeHistory = () => [
      { id: 'm1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 21 * dayMs, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'm2', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 14 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'm3', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 7 * dayMs, basketId: 'b3', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now }
    ];

    engine.enterAccount('user-a', makeHistory());
    engine.dismissReminder('catalog:1', { now });
    assert.equal(engine.getReplenishmentReminders({ now }).length, 0);
    assert.ok(storage['voice_shopping_replenishment_reminders:user-a']);

    // Different account does not inherit user-a's dismissal
    engine.enterAccount('user-b', makeHistory());
    assert.equal(engine.getReplenishmentReminders({ now }).length, 1);

    // Reloading user-a restores dismissal
    engine.enterAccount('user-a', makeHistory());
    assert.equal(engine.getReplenishmentReminders({ now }).length, 0);

    // Leaving account restores signed-out state
    engine.leaveAccount();
    assert.equal(engine.accountOwner, null);
  });

  it('App reminder helpers and voice meta-commands handle due-soon, overdue, snooze, and failed-add safety', async () => {
    const prevDoc = global.document;
    global.document = { addEventListener: () => {} };
    try {
      const { App } = await import('../public/js/app.js');
      const dayMs = 24 * 60 * 60 * 1000;
      const now = Date.now();
      engine.history = [
        { id: 'm1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 22 * dayMs, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
        { id: 'm2', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 15 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
        { id: 'm3', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 8 * dayMs, basketId: 'b3', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now }
      ];

      const listItems = [];
      let failAdd = true;
      const spoken = [];
      const mockApp = {
        shoppingList: {
          getAll: () => listItems,
          add(item) {
            if (failAdd) return false;
            listItems.push(item);
            return item;
          }
        },
        productCatalog: catalog,
        recommendationEngine: engine,
        ui: {
          render() {},
          renderReplenishmentReminders() {},
          showToast() {}
        },
        speak(msg) { spoken.push(msg); },
        clearCompleted() {},
        clearList() {}
      };

      const [reminder] = engine.getReplenishmentReminders({ now });
      assert.ok(reminder);

      // Failed add must NOT call markReminderAdded
      assert.equal(App.prototype.addReminderItem.call(mockApp, reminder), false);
      assert.equal(engine.reminderState.has(reminder.productKey), false);

      // Successful add marks reminder added without creating a purchase event, and prevents duplicate adds
      failAdd = false;
      const historyCountBefore = engine.history.length;
      assert.equal(App.prototype.addReminderItem.call(mockApp, reminder), true);
      assert.equal(engine.history.length, historyCountBefore);
      assert.equal(engine.reminderState.get(reminder.productKey)?.status, 'added');
      assert.equal(App.prototype.addReminderItem.call(mockApp, reminder), false);

      // Remove from list without purchase -> reminder reappears for voice queries
      listItems.length = 0;
      assert.equal(App.prototype.handleMetaCommand.call(mockApp, 'what items are overdue'), true);
      assert.ok(spoken.at(-1).includes('Milk'));

      assert.equal(App.prototype.handleMetaCommand.call(mockApp, 'what should I buy soon'), true);
      assert.ok(spoken.at(-1).includes('Milk'));

      assert.equal(App.prototype.handleMetaCommand.call(mockApp, 'remind me to buy milk later'), true);
      assert.ok(spoken.at(-1).includes('Snoozed Milk for 3 days'));
      assert.equal(engine.getReplenishmentReminders().length, 0);
    } finally {
      if (prevDoc === undefined) delete global.document;
      else global.document = prevDoc;
    }
  });

  it('stores budget cap canonically in USD, converts across currencies, rejects invalid/unconvertible inputs, and isolates accounts', async () => {
    const { convertToUsd, convertFromUsd } = await import('../public/js/i18n.js');

    // Legacy plain-number cap migrates as USD only when signed out
    storage.voice_shopping_budget_cap = '50';
    const signedOutEngine = new RecommendationEngine({ getAll: () => [] }, catalog);
    assert.equal(signedOutEngine.getBudgetCapUsd(), 50);
    assert.equal(signedOutEngine.getBudgetCap().enteredCurrency, 'USD');

    // Entering an account must NOT inherit signed-out or legacy plain-number caps
    storage['voice_shopping_budget_cap:acct-1'] = '75';
    signedOutEngine.enterAccount('acct-1', []);
    assert.equal(signedOutEngine.getBudgetCapUsd(), null);

    // Setting cap in INR converts to canonical USD and round-trips cleanly
    const inrRecord = signedOutEngine.setBudgetCap(4225, 'INR');
    assert.equal(inrRecord.capUsd, 50);
    assert.equal(inrRecord.enteredAmount, 4225);
    assert.equal(inrRecord.enteredCurrency, 'INR');
    assert.equal(signedOutEngine.getBudgetCapInCurrency('USD'), 50);
    assert.equal(signedOutEngine.getBudgetCapInCurrency('INR'), 4225);

    // JPY zero-decimal conversion
    signedOutEngine.setBudgetCap(7600, 'JPY');
    assert.equal(signedOutEngine.getBudgetCapUsd(), 50);
    assert.equal(signedOutEngine.getBudgetCapInCurrency('JPY'), 7600);

    // Invalid amounts or unavailable/stale rates must throw / return null without silently assuming rate = 1
    assert.throws(() => signedOutEngine.setBudgetCap(0, 'USD'), /positive/);
    assert.throws(() => signedOutEngine.setBudgetCap(-10, 'EUR'), /positive/);
    assert.throws(() => signedOutEngine.setBudgetCap(Number.NaN, 'USD'), /positive/);
    assert.throws(() => signedOutEngine.setBudgetCap(100, 'XYZ'), /unavailable/);
    assert.equal(convertToUsd(100, 'XYZ'), null);
    assert.equal(convertToUsd(100, 'INR', { INR: { code: 'INR', rate: 0 } }), null);
    assert.equal(convertFromUsd(50, 'XYZ'), null);

    // Account isolation between acct-1, acct-2, and signed-out
    signedOutEngine.setBudgetCap(40, 'EUR');
    const acct1CapUsd = signedOutEngine.getBudgetCapUsd();
    signedOutEngine.enterAccount('acct-2', []);
    assert.equal(signedOutEngine.getBudgetCapUsd(), null);
    signedOutEngine.enterAccount('acct-1', []);
    assert.equal(signedOutEngine.getBudgetCapUsd(), acct1CapUsd);
    signedOutEngine.leaveAccount();
    assert.equal(signedOutEngine.getBudgetCapUsd(), 50);
  });

  it('preserves Budget v2 native amount across region switches, FX refreshes, and M2/legacy migrations', async () => {
    const { applyExchangeRates, resetExchangeRatesToBuiltin } = await import('../public/js/i18n.js');

    try {
      // 1. Set ₹5,000 in IN -> verify schemaVersion 2 & exact round-trip across FX rate changes
      const v2Engine = new RecommendationEngine({ getAll: () => [] }, catalog);
      const saved = v2Engine.setBudgetCap(5000, 'INR', {
        region: 'IN',
        fxMeta: { source: 'open.er-api.com', date: '2026-12-11', status: 'fresh' },
        now: Date.parse('2026-12-11T10:00:00Z'),
      });
      assert.equal(saved.schemaVersion, 2);
      assert.equal(saved.amount, 5000);
      assert.equal(saved.currency, 'INR');
      assert.equal(saved.region, 'IN');
      assert.equal(saved.fxSnapshot.source, 'open.er-api.com');

      // Switch to US (USD) with updated FX rate, then back to IN (INR) -> restores ₹5,000.00 exactly
      applyExchangeRates({ INR: 85.0 });
      const usdView = v2Engine.getBudgetCapInCurrency('USD');
      assert.equal(usdView, 58.82);
      assert.equal(v2Engine.getBudgetCapInCurrency('INR'), 5000);

      // Reload from localStorage -> still ₹5,000
      const reloaded = new RecommendationEngine({ getAll: () => [] }, catalog);
      assert.equal(reloaded.getBudgetCap().amount, 5000);
      assert.equal(reloaded.getBudgetCap().region, 'IN');
      assert.equal(reloaded.getBudgetCapInCurrency('INR'), 5000);

      // 2. M2 object migration (without schemaVersion)
      storage.voice_shopping_budget_cap = JSON.stringify({
        capUsd: 50,
        enteredAmount: 4225,
        enteredCurrency: 'INR',
        updatedAt: 1700000000000,
      });
      const m2Migrated = new RecommendationEngine({ getAll: () => [] }, catalog);
      const m2Cap = m2Migrated.getBudgetCap();
      assert.equal(m2Cap.schemaVersion, 2);
      assert.equal(m2Cap.amount, 4225);
      assert.equal(m2Cap.currency, 'INR');
      assert.equal(m2Cap.region, 'IN');
      assert.equal(m2Cap.fxSnapshot.source, 'm2-migration');
    } finally {
      resetExchangeRatesToBuiltin();
    }
  });

  it('computes transparent getBudgetSummary distinguishing total, completed, remaining, and unpriced items', () => {
    const items = [
      { id: '1', name: 'Milk', category: 'Dairy', quantity: 2, unit: '1L', productId: 1, completed: false }, // $6.98
      { id: '2', name: 'Almond Milk', category: 'Dairy', quantity: 1, unit: '1L', productId: 2, completed: true }, // $4.99
      { id: '3', name: 'Local Honey', category: 'Pantry', quantity: 1, unit: 'jar', productId: null, completed: false } // unpriced
    ];
    const budgetEngine = new RecommendationEngine({ getAll: () => items }, catalog);

    const noCap = budgetEngine.getBudgetSummary();
    assert.equal(noCap.status, 'no_cap');
    assert.equal(noCap.estimatedTotalUsd, 11.97);
    assert.equal(noCap.completedEstimatedTotalUsd, 4.99);
    assert.equal(noCap.remainingListEstimatedTotalUsd, 6.98);
    assert.equal(noCap.pricedItemCount, 2);
    assert.equal(noCap.unpricedItemCount, 1);
    assert.deepEqual(noCap.unpricedItemNames, ['Local Honey']);
    assert.equal(noCap.hasUnpricedItems, true);

    // Under budget ($20 cap -> $8.03 headroom)
    budgetEngine.setBudgetCap(20, 'USD');
    const under = budgetEngine.getBudgetSummary();
    assert.equal(under.status, 'under_budget');
    assert.equal(under.headroomUsd, 8.03);
    assert.equal(under.overspendUsd, 0);

    // Near limit ($13 cap -> $1.03 headroom <= 15% of $13)
    budgetEngine.setBudgetCap(13, 'USD');
    const near = budgetEngine.getBudgetSummary();
    assert.equal(near.status, 'near_limit');
    assert.equal(near.headroomUsd, 1.03);

    // Over budget ($10 cap -> $1.97 overspend)
    budgetEngine.setBudgetCap(10, 'USD');
    const over = budgetEngine.getBudgetSummary();
    assert.equal(over.status, 'over_budget');
    assert.equal(over.headroomUsd, 0);
    assert.equal(over.overspendUsd, 1.97);
  });

  it('recommends unit-compatible, deduplicated budget swaps without auto-mutating the list', async () => {
    const { ProductCatalog } = await import('../public/js/product-catalog.js');
    const realCatalog = new ProductCatalog();
    realCatalog.products = [
      { id: 1, name: 'Milk', category: 'Dairy', size: '1L', price: 3.49, substitutes: ['Almond Milk'] },
      { id: 2, name: 'Almond Milk', category: 'Dairy', size: '1L', price: 4.99, substitutes: ['Milk'] },
      { id: 29, name: 'Rice', category: 'Pantry', size: '5kg', price: 8.99, substitutes: ['Brown Rice'] },
      { id: 30, name: 'Brown Rice', category: 'Pantry', size: '5kg', price: 9.49, substitutes: ['Rice', 'Quinoa'] },
      { id: 31, name: 'Quinoa', category: 'Pantry', size: '500g', price: 6.99, substitutes: ['Brown Rice'] },
      { id: 37, name: 'Sensodyne', category: 'Personal Care', size: '100g', price: 6.49, substitutes: ['Toothpaste', 'Pepsodent'] },
      { id: 38, name: 'Pepsodent', category: 'Personal Care', size: '100g', price: 3.49, substitutes: ['Toothpaste', 'Sensodyne'] },
      { id: 80, name: 'Butter', category: 'Dairy', size: '100g', price: 2.99, substitutes: ['Ghee'] },
      { id: 81, name: 'Ghee', category: 'Dairy', size: '200ml', price: 1.99, substitutes: ['Butter'] }
    ];

    const list = [
      { id: 'i1', name: 'Almond Milk', category: 'Dairy', quantity: 1, unit: '1L', productId: 2, completed: false },
      { id: 'i2', name: 'Brown Rice', category: 'Pantry', quantity: 1, unit: '5kg', productId: 30, completed: false },
      { id: 'i3', name: 'Sensodyne', category: 'Personal Care', quantity: 1, unit: '100g', productId: 37, completed: false },
      { id: 'i4', name: 'Butter', category: 'Dairy', quantity: 1, unit: '100g', productId: 80, completed: false },
      // Milk already on list -> must NOT be suggested as a swap for Almond Milk
      { id: 'i5', name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', productId: 1, completed: false }
    ];
    const snapshot = structuredClone(list);
    const swapEngine = new RecommendationEngine({ getAll: () => list }, realCatalog);

    const swaps = swapEngine.getBudgetSwaps({ limit: 5 });
    // - Sensodyne -> Pepsodent saves $3.00 (compatible mass 100g)
    // - Brown Rice -> Rice saves $0.50 (Quinoa 500g scales to $69.90 for 5kg, so rejected!)
    // - Almond Milk -> Milk excluded because Milk is already on the list
    // - Butter (100g mass) -> Ghee (200ml vol) rejected due to incompatible unit dimension
    assert.deepEqual(swaps.map(s => s.replacementProduct.name), ['Pepsodent', 'Rice']);
    assert.equal(swaps[0].savingsUsd, 3);
    assert.equal(swaps[1].savingsUsd, 0.5);
    assert.deepEqual(list, snapshot, 'getBudgetSwaps must never mutate the shopping list');
  });

  it('preserves getSuggestions when no cap is set and prioritizes fits > unpriced > exceeds with swaps when capped', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    catalog.products[0].substitutes = ['Almond Milk'];
    catalog.products[1].substitutes = ['Milk'];
    catalog.products.push(
      { id: 3, name: 'Saffron', category: 'Pantry', size: '5g', price: 14.99, keywords: ['saffron'] },
      { id: 4, name: 'Oats', category: 'Pantry', size: '1kg', price: 2.99, keywords: ['oats'] },
      { id: 5, name: 'Local Spice', category: 'Pantry', size: '100g', price: null, keywords: ['spice'] }
    );
    catalog.getSeasonal = () => [
      catalog.products[2], // Saffron ($14.99 - exceeds)
      catalog.products[4], // Local Spice (unpriced)
      catalog.products[3]  // Oats ($2.99 - fits)
    ];

    const list = [
      { id: 'l1', name: 'Almond Milk', category: 'Dairy', quantity: 1, unit: '1L', productId: 2, completed: false } // $4.99
    ];
    const capEngine = new RecommendationEngine({ getAll: () => list }, catalog);
    capEngine.history = [
      { id: 'h1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 7 * dayMs, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'h2', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 1 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now }
    ];

    // No cap: preserves backward-compatible structure (no budgetFit / budget_swap)
    const uncapped = capEngine.getSuggestions({ now });
    assert.equal(uncapped.some(s => s.budgetFit !== undefined), false);
    assert.equal(uncapped.some(s => s.type === 'budget_swap'), false);

    // With $5.50 cap (near limit: $0.51 left): Milk ($3.49) & Saffron ($14.99) exceed,
    // while budget_swap (Milk for Almond Milk) fits and unaffordable items remain visible with exceed note.
    capEngine.setBudgetCap(5.5, 'USD');
    const nearCapSuggestions = capEngine.getSuggestions({ now });
    assert.equal(nearCapSuggestions[0].type, 'budget_swap');
    assert.equal(nearCapSuggestions[0].product.name, 'Milk');
    assert.equal(nearCapSuggestions[0].budgetFit, 'fits');
    assert.ok(nearCapSuggestions.some(s => s.product.name === 'Saffron' && s.budgetFit === 'exceeds'));
    assert.ok(nearCapSuggestions.some(s => s.product.name === 'Local Spice' && s.budgetFit === 'unpriced'));

    const fitOrder = nearCapSuggestions.map(s => s.budgetFit);
    const rank = { fits: 0, unpriced: 1, exceeds: 2 };
    for (let i = 1; i < fitOrder.length; i += 1) {
      assert.ok(rank[fitOrder[i - 1]] <= rank[fitOrder[i]], 'suggestions must be ordered fits > unpriced > exceeds');
    }
  });

  it('App budget voice commands and applyBudgetSwap update safely with undo support', async () => {
    const prevDoc = global.document;
    global.document = { addEventListener: () => {} };
    try {
      const { App } = await import('../public/js/app.js');
      const list = [
        { id: 'a1', name: 'Almond Milk', category: 'Dairy', quantity: 2, unit: '1L', productId: 2, completed: false },
        { id: 'u1', name: 'Local Honey', category: 'Pantry', quantity: 1, unit: 'jar', productId: null, completed: false }
      ];
      catalog.products[1].substitutes = ['Milk'];
      catalog.products[0].substitutes = ['Almond Milk'];
      catalog.getAll = () => catalog.products;

      const budgetAppEngine = new RecommendationEngine({ getAll: () => list }, catalog);
      budgetAppEngine.setBudgetCap(8, 'USD'); // Almond Milk x2 = $9.98 -> over by $1.98

      const spoken = [];
      let undoFn = null;
      const mockApp = {
        shoppingList: {
          getAll: () => list,
          update(updated) {
            const idx = list.findIndex(i => i.id === updated.id);
            if (idx !== -1) list[idx] = { ...updated };
          }
        },
        recommendationEngine: budgetAppEngine,
        ui: {
          formatPrice: usd => `$${Number(usd).toFixed(2)}`,
          render() {},
          showToast(_msg, _type, undo) { undoFn = undo || null; }
        },
        speak(msg) { spoken.push(msg); },
        clearCompleted() {},
        clearList() {}
      };

      assert.equal(App.prototype.handleMetaCommand.call(mockApp, "what's my budget"), true);
      assert.ok(spoken.at(-1).includes('$9.98'));
      assert.ok(spoken.at(-1).includes('over budget by $1.98'));
      assert.ok(spoken.at(-1).includes('excluding 1 unpriced item'));

      assert.equal(App.prototype.handleMetaCommand.call(mockApp, 'how can I save money'), true);
      assert.ok(spoken.at(-1).includes('Almond Milk to Milk'));
      assert.equal(list[0].name, 'Almond Milk', 'voice query must not auto-swap items');

      const [swap] = budgetAppEngine.getBudgetSwaps({ limit: 1 });
      assert.equal(App.prototype.applyBudgetSwap.call(mockApp, swap), true);
      assert.equal(list[0].name, 'Milk');
      assert.equal(list[0].quantity, 2, 'swap must preserve quantity');
      assert.equal(typeof undoFn, 'function');

      undoFn();
      assert.equal(list[0].name, 'Almond Milk');
    } finally {
      if (prevDoc === undefined) delete global.document;
      else global.document = prevDoc;
    }
  });

  it('compares products with unit-price normalization, dimension safety, and missing/unparseable price handling', async () => {
    const { ProductCatalog } = await import('../public/js/product-catalog.js');
    const richCatalog = new ProductCatalog();
    richCatalog.products = [
      { id: 1, name: 'Milk', brand: 'Amul', category: 'Dairy', size: '1L', price: 3.49, keywords: ['milk', 'dairy'], substitutes: ['Almond Milk', 'Oat Milk'] },
      { id: 2, name: 'Almond Milk', brand: 'Silk', category: 'Dairy', size: '1L', price: 4.99, keywords: ['almond milk', 'vegan'], substitutes: ['Milk'] },
      { id: 4, name: 'Oat Milk', brand: 'Oatly', category: 'Dairy', size: '1L', price: 4.49, keywords: ['oat milk'], substitutes: ['Milk'] },
      { id: 10, name: 'Apples', brand: 'Local', category: 'Produce', size: '1kg', price: 2.99, keywords: ['apples', 'fruit'] },
      { id: 11, name: 'Organic Apples', brand: 'Organic India', category: 'Produce', size: '1kg', price: 4.99, keywords: ['organic', 'apples', 'organic apples'] },
      { id: 16, name: 'Tomatoes', brand: 'Local', category: 'Produce', size: '1kg', price: 2.49, keywords: ['tomatoes'] },
      { id: 17, name: 'Cherry Tomatoes', brand: 'Greenhouse', category: 'Produce', size: '250g', price: 3.49, keywords: ['cherry tomatoes'] },
      { id: 27, name: 'Coffee', brand: 'Nescafe', category: 'Beverages', size: '100g', price: 4.99, keywords: ['coffee'] },
      { id: 28, name: 'Tea', brand: 'Tata', category: 'Beverages', size: '100 bags', price: 2.99, keywords: ['tea'] },
      { id: 99, name: 'Mystery Spice', brand: 'Local', category: 'Pantry', size: '50g', price: 0, keywords: ['mystery spice'] }
    ];

    const cmpEngine = new RecommendationEngine({ getAll: () => [] }, richCatalog);

    // 1. Compatible mass dimension with different pack sizes:
    // Tomatoes ($2.49 / 1kg = $2.49/kg) vs Cherry Tomatoes ($3.49 / 250g = $13.96/kg)
    const tomVsCherry = cmpEngine.compareProducts(['tomatoes', 'cherry tomatoes']);
    assert.equal(tomVsCherry.status, 'ok');
    assert.equal(tomVsCherry.mode, 'pair');
    assert.equal(tomVsCherry.packComparison.comparable, true);
    assert.equal(tomVsCherry.packComparison.cheaperName, 'Tomatoes');
    assert.equal(tomVsCherry.unitComparison.comparable, true);
    assert.equal(tomVsCherry.unitComparison.dim, 'mass');
    assert.equal(tomVsCherry.unitComparison.unitLabel, 'kg');
    assert.equal(tomVsCherry.unitComparison.cheaperName, 'Tomatoes');
    assert.equal(tomVsCherry.unitComparison.savingsPct, 82.2);

    // 2. Incompatible dimensions (mass 1kg vs vol 1L): pack comparison only, unit comparison omitted
    const applesVsMilk = cmpEngine.compareProducts(['apples', 'milk']);
    assert.equal(applesVsMilk.status, 'ok');
    assert.equal(applesVsMilk.packComparison.comparable, true);
    assert.equal(applesVsMilk.packComparison.cheaperName, 'Apples');
    assert.equal(applesVsMilk.unitComparison.comparable, false);
    assert.ok(applesVsMilk.unitComparison.reason.includes('Incompatible unit dimensions'));

    // 3. Unparseable pack size (Coffee 100g vs Tea 100 bags): pack comparison only
    const coffeeVsTea = cmpEngine.compareProducts(['coffee', 'tea']);
    assert.equal(coffeeVsTea.status, 'ok');
    assert.equal(coffeeVsTea.packComparison.comparable, true);
    assert.equal(coffeeVsTea.packComparison.cheaperName, 'Tea');
    assert.equal(coffeeVsTea.unitComparison.comparable, false);
    assert.ok(coffeeVsTea.unitComparison.reason.includes('Pack size cannot be normalized'));

    // 4. Non-positive price omits price comparisons cleanly
    const mysteryVsMilk = cmpEngine.compareProducts(['mystery spice', 'milk']);
    assert.equal(mysteryVsMilk.status, 'ok');
    assert.equal(mysteryVsMilk.packComparison.comparable, false);
    assert.equal(mysteryVsMilk.unitComparison.comparable, false);

    // 5. Grounded attributes: organic only when keyword includes organic, no ungrounded claims
    const applesCompare = cmpEngine.compareProducts(['apples', 'organic apples']);
    assert.equal(applesCompare.items[0].isOrganic, false);
    assert.equal(applesCompare.items[1].isOrganic, true);
  });

  it('detects ambiguous, unknown, same-product, and single-product substitute comparisons with grounded history and budget fit', async () => {
    const { ProductCatalog } = await import('../public/js/product-catalog.js');
    const richCatalog = new ProductCatalog();
    richCatalog.products = [
      { id: 1, name: 'Milk', brand: 'Amul', category: 'Dairy', size: '1L', price: 3.49, keywords: ['milk'], substitutes: ['Almond Milk', 'Oat Milk'] },
      { id: 2, name: 'Almond Milk', brand: 'Silk', category: 'Dairy', size: '1L', price: 4.99, keywords: ['almond milk'], substitutes: ['Milk'] },
      { id: 4, name: 'Oat Milk', brand: 'Oatly', category: 'Dairy', size: '1L', price: 4.49, keywords: ['oat milk'], substitutes: ['Milk'] },
      { id: 10, name: 'Apples', brand: 'Local', category: 'Produce', size: '1kg', price: 2.99, keywords: ['apples'] },
      { id: 11, name: 'Organic Apples', brand: 'Organic India', category: 'Produce', size: '1kg', price: 4.99, keywords: ['organic', 'apples'] }
    ];

    const list = [{ id: 'l1', name: 'Bread', category: 'Bakery', quantity: 1, unit: 'loaf', productId: null, completed: false }];
    const cmpEngine = new RecommendationEngine({ getAll: () => list }, richCatalog);
    cmpEngine.setBudgetCap(4.0, 'USD');

    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    cmpEngine.history = [
      { id: 'h1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 10 * dayMs, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'h2', productId: 1, name: 'Milk', category: 'Dairy', quantity: 2, timestamp: now - 10 * dayMs + 500, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now },
      { id: 'h3', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, timestamp: now - 3 * dayMs, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now }
    ];

    // Single-product substitute comparison + grounded purchaseHistory + budgetFit
    const single = cmpEngine.compareProducts(['milk'], { now });
    assert.equal(single.status, 'ok');
    assert.equal(single.mode, 'substitutes');
    assert.deepEqual(single.items.map(i => i.name), ['Milk', 'Almond Milk', 'Oat Milk']);
    assert.equal(single.items[0].purchaseHistory.purchaseOccasions, 2);
    assert.equal(single.items[0].purchaseHistory.totalPurchases, 3);
    assert.equal(single.items[0].budgetFit.fits, true);
    assert.equal(single.items[1].budgetFit.fits, false);

    // Ambiguous query (multiple close Tea matches)
    richCatalog.products.push(
      { id: 50, name: 'Green Tea', brand: 'Lipton', category: 'Beverages', size: '25 bags', price: 3.29, keywords: ['green tea'] },
      { id: 51, name: 'Black Tea', brand: 'Tetley', category: 'Beverages', size: '25 bags', price: 2.99, keywords: ['black tea'] }
    );
    const ambiguous = cmpEngine.compareProducts(['tea', 'milk']);
    assert.equal(ambiguous.status, 'ambiguous');
    assert.ok(ambiguous.message.includes('matches multiple products'));

    // Unknown product
    const unknown = cmpEngine.compareProducts(['unicorn cheese', 'milk']);
    assert.equal(unknown.status, 'unknown');
    assert.ok(unknown.message.includes('Could not find'));

    // Same product
    const same = cmpEngine.compareProducts(['milk', 'milk']);
    assert.equal(same.status, 'same_product');

    // No substitutes (isolated category with no substitutes)
    richCatalog.products.push(
      { id: 60, name: 'Saffron', brand: 'SpiceCo', category: 'Spices', size: '5g', price: 14.99, keywords: ['saffron'] }
    );
    const noSubs = cmpEngine.compareProducts(['saffron']);
    assert.equal(noSubs.status, 'no_substitutes');
  });

  it('App comparison command routing handles natural-language queries without intercepting normal list commands', async () => {
    const prevDoc = global.document;
    global.document = { addEventListener: () => {} };
    try {
      const { App } = await import('../public/js/app.js');
      const list = [];
      const spoken = [];
      let renderedComparison = null;
      const mockApp = {
        shoppingList: {
          getAll: () => list,
          add(item) {
            list.push(item);
            return item;
          }
        },
        productCatalog: catalog,
        recommendationEngine: engine,
        ui: {
          formatPrice: usd => `$${Number(usd).toFixed(2)}`,
          render() {},
          renderComparison(comp) { renderedComparison = comp; },
          hideComparison() { renderedComparison = null; },
          showToast() {}
        },
        speak(msg) { spoken.push(msg); },
        clearCompleted() {},
        clearList() {},
        _parseComparisonCommand: App.prototype._parseComparisonCommand,
        _formatComparisonSpokenSummary: App.prototype._formatComparisonSpokenSummary
      };

      // Parse all supported comparison phrasings
      assert.deepEqual(App.prototype._parseComparisonCommand.call(mockApp, 'compare milk and almond milk'), ['milk', 'almond milk']);
      assert.deepEqual(App.prototype._parseComparisonCommand.call(mockApp, 'milk vs almond milk'), ['milk', 'almond milk']);
      assert.deepEqual(App.prototype._parseComparisonCommand.call(mockApp, 'which is cheaper, milk or almond milk?'), ['milk', 'almond milk']);
      assert.deepEqual(App.prototype._parseComparisonCommand.call(mockApp, 'is milk cheaper than almond milk?'), ['milk', 'almond milk']);
      assert.deepEqual(App.prototype._parseComparisonCommand.call(mockApp, "what's the difference between milk and almond milk"), ['milk', 'almond milk']);
      assert.deepEqual(App.prototype._parseComparisonCommand.call(mockApp, 'alternatives to milk'), ['milk']);
      assert.deepEqual(App.prototype._parseComparisonCommand.call(mockApp, 'compare milk'), ['milk']);

      // Unrelated "or" commands must NOT be intercepted
      assert.equal(App.prototype._parseComparisonCommand.call(mockApp, 'add milk or bread'), null);
      assert.equal(App.prototype.handleMetaCommand.call(mockApp, 'add milk or bread'), false);

      // End-to-end meta command renders comparison and speaks summary
      assert.equal(App.prototype.handleMetaCommand.call(mockApp, 'which is cheaper, milk or almond milk?'), true);
      assert.equal(renderedComparison.status, 'ok');
      assert.ok(spoken.at(-1).includes('Milk'));
      assert.ok(spoken.at(-1).includes('30.1%'));

      // Explicit Add prevents duplicates and records zero purchase history
      const historyBefore = engine.history.length;
      assert.equal(App.prototype.addComparisonProduct.call(mockApp, catalog.products[0]), true);
      assert.equal(App.prototype.addComparisonProduct.call(mockApp, catalog.products[0]), false);
      assert.equal(list.length, 1);
      assert.equal(engine.history.length, historyBefore);

      App.prototype.closeComparison.call(mockApp);
      assert.equal(renderedComparison, null);
    } finally {
      if (prevDoc === undefined) delete global.document;
      else global.document = prevDoc;
    }
  });
});

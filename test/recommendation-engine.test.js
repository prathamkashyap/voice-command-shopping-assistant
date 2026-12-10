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

  it('suggests frequently purchased items that are not already on the list', () => {
    engine.recordPurchase([{ name: 'Milk', category: 'Dairy', productId: 1 }]);
    engine.recordPurchase([{ name: 'Milk', category: 'Dairy', productId: 1 }]);

    const suggestions = engine.getSuggestions();
    const milk = suggestions.find(s => s.product?.name === 'Milk');

    assert.ok(milk);
    assert.equal(milk.type, 'history');
    assert.equal(milk.reason, 'You buy this often');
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
});

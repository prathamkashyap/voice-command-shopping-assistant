import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProductCatalog } from '../public/js/product-catalog.js';
import { ShoppingList } from '../public/js/shopping-list.js';
import { RecommendationEngine } from '../public/js/recommendation-engine.js';
import { WeeklyOfferEngine, getOfferWeekWindow } from '../public/js/offer-engine.js';
import { NotificationManager } from '../public/js/notification-manager.js';

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function createSampleCatalog() {
  const catalog = new ProductCatalog();
  catalog.products = [
    {
      id: 1,
      name: 'Milk',
      category: 'Dairy',
      brand: 'Organic Valley',
      size: '1L',
      price: 4.0,
      keywords: ['milk'],
      substitutes: [],
      regional: {
        IN: { price: 70, currency: 'INR', brand: 'Amul', size: '1L' },
      },
    },
    { id: 2, name: 'Bread', category: 'Bakery', brand: 'Artisan', size: '400g', price: 3.0, keywords: ['bread'], substitutes: [] },
    { id: 3, name: 'Apples', category: 'Produce', brand: 'FreshFarms', size: '1kg', price: 5.0, keywords: ['apples'], substitutes: [] },
    { id: 4, name: 'Bananas', category: 'Produce', brand: 'Dole', size: '1kg', price: 2.5, keywords: ['bananas'], substitutes: [] },
    { id: 5, name: 'Coffee', category: 'Beverages', brand: 'Roasters', size: '250g', price: 8.0, keywords: ['coffee'], substitutes: [] },
    { id: 6, name: 'Pasta', category: 'Pantry', brand: 'Barilla', size: '500g', price: 2.2, keywords: ['pasta'], substitutes: [] },
    { id: 7, name: 'Yogurt', category: 'Dairy', brand: 'Chobani', size: '500g', price: 4.5, keywords: ['yogurt'], substitutes: [] },
    { id: 8, name: 'Olive Oil', category: 'Pantry', brand: 'Bertolli', size: '500ml', price: 9.0, keywords: ['olive oil'], substitutes: [] },
  ];
  return catalog;
}

describe('WeeklyOfferEngine', () => {
  it('computes Monday-Sunday ISO week windows deterministically', () => {
    const wed = Date.UTC(2026, 11, 16, 12, 0, 0); // Wed Dec 16, 2026
    const win = getOfferWeekWindow(wed);
    assert.equal(win.startDate, '2026-12-14');
    assert.equal(win.endDate, '2026-12-20');
    assert.equal(win.weekKey, '2026-W51');
    assert.equal(win.daysRemaining, 4);
  });

  it('generates deterministic weekly spotlight offers that rotate across weeks and support regional pricing', () => {
    const catalog = createSampleCatalog();
    const engine = new WeeklyOfferEngine(catalog);

    const w51a = engine.getWeeklyOffers({ regionCode: 'US', weekKey: '2026-W51' });
    const w51b = engine.getWeeklyOffers({ regionCode: 'US', weekKey: '2026-W51' });
    assert.deepEqual(
      w51a.map((o) => [o.productId, o.discountPct, o.isWeeklySpotlight]),
      w51b.map((o) => [o.productId, o.discountPct, o.isWeeklySpotlight])
    );

    const spotlights = w51a.filter((o) => o.isWeeklySpotlight);
    assert.equal(spotlights.length, 4);

    // Core staple deal (Milk) remains present
    const milkOffer = w51a.find((o) => o.name === 'Milk');
    assert.ok(milkOffer);
    assert.equal(milkOffer.isCoreDeal, true);
    assert.equal(milkOffer.badge, '15% OFF');

    // Regional native pricing for IN
    const inOffers = engine.getWeeklyOffers({ regionCode: 'IN', weekKey: '2026-W51' });
    const inMilk = inOffers.find((o) => o.name === 'Milk');
    assert.equal(inMilk.currency, 'INR');
    assert.equal(inMilk.offerNativePrice, 70);
    assert.equal(inMilk.isSampleUsdFallback, false);

    // Week rotation changes spotlight selection
    const w52 = engine.getWeeklyOffers({ regionCode: 'US', weekKey: '2026-W52' });
    const w51Ids = w51a.filter((o) => o.isWeeklySpotlight).map((o) => `${o.productId}:${o.discountPct}`);
    const w52Ids = w52.filter((o) => o.isWeeklySpotlight).map((o) => `${o.productId}:${o.discountPct}`);
    assert.notDeepEqual(w51Ids, w52Ids);
  });

  it('matches weekly offers against active basket items and replenishment reminders', () => {
    const catalog = createSampleCatalog();
    const storage = createMemoryStorage();
    const list = new ShoppingList();
    list.items = [
      { id: 'i1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 2, unit: '1L', completed: false },
      { id: 'i2', productId: 4, name: 'Bananas', category: 'Produce', quantity: 1, unit: '1kg', completed: true },
    ];

    const fakeRecEngine = {
      getReplenishmentReminders: () => [
        { productKey: 'bread', productId: 2, name: 'Bread', dueStatus: 'overdue', reason: 'Overdue by 2 days' },
      ],
    };

    const offerEngine = new WeeklyOfferEngine(catalog);
    const matched = offerEngine.getMatchedWeeklyOffers({
      shoppingList: list,
      recommendationEngine: fakeRecEngine,
      regionCode: 'US',
      weekKey: '2026-W51',
    });

    assert.equal(matched.matchedOnListCount, 1);
    assert.equal(matched.matchedRestockCount, 1);
    assert.ok(matched.potentialSavingsUsd > 0);
    assert.equal(matched.offers[0].matchType, 'on_list');
    assert.equal(matched.offers[0].name, 'Milk');
    assert.equal(matched.offers[1].matchType, 'restock_due');
    assert.equal(matched.offers[1].name, 'Bread');
    // Completed item (Bananas) is not counted as on_list
    const bananaOffer = matched.offers.find((o) => o.name === 'Bananas');
    if (bananaOffer) {
      assert.notEqual(bananaOffer.matchType, 'on_list');
    }
    assert.ok(storage);
  });
});

describe('NotificationManager', () => {
  it('aggregates restock, offer, and budget notifications and persists read/dismissed state', () => {
    const catalog = createSampleCatalog();
    const storage = createMemoryStorage();
    const list = new ShoppingList();
    list.items = [
      { id: 'i1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', completed: false },
    ];
    const recEngine = new RecommendationEngine(list, catalog);
    recEngine.setBudgetCap(3.0, 'USD');

    const fakeRecEngine = {
      getReplenishmentReminders: () => [
        { productKey: 'bread', productId: 2, name: 'Bread', dueStatus: 'overdue', intervalDays: 5, reason: 'Bought every 5 days' },
      ],
      getBudgetSummary: () => recEngine.getBudgetSummary(),
    };

    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const offerEngine = new WeeklyOfferEngine(catalog, { nowFn: () => now });
    const manager = new NotificationManager({
      shoppingList: list,
      recommendationEngine: fakeRecEngine,
      offerEngine,
      storage,
      nowFn: () => now,
    });

    const notifs = manager.getNotifications({ regionCode: 'US', currencyCode: 'USD' });
    assert.ok(notifs.some((n) => n.type === 'restock'));
    assert.ok(notifs.some((n) => n.type === 'offer'));
    assert.ok(notifs.some((n) => n.type === 'budget'));
    assert.equal(manager.getUnreadCount(), notifs.length);

    // Mark one read
    manager.markRead(notifs[0].id);
    assert.equal(manager.getUnreadCount(), notifs.length - 1);

    // Dismiss one
    manager.dismiss(notifs[1].id);
    const afterDismiss = manager.getNotifications();
    assert.equal(afterDismiss.length, notifs.length - 1);

    // Persistence across new NotificationManager instance
    const reloaded = new NotificationManager({
      shoppingList: list,
      recommendationEngine: fakeRecEngine,
      offerEngine,
      storage,
      nowFn: () => now,
    });
    assert.equal(reloaded.getNotifications().length, notifs.length - 1);
    assert.equal(reloaded.getUnreadCount(), notifs.length - 2);

    reloaded.markAllRead();
    assert.equal(reloaded.getUnreadCount(), 0);

    reloaded.clearAll();
    assert.equal(reloaded.getNotifications().length, 0);
  });

  it('recovers gracefully from malformed storage and supports browser notification opt-in', async () => {
    const catalog = createSampleCatalog();
    const storage = createMemoryStorage({
      voice_shopping_notifications_v1: '{not valid json',
    });
    const list = new ShoppingList();
    list.items = [{ id: 'i1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', completed: false }];
    const offerEngine = new WeeklyOfferEngine(catalog);
    const manager = new NotificationManager({ shoppingList: list, offerEngine, storage });

    assert.equal(manager.isBrowserAlertsEnabled(), false);

    const originalNotification = globalThis.Notification;
    const sentNotifications = [];
    class FakeNotification {
      static permission = 'default';
      static async requestPermission() {
        FakeNotification.permission = 'granted';
        return 'granted';
      }
      constructor(title, opts) {
        sentNotifications.push({ title, opts });
      }
    }
    globalThis.Notification = FakeNotification;

    try {
      const res = await manager.requestBrowserPermission();
      assert.equal(res.enabled, true);
      assert.equal(res.permission, 'granted');

      const sentCount = await manager.dispatchBrowserNotifications();
      assert.ok(sentCount >= 1);
      assert.equal(sentNotifications.length, sentCount);

      // Deduplication prevents re-sending the same high-priority alerts
      const secondSend = await manager.dispatchBrowserNotifications();
      assert.equal(secondSend, 0);
    } finally {
      if (originalNotification === undefined) {
        delete globalThis.Notification;
      } else {
        globalThis.Notification = originalNotification;
      }
    }
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PairingManager,
  PAIRING_ROLES,
  DEFAULT_PAIRING_ROLE,
  normalizePairingRole
} from '../public/js/pairing-manager.js';
import { SyncManager } from '../public/js/sync-manager.js';
import { App } from '../public/js/app.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    }
  };
}

function createFakeFirestore() {
  const docs = new Map();
  const makeRef = (...segments) => ({ path: segments.join('/'), id: segments[segments.length - 1] });
  return {
    docs,
    api: {
      collection(_db, ...segments) {
        return { path: segments.join('/') };
      },
      doc(base, ...segments) {
        if (base && typeof base.path === 'string') {
          return makeRef(base.path, ...segments);
        }
        return makeRef(...segments);
      },
      serverTimestamp() {
        return { _methodName: 'serverTimestamp' };
      },
      async setDoc(ref, data, options = {}) {
        const existing = docs.get(ref.path) || {};
        docs.set(ref.path, options.merge ? { ...existing, ...data } : { ...data });
      },
      async updateDoc(ref, data) {
        if (!docs.has(ref.path)) {
          const err = new Error('Not found');
          err.code = 'not-found';
          throw err;
        }
        docs.set(ref.path, { ...docs.get(ref.path), ...data });
      },
      async getDoc(ref) {
        const val = docs.get(ref.path);
        return {
          exists: () => val !== undefined,
          data: () => val
        };
      },
      async getDocs(colRef) {
        const prefix = `${colRef.path}/`;
        const entries = [];
        for (const [path, data] of docs.entries()) {
          if (path.startsWith(prefix) && !path.slice(prefix.length).includes('/')) {
            const id = path.slice(prefix.length);
            entries.push({ id, data: () => data });
          }
        }
        return {
          forEach(cb) {
            entries.forEach(cb);
          }
        };
      },
      async deleteDoc(ref) {
        docs.delete(ref.path);
      },
      async runTransaction(_db, fn) {
        const tx = {
          async get(ref) {
            const val = docs.get(ref.path);
            return { exists: () => val !== undefined, data: () => val };
          },
          set(ref, data) {
            docs.set(ref.path, { ...data });
          },
          update(ref, data) {
            const existing = docs.get(ref.path) || {};
            docs.set(ref.path, { ...existing, ...data });
          },
          delete(ref) {
            docs.delete(ref.path);
          }
        };
        return fn(tx);
      }
    }
  };
}

test('Stage 7 — PairingManager roles, claim, listMembers normalization, and updateMemberRole', async () => {
  assert.deepEqual(PAIRING_ROLES, ['editor', 'viewer']);
  assert.equal(DEFAULT_PAIRING_ROLE, 'editor');
  assert.equal(normalizePairingRole('viewer'), 'viewer');
  assert.equal(normalizePairingRole('editor'), 'editor');
  assert.equal(normalizePairingRole('unknown'), 'editor');
  assert.equal(normalizePairingRole(null), 'editor');

  const { docs, api } = createFakeFirestore();
  const host = new PairingManager({ loadFirestore: async () => api });
  const guest = new PairingManager({ loadFirestore: async () => api });

  const created = await host.createCode({ db: {}, authUid: 'owner-1', role: 'viewer' });
  assert.equal(created.role, 'viewer');
  assert.equal(docs.get(`pairings/${created.code}`).role, 'viewer');

  const claimed = await guest.claimCode({
    db: {},
    authUid: 'guest-1',
    code: created.code,
    deviceLabel: 'Kitchen iPad'
  });
  assert.equal(claimed.ownerId, 'owner-1');
  assert.equal(claimed.role, 'viewer');

  // Add a legacy member without a role field
  docs.set('users/owner-1/members/legacy-2', { joinedAt: 1000 });

  const members = await host.listMembers({ db: {}, authUid: 'owner-1' });
  const guestMember = members.find(m => m.uid === 'guest-1');
  const legacyMember = members.find(m => m.uid === 'legacy-2');
  assert.equal(guestMember.role, 'viewer');
  assert.equal(guestMember.deviceLabel, 'Kitchen iPad');
  assert.equal(legacyMember.role, 'editor');

  const updated = await host.updateMemberRole({
    db: {},
    authUid: 'owner-1',
    memberUid: 'guest-1',
    role: 'editor'
  });
  assert.equal(updated.role, 'editor');
  assert.equal(docs.get('users/owner-1/members/guest-1').role, 'editor');

  await assert.rejects(
    () => host.updateMemberRole({ db: {}, authUid: 'owner-1', memberUid: 'guest-1', role: 'admin' }),
    /Role must be editor or viewer/
  );
});

test('Stage 7 — SyncManager read-only viewer guards, offline preference queue, LWW, and revocation', async () => {
  const prevStorage = globalThis.localStorage;
  const memStorage = createMemoryStorage();
  globalThis.localStorage = memStorage;

  try {
    const { docs, api } = createFakeFirestore();
    let appendCalled = 0;
    const fakeOutbox = {
      async append() {
        appendCalled += 1;
        return [];
      }
    };
    const sync = new SyncManager({
      loadFirestore: async () => api,
      outbox: fakeOutbox
    });
    sync.enabled = true;
    sync.authUid = 'guest-1';
    sync.userId = 'owner-1';
    sync.db = {};
    sync.isOnline = true;
    sync._setRole('viewer');

    assert.equal(sync.isReadOnly(), true);
    assert.equal(await sync.syncItems([{ id: 'i1', name: 'Milk' }], []), false);
    assert.equal(await sync.syncHistory([{ id: 'h1', name: 'Milk' }], []), false);
    assert.equal(await sync.syncPreferences({ region: 'IN', currency: 'INR' }), false);
    assert.equal(appendCalled, 0);

    // Switch to editor and test offline queue + online flush
    sync._setRole('editor');
    assert.equal(sync.isReadOnly(), false);

    sync.isOnline = false;
    assert.equal(await sync.syncPreferences({
      region: 'IN',
      currency: 'INR',
      budgetCap: { schemaVersion: 2, amount: 2500, currency: 'INR', region: 'IN', capUsd: 30 },
      updatedAt: 5000
    }), true);
    assert.ok(memStorage.getItem('voice_shopping_pending_prefs_owner-1'));
    assert.equal(docs.has('users/owner-1/settings/preferences'), false);

    // Pending local prefs block remote overwrite until flushed
    const receivedPrefs = [];
    sync.onPreferencesChange(prefs => receivedPrefs.push(prefs));
    sync.handleRemotePreferences({ region: 'UK', currency: 'GBP', updatedAt: 6000 });
    assert.equal(receivedPrefs.length, 0);

    // Come back online and flush pending preferences
    sync.isOnline = true;
    assert.equal(await sync.flushPendingPreferences(), true);
    assert.equal(memStorage.getItem('voice_shopping_pending_prefs_owner-1'), null);
    const savedPrefs = docs.get('users/owner-1/settings/preferences');
    assert.equal(savedPrefs.region, 'IN');
    assert.equal(savedPrefs.currency, 'INR');
    assert.equal(savedPrefs.budgetCap.amount, 2500);
    assert.equal(savedPrefs.updatedBy, 'guest-1');

    // Now remote preferences apply in LWW order
    sync.handleRemotePreferences({ region: 'EU', currency: 'EUR', updatedAt: 7000 });
    assert.equal(receivedPrefs.length, 1);
    assert.equal(receivedPrefs[0].region, 'EU');
    sync.handleRemotePreferences({ region: 'US', currency: 'USD', updatedAt: 6500 });
    assert.equal(receivedPrefs.length, 1);

    // Revocation clears paired owner, fires callback, and re-initializes
    let revokedCount = 0;
    let reinitCount = 0;
    sync.onRevoked(() => {
      revokedCount += 1;
    });
    sync.init = async () => {
      reinitCount += 1;
      return true;
    };
    await sync.handleMembershipRevoked();
    assert.equal(revokedCount, 1);
    assert.equal(reinitCount, 1);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('Stage 7 — App.applyRemotePreferences & viewer read-only mutation guards', async () => {
  const regionCalls = [];
  const currencyCalls = [];
  const toasts = [];
  const budgetCapCalls = [];
  let clearCapCalls = 0;
  let renderCalls = 0;
  let syncInputCalls = 0;
  let listRenderCalls = 0;
  let searchCalls = 0;

  const mockApp = {
    syncManager: {
      isEnabled: () => true,
      isReadOnly: () => true
    },
    ui: {
      currentLanguage: 'en-US',
      currentRegion: 'US',
      currentCurrency: 'USD',
      _fxMeta: null,
      setRegion(region, opts) {
        regionCalls.push({ region, opts });
        this.currentRegion = region;
      },
      setCurrency(currency, opts) {
        currencyCalls.push({ currency, opts });
        this.currentCurrency = currency;
      },
      syncBudgetCapInput(opts) {
        syncInputCalls += 1;
        return opts;
      },
      render() {
        renderCalls += 1;
      },
      renderShoppingList() {
        listRenderCalls += 1;
      },
      showToast(msg, type) {
        toasts.push({ msg, type });
      }
    },
    recommendationEngine: {
      setBudgetCap(amount, currency, opts) {
        budgetCapCalls.push({ amount, currency, opts });
      },
      clearBudgetCap() {
        clearCapCalls += 1;
      }
    },
    shoppingList: {
      items: [{ id: '1', name: 'Milk' }],
      toggleCompleted() {
        throw new Error('Should not mutate when read-only');
      },
      incrementQuantity() {
        throw new Error('Should not mutate when read-only');
      },
      clearCompleted() {
        throw new Error('Should not mutate when read-only');
      },
      clear() {
        throw new Error('Should not mutate when read-only');
      }
    },
    async searchProducts() {
      searchCalls += 1;
    },
    speak() {}
  };

  // Remote preferences apply cleanly without triggering syncRemote write-back
  App.prototype.applyRemotePreferences.call(mockApp, {
    region: 'IN',
    currency: 'INR',
    budgetCap: { amount: 4000, currency: 'INR', region: 'IN' },
    updatedAt: 12345
  });
  assert.deepEqual(regionCalls, [{ region: 'IN', opts: { syncRemote: false } }]);
  assert.deepEqual(currencyCalls, [{ currency: 'INR', opts: { syncRemote: false } }]);
  assert.equal(budgetCapCalls.length, 1);
  assert.equal(budgetCapCalls[0].amount, 4000);
  assert.equal(syncInputCalls, 1);
  assert.equal(renderCalls, 1);

  App.prototype.applyRemotePreferences.call(mockApp, { budgetCap: null });
  assert.equal(clearCapCalls, 1);

  // Read-only viewer guards block mutations but allow search
  await App.prototype.executeIntent.call(mockApp, { action: 'add', items: [{ item: 'Bread' }] });
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].type, 'warning');

  await App.prototype.executeIntent.call(mockApp, { action: 'search', searchFilters: { query: 'milk' } });
  assert.equal(searchCalls, 1);

  App.prototype.toggleItemCompleted.call(mockApp, '1');
  assert.equal(listRenderCalls, 1);
  App.prototype.adjustQuantity.call(mockApp, '1', 1);
  App.prototype.clearCompleted.call(mockApp);
  App.prototype.clearList.call(mockApp);
  assert.equal(toasts.length, 5);
});

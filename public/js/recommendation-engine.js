const HISTORY_KEY = 'voice_shopping_history';
const BASKET_KEY = 'voice_shopping_basket_id';
const DEFAULT_MAX_HISTORY = 50;

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `hist_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizePositiveNumber(value, fallback = 1) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

export function normalizeHistoryEntry(entry, index = 0) {
  if (!entry || typeof entry !== 'object' || !entry.name) return null;

  const isLegacy = entry.verified !== true && entry.source !== 'verified' && entry.status !== 'purchased' && entry.status !== 'reverted';
  const timestamp = Number.isFinite(Number(entry.timestamp)) ? Number(entry.timestamp) : Date.now();
  const updatedAt = Number.isFinite(Number(entry.updatedAt)) ? Number(entry.updatedAt) : timestamp;
  const slug = String(entry.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24) || 'item';

  return {
    id: typeof entry.id === 'string' && entry.id ? entry.id : `legacy_${index}_${timestamp}_${slug}`,
    itemId: entry.itemId ?? null,
    productId: entry.productId ?? null,
    name: String(entry.name).trim(),
    category: entry.category || 'Other',
    quantity: normalizePositiveNumber(entry.quantity, 1),
    unit: entry.unit ?? null,
    unitPrice: typeof entry.unitPrice === 'number' && Number.isFinite(entry.unitPrice) ? entry.unitPrice : null,
    estimatedTotal: typeof entry.estimatedTotal === 'number' && Number.isFinite(entry.estimatedTotal) ? entry.estimatedTotal : null,
    timestamp,
    basketId: entry.basketId ?? null,
    status: entry.status || (isLegacy ? 'legacy' : 'purchased'),
    source: entry.source === 'verified' || entry.source === 'legacy'
      ? entry.source
      : (isLegacy ? 'legacy' : 'verified'),
    verified: !isLegacy,
    deleted: entry.deleted === true || entry.status === 'reverted',
    updatedAt
  };
}

export class RecommendationEngine {
  constructor(shoppingList, productCatalog, { syncManager = null, maxHistoryEntries = DEFAULT_MAX_HISTORY } = {}) {
    this.shoppingList = shoppingList;
    this.productCatalog = productCatalog;
    this.syncManager = syncManager;
    this.maxHistoryEntries = maxHistoryEntries;
    this.accountOwner = null;
    this.currentBasketId = this.loadBasketId();
    this.history = this.loadHistory();
  }

  loadBasketId() {
    try {
      const existing = localStorage.getItem(BASKET_KEY);
      if (existing) return existing;
      const created = makeId();
      localStorage.setItem(BASKET_KEY, created);
      return created;
    } catch {
      return makeId();
    }
  }

  startNewBasket() {
    this.currentBasketId = makeId();
    if (this.accountOwner === null) {
      try {
        localStorage.setItem(BASKET_KEY, this.currentBasketId);
      } catch {
        // Ignore storage errors
      }
    }
    return this.currentBasketId;
  }

  getCurrentBasketId() {
    if (!this.currentBasketId) {
      this.currentBasketId = makeId();
    }
    return this.currentBasketId;
  }

  loadHistory() {
    try {
      const stored = localStorage.getItem(HISTORY_KEY);
      const parsed = stored ? JSON.parse(stored) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((entry, idx) => normalizeHistoryEntry(entry, idx))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  saveHistory() {
    if (this.accountOwner !== null) return;
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history.slice(-this.maxHistoryEntries)));
    } catch (e) {
      console.error('Failed to save history:', e);
    }
  }

  enterAccount(owner, accountHistory = []) {
    this.accountOwner = owner;
    const normalized = Array.isArray(accountHistory)
      ? accountHistory.map((entry, idx) => normalizeHistoryEntry(entry, idx)).filter(Boolean)
      : [];
    this.history = normalized;
    this.currentBasketId = makeId();
  }

  leaveAccount() {
    if (this.accountOwner === null) return false;
    this.accountOwner = null;
    this.currentBasketId = this.loadBasketId();
    this.history = this.loadHistory();
    return true;
  }

  applyRemoteHistory(remoteEvents = [], { replace = false } = {}) {
    if (!Array.isArray(remoteEvents)) return;
    if (replace) {
      this.history = remoteEvents
        .map((entry, idx) => normalizeHistoryEntry(entry, idx))
        .filter(Boolean)
        .sort((a, b) => a.timestamp - b.timestamp);
      return;
    }
    const byId = new Map(this.history.map(entry => [entry.id, entry]));
    for (let i = 0; i < remoteEvents.length; i += 1) {
      const normalized = normalizeHistoryEntry(remoteEvents[i], i);
      if (!normalized) continue;
      const existing = byId.get(normalized.id);
      if (!existing || normalized.updatedAt >= existing.updatedAt) {
        byId.set(normalized.id, normalized);
      }
    }
    this.history = [...byId.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  async syncHistory(changedEvents = [], deletedIds = []) {
    if (this.accountOwner !== null && this.syncManager?.isEnabled?.() &&
        this.syncManager.getUserId?.() === this.accountOwner &&
        typeof this.syncManager.syncHistory === 'function') {
      try {
        await this.syncManager.syncHistory(changedEvents, deletedIds);
      } catch (e) {
        console.warn('Firestore history sync failed:', e);
      }
    }
  }

  _resolveCatalogDetails(item) {
    if (!this.productCatalog) return { product: null, unitPrice: null, estimatedTotal: null };
    const product = item.productId != null && typeof this.productCatalog.getById === 'function'
      ? this.productCatalog.getById(item.productId)
      : (typeof this.productCatalog.findBestMatch === 'function' ? this.productCatalog.findBestMatch(item.name) : null);

    const unitPrice = typeof product?.price === 'number' && Number.isFinite(product.price)
      ? product.price
      : (typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) ? item.unitPrice : null);

    let estimatedTotal = null;
    if (typeof this.productCatalog.estimateItemPrice === 'function') {
      const estimated = this.productCatalog.estimateItemPrice(item, product);
      if (typeof estimated === 'number' && Number.isFinite(estimated)) {
        estimatedTotal = estimated;
      }
    } else if (unitPrice !== null) {
      estimatedTotal = Number((unitPrice * normalizePositiveNumber(item.quantity, 1)).toFixed(2));
    }

    return { product, unitPrice, estimatedTotal };
  }

  _buildPurchaseEvent(item, basketId = this.getCurrentBasketId()) {
    const now = Date.now();
    const { product, unitPrice, estimatedTotal } = this._resolveCatalogDetails(item);
    return {
      id: makeId(),
      itemId: item.id ?? null,
      productId: product?.id ?? item.productId ?? null,
      name: String(item.name).trim(),
      category: item.category || product?.category || 'Other',
      quantity: normalizePositiveNumber(item.quantity, 1),
      unit: item.unit ?? product?.size ?? null,
      unitPrice,
      estimatedTotal,
      timestamp: Number.isFinite(Number(item.timestamp)) ? Number(item.timestamp) : now,
      basketId,
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false,
      updatedAt: now
    };
  }

  _hasActiveCompletion(itemId, basketId) {
    if (!itemId) return false;
    return this.history.some(entry =>
      entry.itemId === itemId &&
      entry.basketId === basketId &&
      entry.verified === true &&
      entry.status === 'purchased' &&
      !entry.deleted
    );
  }

  recordCompletion(item) {
    if (!item?.name) return null;
    const basketId = item.basketId || this.getCurrentBasketId();
    if (item.id && this._hasActiveCompletion(item.id, basketId)) {
      return null;
    }

    const event = this._buildPurchaseEvent(item, basketId);
    this.history.push(event);
    this.saveHistory();
    this.syncHistory([event], []);
    return event;
  }

  revertCompletion(itemId) {
    if (!itemId) return null;
    const basketId = this.getCurrentBasketId();
    let targetIndex = -1;
    for (let i = this.history.length - 1; i >= 0; i -= 1) {
      const entry = this.history[i];
      if (entry.itemId === itemId && entry.verified === true && entry.status === 'purchased' && !entry.deleted) {
        if (entry.basketId === basketId) {
          targetIndex = i;
          break;
        }
        if (targetIndex === -1) targetIndex = i;
      }
    }
    if (targetIndex === -1) return null;

    const updated = {
      ...this.history[targetIndex],
      status: 'reverted',
      deleted: true,
      updatedAt: Date.now()
    };
    this.history[targetIndex] = updated;
    this.saveHistory();
    this.syncHistory([], [updated.id]);
    return updated;
  }

  recordPurchase(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const basketId = this.getCurrentBasketId();
    const recorded = [];

    for (const item of items) {
      if (!item?.name) continue;
      if (item.id && this._hasActiveCompletion(item.id, item.basketId || basketId)) {
        continue;
      }
      const event = this._buildPurchaseEvent(item, item.basketId || basketId);
      this.history.push(event);
      recorded.push(event);
    }

    if (recorded.length > 0) {
      this.saveHistory();
      this.syncHistory(recorded, []);
    }
    return recorded;
  }

  getVerifiedPurchases() {
    return this.history.filter(entry =>
      entry.verified === true && entry.status === 'purchased' && !entry.deleted
    );
  }

  getAllHistory({ includeReverted = false } = {}) {
    return this.history.filter(entry => includeReverted || (!entry.deleted && entry.status !== 'reverted'));
  }

  getSuggestions() {
    const suggestions = [];
    const currentItems = this.shoppingList.getAll();
    const currentNames = new Set(currentItems.map(i => i.name.toLowerCase()));
    const seen = new Set();

    const addSuggestion = (entry) => {
      const key = (entry.product.name || '').toLowerCase();
      if (!key || currentNames.has(key) || seen.has(key)) return;
      seen.add(key);
      suggestions.push(entry);
    };

    const frequentItems = this.getFrequentItems();
    for (const item of frequentItems) {
      if (!currentNames.has(item.name.toLowerCase())) {
        const product = (item.productId != null && this.productCatalog.getById(item.productId)) ||
                       this.productCatalog.findBestMatch(item.name);
        if (product) {
          addSuggestion({
            type: 'history',
            product,
            reason: item.count >= 2 ? 'You buy this often' : 'Bought recently — reorder?'
          });
        }
      }
    }

    const seasonalItems = this.productCatalog.getSeasonal();
    for (const product of seasonalItems.slice(0, 2)) {
      addSuggestion({
        type: 'seasonal',
        product,
        reason: 'In season now'
      });
    }

    for (const item of currentItems) {
      const substitutes = this.productCatalog.getSubstitutes(item.name);
      for (const sub of substitutes.slice(0, 1)) {
        if (!currentNames.has(sub.name.toLowerCase())) {
          addSuggestion({
            type: 'substitute',
            product: sub,
            reason: `Healthy alternative for ${item.name}`
          });
          break;
        }
      }
    }

    return suggestions.slice(0, 4);
  }

  getFrequentItems({ includeLegacy = false } = {}) {
    const counts = {};
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const source = includeLegacy ? this.getAllHistory() : this.getVerifiedPurchases();
    const recent = source.filter(h => h.timestamp >= cutoff);

    for (const h of recent) {
      const key = h.name.toLowerCase();
      if (!counts[key]) {
        counts[key] = {
          count: 0,
          totalQuantity: 0,
          name: h.name,
          category: h.category,
          productId: h.productId,
          lastPurchasedAt: h.timestamp
        };
      }
      counts[key].count += 1;
      counts[key].totalQuantity += normalizePositiveNumber(h.quantity, 1);
      if (h.timestamp > counts[key].lastPurchasedAt) {
        counts[key].lastPurchasedAt = h.timestamp;
      }
    }

    return Object.values(counts)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
  }
}

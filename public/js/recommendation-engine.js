const HISTORY_KEY = 'voice_shopping_history';
const BASKET_KEY = 'voice_shopping_basket_id';
const DEFAULT_MAX_HISTORY = 50;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_DAYS = 30;
const INCONSISTENCY_CV_THRESHOLD = 0.5;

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

function normalizeProductName(name) {
  return String(name || '').toLowerCase().trim().replace(/\s+/g, ' ');
}

function roundTo(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function computeMedian(sortedValues) {
  if (!sortedValues.length) return null;
  const mid = Math.floor(sortedValues.length / 2);
  if (sortedValues.length % 2 === 1) return sortedValues[mid];
  return (sortedValues[mid - 1] + sortedValues[mid]) / 2;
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
    unit: itemUnitOrNull(entry.unit),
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

function itemUnitOrNull(unit) {
  return unit ?? null;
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
      entry &&
      entry.verified === true &&
      entry.source === 'verified' &&
      entry.status === 'purchased' &&
      entry.deleted !== true &&
      typeof entry.timestamp === 'number' &&
      Number.isFinite(entry.timestamp) &&
      entry.timestamp > 0
    );
  }

  getAllHistory({ includeReverted = false } = {}) {
    return this.history.filter(entry => includeReverted || (!entry.deleted && entry.status !== 'reverted'));
  }

  getProductIdentity(entry) {
    if (!entry || typeof entry !== 'object') return null;
    if (entry.productId !== null && entry.productId !== undefined && entry.productId !== '') {
      return `catalog:${String(entry.productId).trim()}`;
    }
    const normalizedName = normalizeProductName(entry.name);
    if (!normalizedName) return null;
    return `custom:${normalizedName}`;
  }

  getVerifiedPurchaseOccasions({ includeLegacy = false } = {}) {
    const source = includeLegacy
      ? this.getAllHistory().filter(entry => typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp) && entry.timestamp > 0)
      : this.getVerifiedPurchases();

    const products = new Map();

    for (const entry of source) {
      const productKey = this.getProductIdentity(entry);
      if (!productKey) continue;

      if (!products.has(productKey)) {
        products.set(productKey, {
          productKey,
          productId: entry.productId ?? null,
          name: entry.name,
          category: entry.category || 'Other',
          rawEventCount: 0,
          totalQuantity: 0,
          occasionsByKey: new Map()
        });
      }

      const group = products.get(productKey);
      group.rawEventCount += 1;
      const qty = normalizePositiveNumber(entry.quantity, 1);
      group.totalQuantity = roundTo(group.totalQuantity + qty, 2);

      const occasionKey = typeof entry.basketId === 'string' && entry.basketId.trim()
        ? `basket:${entry.basketId.trim()}`
        : `nobasket:${entry.id || entry.timestamp}`;

      const existingOccasion = group.occasionsByKey.get(occasionKey);
      if (existingOccasion) {
        existingOccasion.quantity = roundTo(existingOccasion.quantity + qty, 2);
        existingOccasion.timestamp = Math.max(existingOccasion.timestamp, entry.timestamp);
        existingOccasion.eventCount += 1;
      } else {
        group.occasionsByKey.set(occasionKey, {
          occasionKey,
          basketId: entry.basketId ?? null,
          timestamp: entry.timestamp,
          quantity: qty,
          eventCount: 1
        });
      }
    }

    const result = new Map();
    for (const [productKey, group] of products.entries()) {
      const occasions = [...group.occasionsByKey.values()].sort((a, b) => a.timestamp - b.timestamp);
      result.set(productKey, {
        productKey,
        productId: group.productId,
        name: group.name,
        category: group.category,
        rawEventCount: group.rawEventCount,
        totalQuantity: group.totalQuantity,
        occasions
      });
    }
    return result;
  }

  _computeIntervalStats(occasions) {
    const intervals = [];
    for (let i = 1; i < occasions.length; i += 1) {
      const diffDays = (occasions[i].timestamp - occasions[i - 1].timestamp) / MS_PER_DAY;
      if (Number.isFinite(diffDays) && diffDays > 0) {
        intervals.push(diffDays);
      }
    }

    if (intervals.length === 0) {
      return {
        intervals: [],
        intervalCount: 0,
        averageIntervalDays: null,
        medianIntervalDays: null,
        coefficientOfVariation: null,
        isInconsistent: false
      };
    }

    const sorted = [...intervals].sort((a, b) => a - b);
    const sum = intervals.reduce((acc, val) => acc + val, 0);
    const avg = sum / intervals.length;
    const median = computeMedian(sorted);

    let coefficientOfVariation = null;
    let isInconsistent = false;
    if (intervals.length >= 2 && avg > 0) {
      const variance = intervals.reduce((acc, val) => acc + ((val - avg) ** 2), 0) / intervals.length;
      const stddev = Math.sqrt(variance);
      coefficientOfVariation = roundTo(stddev / avg, 3);
      isInconsistent = coefficientOfVariation >= INCONSISTENCY_CV_THRESHOLD;
    }

    return {
      intervals: sorted.map(v => roundTo(v, 2)),
      intervalCount: intervals.length,
      averageIntervalDays: roundTo(avg, 2),
      medianIntervalDays: roundTo(median, 2),
      coefficientOfVariation,
      isInconsistent
    };
  }

  _determineConfidence(occasionCount, isInconsistent) {
    if (occasionCount <= 0) return 'none';
    if (occasionCount === 1) return 'historical';
    if (occasionCount === 2) return 'low';
    if (isInconsistent) return 'low';
    return occasionCount >= 4 ? 'high' : 'medium';
  }

  _computeRecencyMetrics({
    occasionCount,
    lastPurchasedAt,
    medianIntervalDays,
    confidence,
    isInconsistent,
    windowDays,
    now
  }) {
    if (occasionCount <= 0 || !Number.isFinite(lastPurchasedAt)) {
      return {
        daysSinceLastPurchase: null,
        dueRatio: null,
        recencyScore: 0,
        isDueSoon: false,
        isOverdue: false
      };
    }

    const daysSinceLastPurchase = Math.max(0, roundTo((now - lastPurchasedAt) / MS_PER_DAY, 2));

    if (occasionCount === 1 || !medianIntervalDays || medianIntervalDays <= 0) {
      const freshness = Math.max(0, 1 - daysSinceLastPurchase / Math.max(1, windowDays));
      return {
        daysSinceLastPurchase,
        dueRatio: null,
        recencyScore: Math.round(15 + 25 * freshness),
        isDueSoon: false,
        isOverdue: false
      };
    }

    const dueRatio = roundTo(daysSinceLastPurchase / medianIntervalDays, 2);
    let urgency;
    if (dueRatio < 0.5) {
      urgency = 0.15 + 0.35 * (dueRatio / 0.5);
    } else if (dueRatio <= 1.0) {
      urgency = 0.5 + 0.35 * ((dueRatio - 0.5) / 0.5);
    } else {
      urgency = 0.85 + 0.15 * Math.min(1, (dueRatio - 1.0) / 0.5);
    }

    const frequencyFactor = Math.min(1, occasionCount / 5);
    const confidenceWeight = confidence === 'high' ? 1.0 : confidence === 'medium' ? 0.92 : 0.72;
    const recencyScore = Math.min(100, Math.max(1, Math.round(100 * urgency * (0.7 + 0.3 * frequencyFactor) * confidenceWeight)));
    const isDueSoon = !isInconsistent && dueRatio >= 0.85 && dueRatio < 1.15;
    const isOverdue = !isInconsistent && confidence !== 'low' && dueRatio >= 1.15;

    return {
      daysSinceLastPurchase,
      dueRatio,
      recencyScore,
      isDueSoon,
      isOverdue
    };
  }

  _buildRecommendationReason(stats, windowDays = DEFAULT_WINDOW_DAYS) {
    const label = stats.name;
    if (stats.purchaseOccasions <= 0) {
      return null;
    }
    if (stats.confidence === 'historical' || stats.purchaseOccasions === 1) {
      return `Purchased ${label} once recently — reorder?`;
    }
    if (stats.isInconsistent) {
      return `You have purchased ${label} ${stats.purchaseOccasions} times with varying intervals.`;
    }
    if (stats.confidence === 'low' || stats.purchaseOccasions === 2) {
      if (stats.medianIntervalDays !== null) {
        const days = Math.max(1, Math.round(stats.medianIntervalDays));
        return `Purchased ${label} twice (~${days}-day preliminary interval).`;
      }
      return `You have purchased ${label} twice recently.`;
    }
    if (stats.isOverdue && stats.medianIntervalDays !== null) {
      const days = Math.max(1, Math.round(stats.medianIntervalDays));
      return `You usually purchase ${label} every ${days} days — you may be due to restock.`;
    }
    if (stats.isDueSoon && stats.medianIntervalDays !== null) {
      const days = Math.max(1, Math.round(stats.medianIntervalDays));
      return `You usually purchase ${label} every ${days} days.`;
    }
    if (stats.purchasesInWindow >= 2) {
      return `You have purchased ${label} ${stats.purchasesInWindow} times in the last ${windowDays} days.`;
    }
    if (stats.medianIntervalDays !== null) {
      const days = Math.max(1, Math.round(stats.medianIntervalDays));
      return `You usually purchase ${label} every ${days} days.`;
    }
    return `You have purchased ${label} ${stats.purchaseOccasions} times.`;
  }

  _isItemOnCurrentList(entry) {
    const currentItems = this.shoppingList?.getAll?.() || [];
    const targetKey = this.getProductIdentity(entry);
    const targetName = normalizeProductName(entry.name);

    return currentItems.some(item => {
      if (entry.productId != null && item.productId != null && String(entry.productId) === String(item.productId)) {
        return true;
      }
      if (targetKey && this.getProductIdentity(item) === targetKey) {
        return true;
      }
      return normalizeProductName(item.name) === targetName;
    });
  }

  getAllProductStats({ includeLegacy = false, windowDays = DEFAULT_WINDOW_DAYS, now = Date.now() } = {}) {
    const safeWindowDays = normalizePositiveNumber(windowDays, DEFAULT_WINDOW_DAYS);
    const cutoff = now - safeWindowDays * MS_PER_DAY;
    const grouped = this.getVerifiedPurchaseOccasions({ includeLegacy });
    const statsList = [];

    for (const group of grouped.values()) {
      const { occasions } = group;
      if (!occasions.length) continue;

      const purchaseOccasions = occasions.length;
      const purchasesInWindow = occasions.filter(o => o.timestamp >= cutoff).length;
      const firstPurchasedAt = occasions[0].timestamp;
      const lastPurchasedAt = occasions[occasions.length - 1].timestamp;
      const intervalStats = this._computeIntervalStats(occasions);
      const confidence = this._determineConfidence(purchaseOccasions, intervalStats.isInconsistent);
      const recency = this._computeRecencyMetrics({
        occasionCount: purchaseOccasions,
        lastPurchasedAt,
        medianIntervalDays: intervalStats.medianIntervalDays,
        confidence,
        isInconsistent: intervalStats.isInconsistent,
        windowDays: safeWindowDays,
        now
      });

      const stats = {
        productKey: group.productKey,
        productId: group.productId,
        name: group.name,
        category: group.category,
        count: purchasesInWindow,
        totalPurchases: group.rawEventCount,
        purchaseOccasions,
        purchasesInWindow,
        totalQuantity: group.totalQuantity,
        firstPurchasedAt,
        lastPurchasedAt,
        daysSinceLastPurchase: recency.daysSinceLastPurchase,
        averageIntervalDays: intervalStats.averageIntervalDays,
        medianIntervalDays: intervalStats.medianIntervalDays,
        intervalCount: intervalStats.intervalCount,
        coefficientOfVariation: intervalStats.coefficientOfVariation,
        isInconsistent: intervalStats.isInconsistent,
        confidence,
        recencyScore: recency.recencyScore,
        dueRatio: recency.dueRatio,
        isDueSoon: recency.isDueSoon,
        isOverdue: recency.isOverdue,
        windowDays: safeWindowDays
      };
      stats.reason = this._buildRecommendationReason(stats, safeWindowDays);
      statsList.push(stats);
    }

    return statsList;
  }

  getProductPurchaseStats(productOrKey, options = {}) {
    const key = typeof productOrKey === 'string'
      ? productOrKey
      : this.getProductIdentity(productOrKey);
    if (!key) return null;

    const allStats = this.getAllProductStats(options);
    return allStats.find(item => item.productKey === key) || null;
  }

  getFrequentItems({
    includeLegacy = false,
    windowDays = DEFAULT_WINDOW_DAYS,
    limit = 5,
    excludeCurrentList = true,
    now = Date.now()
  } = {}) {
    const stats = this.getAllProductStats({ includeLegacy, windowDays, now })
      .filter(item => item.purchasesInWindow > 0)
      .filter(item => !excludeCurrentList || !this._isItemOnCurrentList(item));

    return stats
      .sort((a, b) =>
        (b.recencyScore - a.recencyScore) ||
        (b.purchasesInWindow - a.purchasesInWindow) ||
        (b.lastPurchasedAt - a.lastPurchasedAt) ||
        a.name.localeCompare(b.name)
      )
      .slice(0, Math.max(0, limit));
  }

  getSuggestions({ now = Date.now(), windowDays = DEFAULT_WINDOW_DAYS } = {}) {
    const suggestions = [];
    const currentItems = this.shoppingList.getAll();
    const currentNames = new Set(currentItems.map(i => normalizeProductName(i.name)));
    const seen = new Set();

    const addSuggestion = (entry) => {
      const key = normalizeProductName(entry.product?.name);
      if (!key || currentNames.has(key) || seen.has(key)) return;
      seen.add(key);
      suggestions.push(entry);
    };

    const frequentItems = this.getFrequentItems({
      includeLegacy: false,
      windowDays,
      limit: 5,
      excludeCurrentList: true,
      now
    });

    for (const item of frequentItems) {
      const product = (item.productId != null && this.productCatalog.getById(item.productId)) ||
                     this.productCatalog.findBestMatch(item.name);
      if (product) {
        addSuggestion({
          type: 'history',
          product,
          reason: item.reason,
          metadata: {
            productKey: item.productKey,
            purchaseOccasions: item.purchaseOccasions,
            purchasesInWindow: item.purchasesInWindow,
            lastPurchasedAt: item.lastPurchasedAt,
            medianIntervalDays: item.medianIntervalDays,
            averageIntervalDays: item.averageIntervalDays,
            daysSinceLastPurchase: item.daysSinceLastPurchase,
            confidence: item.confidence,
            recencyScore: item.recencyScore,
            dueRatio: item.dueRatio,
            isDueSoon: item.isDueSoon,
            isOverdue: item.isOverdue
          }
        });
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
        if (!currentNames.has(normalizeProductName(sub.name))) {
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
}

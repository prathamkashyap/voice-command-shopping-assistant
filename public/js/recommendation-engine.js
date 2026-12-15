import {
  CURRENCIES,
  convertToUsd,
  convertFromUsd,
  convertCurrency,
  getCurrencyConfig,
  getDefaultRegionForCurrency,
  getRegionConfig,
  formatMoney,
  formatMessage,
  translate,
} from './i18n.js';

const HISTORY_KEY = 'voice_shopping_history';
const BASKET_KEY = 'voice_shopping_basket_id';
const REMINDER_STATE_KEY = 'voice_shopping_replenishment_reminders';
const BUDGET_CAP_KEY = 'voice_shopping_budget_cap';
const DEFAULT_NEAR_LIMIT_RATIO = 0.15;
const DEFAULT_MAX_HISTORY = 50;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_DAYS = 30;
const INCONSISTENCY_CV_THRESHOLD = 0.5;
const DEFAULT_UNBASKETED_TRIP_GAP_MS = 2 * 60 * 60 * 1000;
const DEFAULT_CROSS_DEVICE_WINDOW_MS = 30 * 60 * 1000;
const DEFAULT_MIN_TOTAL_TRIPS = 3;
const DEFAULT_MIN_PAIR_TRIPS = 2;
const DEFAULT_MIN_CONFIDENCE = 0.35;
const DEFAULT_MIN_LIFT = 1.2;
const DEFAULT_DUE_SOON_DAYS = 3;
const DEFAULT_SNOOZE_DAYS = 3;
const MAX_SNOOZE_DAYS = 90;
const DEFAULT_MAX_REMINDERS = 5;

function normalizeNonNegativeNumber(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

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
    this.reminderState = this.loadReminderState();
    this.budgetCap = this.loadBudgetCap();
    this.dismissedSuggestions = new Set();
    this.weeklyPlan = null;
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

  _getReminderStorageKey() {
    return this.accountOwner !== null
      ? `${REMINDER_STATE_KEY}:${this.accountOwner}`
      : REMINDER_STATE_KEY;
  }

  loadReminderState() {
    const result = new Map();
    try {
      const raw = localStorage.getItem(this._getReminderStorageKey());
      if (!raw) return result;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
      for (const [productKey, entry] of Object.entries(parsed)) {
        if (!productKey || !entry || typeof entry !== 'object') continue;
        const status = entry.status;
        if (status !== 'dismissed' && status !== 'snoozed' && status !== 'added') continue;
        const actionAt = Number(entry.actionAt);
        const lastPurchasedAtAtAction = Number(entry.lastPurchasedAtAtAction);
        const snoozeUntil = entry.snoozeUntil == null ? null : Number(entry.snoozeUntil);
        if (!Number.isFinite(actionAt) || !Number.isFinite(lastPurchasedAtAtAction)) continue;
        if (status === 'snoozed' && (!Number.isFinite(snoozeUntil) || snoozeUntil <= 0)) continue;
        result.set(productKey, {
          productKey,
          status,
          actionAt,
          lastPurchasedAtAtAction,
          snoozeUntil: status === 'snoozed' ? snoozeUntil : null
        });
      }
    } catch {
      // Ignore storage read errors
    }
    return result;
  }

  saveReminderState() {
    try {
      const serialized = Object.fromEntries(this.reminderState.entries());
      localStorage.setItem(this._getReminderStorageKey(), JSON.stringify(serialized));
    } catch (e) {
      console.error('Failed to save reminder state:', e);
    }
  }

  _getBudgetCapStorageKey() {
    return this.accountOwner !== null
      ? `${BUDGET_CAP_KEY}:${this.accountOwner}`
      : BUDGET_CAP_KEY;
  }

  loadBudgetCap() {
    try {
      const raw = localStorage.getItem(this._getBudgetCapStorageKey());
      if (!raw) return null;
      const trimmed = raw.trim();
      if (!trimmed) return null;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = Number(trimmed);
      }

      if (typeof parsed === 'number') {
        if (this.accountOwner !== null) return null;
        if (!Number.isFinite(parsed) || parsed <= 0) return null;
        const updatedAt = Date.now();
        return {
          schemaVersion: 2,
          amount: parsed,
          currency: 'USD',
          region: 'US',
          capUsd: roundTo(parsed, 6),
          fxSnapshot: {
            base: 'USD',
            quote: 'USD',
            rate: 1,
            source: 'legacy-migration',
            asOf: new Date(updatedAt).toISOString().slice(0, 10),
            freshness: 'built-in',
          },
          updatedAt,
          enteredAmount: parsed,
          enteredCurrency: 'USD',
        };
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const rawCurrency = typeof (parsed.currency || parsed.enteredCurrency) === 'string'
        ? (parsed.currency || parsed.enteredCurrency).trim().toUpperCase()
        : 'USD';
      const currencyCfg = getCurrencyConfig(rawCurrency) || CURRENCIES.USD;
      const currency = currencyCfg.code;
      const rawCapUsd = Number(parsed.capUsd);
      const rawAmount = Number(parsed.amount ?? parsed.enteredAmount);
      const hasValidAmount = Number.isFinite(rawAmount) && rawAmount > 0;
      const hasValidCapUsd = Number.isFinite(rawCapUsd) && rawCapUsd > 0;
      if (!hasValidAmount && !hasValidCapUsd) return null;

      const amount = hasValidAmount
        ? rawAmount
        : convertFromUsd(rawCapUsd, currency) ?? roundTo(rawCapUsd, currencyCfg.decimals ?? 2);
      const capUsd = hasValidCapUsd
        ? roundTo(rawCapUsd, 6)
        : convertToUsd(amount, currency);
      if (!Number.isFinite(capUsd) || capUsd <= 0) return null;

      const region = getRegionConfig(parsed.region)?.code || getDefaultRegionForCurrency(currency) || 'US';
      const updatedAt = Number(parsed.updatedAt);
      const safeUpdatedAt = Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now();
      const rawFx = parsed.fxSnapshot && typeof parsed.fxSnapshot === 'object' ? parsed.fxSnapshot : null;
      const fxSnapshot = rawFx ? {
        base: rawFx.base || 'USD',
        quote: rawFx.quote || currency,
        rate: Number.isFinite(Number(rawFx.rate)) && Number(rawFx.rate) > 0 ? Number(rawFx.rate) : Number(currencyCfg.rate),
        source: rawFx.source || 'built-in',
        asOf: rawFx.asOf || new Date(safeUpdatedAt).toISOString().slice(0, 10),
        freshness: rawFx.freshness || 'built-in',
      } : {
        base: 'USD',
        quote: currency,
        rate: Number(currencyCfg.rate),
        source: parsed.schemaVersion === 2 ? 'built-in' : 'm2-migration',
        asOf: new Date(safeUpdatedAt).toISOString().slice(0, 10),
        freshness: 'built-in',
      };

      return {
        schemaVersion: 2,
        amount,
        currency,
        region,
        capUsd,
        fxSnapshot,
        updatedAt: safeUpdatedAt,
        enteredAmount: amount,
        enteredCurrency: currency,
      };
    } catch {
      return null;
    }
  }

  saveBudgetCap() {
    try {
      const key = this._getBudgetCapStorageKey();
      if (!this.budgetCap) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, JSON.stringify(this.budgetCap));
      }
    } catch (e) {
      console.error('Failed to save budget cap:', e);
    }
  }

  setBudgetCap(amount, currencyCode = 'USD', { rates = CURRENCIES, region = null, fxMeta = null, now = Date.now() } = {}) {
    const numericAmount = typeof amount === 'string' ? Number(amount.trim()) : Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new Error('Budget cap must be a finite positive number.');
    }
    const normalizedCode = typeof currencyCode === 'string' ? currencyCode.trim().toUpperCase() : '';
    const cfg = getCurrencyConfig(normalizedCode, rates);
    if (!cfg) {
      throw new Error(`Exchange rate unavailable for currency: ${currencyCode}`);
    }
    const capUsd = convertToUsd(numericAmount, normalizedCode, rates);
    if (capUsd === null || !Number.isFinite(capUsd) || capUsd <= 0) {
      throw new Error(`Exchange rate unavailable for currency: ${currencyCode}`);
    }
    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const resolvedRegion = getRegionConfig(region)?.code || getDefaultRegionForCurrency(normalizedCode) || 'US';
    this.budgetCap = {
      schemaVersion: 2,
      amount: numericAmount,
      currency: normalizedCode,
      region: resolvedRegion,
      capUsd,
      fxSnapshot: {
        base: 'USD',
        quote: normalizedCode,
        rate: Number(cfg.rate),
        source: fxMeta?.source || 'built-in',
        asOf: fxMeta?.date || new Date(safeNow).toISOString().slice(0, 10),
        freshness: fxMeta?.status || 'built-in',
      },
      updatedAt: safeNow,
      enteredAmount: numericAmount,
      enteredCurrency: normalizedCode,
    };
    this.saveBudgetCap();
    return this.getBudgetCap();
  }

  clearBudgetCap() {
    this.budgetCap = null;
    this.saveBudgetCap();
    return true;
  }

  getBudgetCap() {
    if (!this.budgetCap) return null;
    return {
      ...this.budgetCap,
      fxSnapshot: this.budgetCap.fxSnapshot ? { ...this.budgetCap.fxSnapshot } : null,
    };
  }

  getBudgetCapUsd({ rates = CURRENCIES } = {}) {
    if (!this.budgetCap) return null;
    if (Number.isFinite(this.budgetCap.amount) && this.budgetCap.amount > 0 && this.budgetCap.currency) {
      const liveUsd = convertToUsd(this.budgetCap.amount, this.budgetCap.currency, rates);
      if (liveUsd !== null && Number.isFinite(liveUsd) && liveUsd > 0) {
        return liveUsd;
      }
    }
    return this.budgetCap.capUsd ?? null;
  }

  getBudgetCapInCurrency(currencyCode = 'USD', { rates = CURRENCIES } = {}) {
    if (!this.budgetCap) return null;
    const targetCode = typeof currencyCode === 'string' ? currencyCode.trim().toUpperCase() : 'USD';
    const targetCfg = getCurrencyConfig(targetCode, rates);
    if (!targetCfg) return null;
    if (this.budgetCap.currency === targetCode && Number.isFinite(this.budgetCap.amount) && this.budgetCap.amount > 0) {
      return Number(this.budgetCap.amount.toFixed(targetCfg.decimals ?? 2));
    }
    if (Number.isFinite(this.budgetCap.amount) && this.budgetCap.amount > 0 && this.budgetCap.currency) {
      const converted = convertCurrency(this.budgetCap.amount, this.budgetCap.currency, targetCode, rates);
      if (converted !== null) return converted;
    }
    return convertFromUsd(this.budgetCap.capUsd, targetCode, rates);
  }

  enterAccount(owner, accountHistory = []) {
    this.accountOwner = owner;
    const normalized = Array.isArray(accountHistory)
      ? accountHistory.map((entry, idx) => normalizeHistoryEntry(entry, idx)).filter(Boolean)
      : [];
    this.history = normalized;
    this.currentBasketId = makeId();
    this.reminderState = this.loadReminderState();
    this.budgetCap = this.loadBudgetCap();
    this.dismissedSuggestions = new Set();
    this.weeklyPlan = null;
  }

  leaveAccount() {
    if (this.accountOwner === null) return false;
    this.accountOwner = null;
    this.currentBasketId = this.loadBasketId();
    this.history = this.loadHistory();
    this.reminderState = this.loadReminderState();
    this.budgetCap = this.loadBudgetCap();
    this.dismissedSuggestions = new Set();
    this.weeklyPlan = null;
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

  _getProductPriceUsd(product) {
    const effective = this.productCatalog?.getEffectivePriceUsd?.(product);
    if (typeof effective === 'number' && Number.isFinite(effective) && effective > 0) {
      return effective;
    }
    return typeof product?.price === 'number' && Number.isFinite(product.price) && product.price > 0
      ? product.price
      : null;
  }

  _getProductSize(product) {
    return this.productCatalog?.getDefaultSize?.(product) || product?.size || null;
  }

  _getProductBrand(product) {
    return this.productCatalog?.getEffectiveBrand?.(product) || product?.brand || null;
  }

  _resolveCatalogDetails(item) {
    if (!this.productCatalog) return { product: null, unitPrice: null, estimatedTotal: null };
    const product = item.productId != null && typeof this.productCatalog.getById === 'function'
      ? this.productCatalog.getById(item.productId)
      : (typeof this.productCatalog.findBestMatch === 'function' ? this.productCatalog.findBestMatch(item.name) : null);

    const effectivePrice = this._getProductPriceUsd(product);
    const unitPrice = effectivePrice !== null
      ? effectivePrice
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
      unit: item.unit ?? this._getProductSize(product) ?? null,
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

  getShoppingTrips({
    windowDays = null,
    now = Date.now(),
    tripGapMs = DEFAULT_UNBASKETED_TRIP_GAP_MS,
    crossDeviceWindowMs = DEFAULT_CROSS_DEVICE_WINDOW_MS
  } = {}) {
    const safeTripGapMs = normalizeNonNegativeNumber(tripGapMs, DEFAULT_UNBASKETED_TRIP_GAP_MS);
    const safeCrossDeviceWindowMs = normalizeNonNegativeNumber(crossDeviceWindowMs, DEFAULT_CROSS_DEVICE_WINDOW_MS);
    const safeWindowDays = windowDays !== null && windowDays !== undefined
      ? normalizePositiveNumber(windowDays, null)
      : null;
    const cutoff = safeWindowDays !== null ? now - safeWindowDays * MS_PER_DAY : null;

    const verified = this.getVerifiedPurchases()
      .filter(entry => cutoff === null || entry.timestamp >= cutoff)
      .sort((a, b) =>
        (a.timestamp - b.timestamp) ||
        String(a.id || '').localeCompare(String(b.id || '')) ||
        String(a.name || '').localeCompare(String(b.name || ''))
      );

    if (verified.length === 0) return [];

    const basketMap = new Map();
    const unbasketedEvents = [];

    for (const entry of verified) {
      const basketId = typeof entry.basketId === 'string' ? entry.basketId.trim() : '';
      if (basketId) {
        if (!basketMap.has(basketId)) {
          basketMap.set(basketId, {
            basketId,
            startTimestamp: entry.timestamp,
            endTimestamp: entry.timestamp,
            events: []
          });
        }
        const cluster = basketMap.get(basketId);
        cluster.startTimestamp = Math.min(cluster.startTimestamp, entry.timestamp);
        cluster.endTimestamp = Math.max(cluster.endTimestamp, entry.timestamp);
        cluster.events.push(entry);
      } else {
        unbasketedEvents.push(entry);
      }
    }

    const sortedBasketClusters = [...basketMap.values()].sort((a, b) =>
      (a.startTimestamp - b.startTimestamp) || a.basketId.localeCompare(b.basketId)
    );

    const basketTrips = [];
    let activeBasketTrip = null;

    for (const cluster of sortedBasketClusters) {
      if (
        activeBasketTrip &&
        cluster.startTimestamp >= activeBasketTrip.anchorTimestamp &&
        (cluster.startTimestamp - activeBasketTrip.anchorTimestamp) <= safeCrossDeviceWindowMs
      ) {
        activeBasketTrip.endTimestamp = Math.max(activeBasketTrip.endTimestamp, cluster.endTimestamp);
        activeBasketTrip.basketIds.push(cluster.basketId);
        activeBasketTrip.events.push(...cluster.events);
      } else {
        activeBasketTrip = {
          anchorTimestamp: cluster.startTimestamp,
          startTimestamp: cluster.startTimestamp,
          endTimestamp: cluster.endTimestamp,
          basketIds: [cluster.basketId],
          hasUnbasketed: false,
          events: [...cluster.events]
        };
        basketTrips.push(activeBasketTrip);
      }
    }

    // Assign unbasketed events to an existing basket trip only if strictly forward from its anchor
    // and within tripGapMs, without ever merging two separate basket trips together.
    const remainingUnbasketed = [];
    for (const event of unbasketedEvents) {
      let targetTrip = null;
      for (let i = basketTrips.length - 1; i >= 0; i -= 1) {
        const trip = basketTrips[i];
        if (
          event.timestamp >= trip.anchorTimestamp &&
          (event.timestamp - trip.endTimestamp) <= safeTripGapMs
        ) {
          targetTrip = trip;
          break;
        }
      }
      if (targetTrip) {
        targetTrip.endTimestamp = Math.max(targetTrip.endTimestamp, event.timestamp);
        targetTrip.hasUnbasketed = true;
        targetTrip.events.push(event);
      } else {
        remainingUnbasketed.push(event);
      }
    }

    const unbasketedTrips = [];
    let activeUnbasketedTrip = null;

    for (const event of remainingUnbasketed) {
      if (
        activeUnbasketedTrip &&
        event.timestamp >= activeUnbasketedTrip.anchorTimestamp &&
        (event.timestamp - activeUnbasketedTrip.anchorTimestamp) <= safeTripGapMs
      ) {
        activeUnbasketedTrip.endTimestamp = Math.max(activeUnbasketedTrip.endTimestamp, event.timestamp);
        activeUnbasketedTrip.events.push(event);
      } else {
        activeUnbasketedTrip = {
          anchorTimestamp: event.timestamp,
          startTimestamp: event.timestamp,
          endTimestamp: event.timestamp,
          basketIds: [],
          hasUnbasketed: true,
          events: [event]
        };
        unbasketedTrips.push(activeUnbasketedTrip);
      }
    }

    const allRawTrips = [...basketTrips, ...unbasketedTrips];
    const finalizedTrips = [];

    for (const rawTrip of allRawTrips) {
      const itemsByKey = new Map();
      const sortedEvents = [...rawTrip.events].sort((a, b) =>
        (a.timestamp - b.timestamp) || String(a.id || '').localeCompare(String(b.id || ''))
      );

      for (const entry of sortedEvents) {
        const productKey = this.getProductIdentity(entry);
        if (!productKey) continue;
        const qty = normalizePositiveNumber(entry.quantity, 1);

        if (!itemsByKey.has(productKey)) {
          itemsByKey.set(productKey, {
            productKey,
            productId: entry.productId ?? null,
            name: entry.name,
            category: entry.category || 'Other',
            quantity: qty,
            eventCount: 1,
            firstTimestamp: entry.timestamp,
            lastTimestamp: entry.timestamp
          });
        } else {
          const existing = itemsByKey.get(productKey);
          existing.quantity = roundTo(existing.quantity + qty, 2);
          existing.eventCount += 1;
          existing.firstTimestamp = Math.min(existing.firstTimestamp, entry.timestamp);
          existing.lastTimestamp = Math.max(existing.lastTimestamp, entry.timestamp);
        }
      }

      if (itemsByKey.size === 0) continue;

      const basketIds = [...new Set(rawTrip.basketIds)].sort();
      const firstId = sortedEvents[0]?.id || String(rawTrip.startTimestamp);
      const tripId = basketIds.length > 0
        ? `basket:${basketIds.join('+')}`
        : `inferred:${rawTrip.startTimestamp}:${firstId}`;

      const productKeys = [...itemsByKey.keys()].sort();
      finalizedTrips.push({
        tripId,
        inferred: basketIds.length === 0 || basketIds.length > 1 || rawTrip.hasUnbasketed,
        basketIds,
        startTimestamp: rawTrip.startTimestamp,
        endTimestamp: rawTrip.endTimestamp,
        eventCount: sortedEvents.length,
        productKeys,
        items: productKeys.map(key => itemsByKey.get(key))
      });
    }

    return finalizedTrips.sort((a, b) =>
      (a.startTimestamp - b.startTimestamp) || a.tripId.localeCompare(b.tripId)
    );
  }

  getCooccurrenceStats({
    windowDays = null,
    now = Date.now(),
    tripGapMs = DEFAULT_UNBASKETED_TRIP_GAP_MS,
    crossDeviceWindowMs = DEFAULT_CROSS_DEVICE_WINDOW_MS,
    minTotalTrips = DEFAULT_MIN_TOTAL_TRIPS,
    minPairTrips = DEFAULT_MIN_PAIR_TRIPS,
    minConfidence = DEFAULT_MIN_CONFIDENCE,
    minLift = DEFAULT_MIN_LIFT
  } = {}) {
    const safeMinTotalTrips = normalizePositiveNumber(minTotalTrips, DEFAULT_MIN_TOTAL_TRIPS);
    const safeMinPairTrips = normalizePositiveNumber(minPairTrips, DEFAULT_MIN_PAIR_TRIPS);
    const safeMinConfidence = normalizeNonNegativeNumber(minConfidence, DEFAULT_MIN_CONFIDENCE);
    const safeMinLift = normalizeNonNegativeNumber(minLift, DEFAULT_MIN_LIFT);

    const trips = this.getShoppingTrips({ windowDays, now, tripGapMs, crossDeviceWindowMs });
    const totalTrips = trips.length;
    const tripCounts = new Map();
    const productMeta = new Map();
    const pairCounts = new Map();

    for (const trip of trips) {
      for (const item of trip.items) {
        tripCounts.set(item.productKey, (tripCounts.get(item.productKey) || 0) + 1);
        if (!productMeta.has(item.productKey)) {
          productMeta.set(item.productKey, {
            productKey: item.productKey,
            productId: item.productId,
            name: item.name,
            category: item.category
          });
        }
      }

      const keys = trip.productKeys;
      if (keys.length < 2) continue;
      for (let i = 0; i < keys.length; i += 1) {
        for (let j = i + 1; j < keys.length; j += 1) {
          const pairKey = `${keys[i]}\u0000${keys[j]}`;
          pairCounts.set(pairKey, (pairCounts.get(pairKey) || 0) + 1);
        }
      }
    }

    const meetsMinTotalTrips = totalTrips >= safeMinTotalTrips;
    const pairs = [];
    const rulesByAnchor = new Map();

    if (!meetsMinTotalTrips || totalTrips === 0) {
      return {
        totalTrips,
        meetsMinTotalTrips,
        tripCounts,
        pairs,
        rulesByAnchor
      };
    }

    for (const [pairKey, pairTrips] of pairCounts.entries()) {
      if (pairTrips < safeMinPairTrips) continue;
      const [keyA, keyB] = pairKey.split('\u0000');
      const metaA = productMeta.get(keyA);
      const metaB = productMeta.get(keyB);
      const countA = tripCounts.get(keyA) || 0;
      const countB = tripCounts.get(keyB) || 0;
      if (!metaA || !metaB || countA <= 0 || countB <= 0) continue;

      const support = roundTo(pairTrips / totalTrips, 4);
      const rawConfidenceAB = pairTrips / countA;
      const rawBaselineB = countB / totalTrips;
      const rawLiftAB = rawBaselineB > 0 ? rawConfidenceAB / rawBaselineB : 0;

      const rawConfidenceBA = pairTrips / countB;
      const rawBaselineA = countA / totalTrips;
      const rawLiftBA = rawBaselineA > 0 ? rawConfidenceBA / rawBaselineA : 0;

      const confidenceAB = roundTo(rawConfidenceAB, 4);
      const baselineB = roundTo(rawBaselineB, 4);
      const liftAB = roundTo(rawLiftAB, 4);

      const confidenceBA = roundTo(rawConfidenceBA, 4);
      const baselineA = roundTo(rawBaselineA, 4);
      const liftBA = roundTo(rawLiftBA, 4);

      const pairRecord = {
        productKeyA: keyA,
        productKeyB: keyB,
        nameA: metaA.name,
        nameB: metaB.name,
        pairTrips,
        totalTrips,
        support,
        confidenceAtoB: confidenceAB,
        liftAtoB: liftAB,
        confidenceBtoA: confidenceBA,
        liftBtoA: liftBA
      };

      const passesAB = confidenceAB >= safeMinConfidence && liftAB >= safeMinLift;
      const passesBA = confidenceBA >= safeMinConfidence && liftBA >= safeMinLift;

      if (passesAB || passesBA) {
        pairs.push(pairRecord);
      }

      if (passesAB) {
        if (!rulesByAnchor.has(keyA)) rulesByAnchor.set(keyA, []);
        rulesByAnchor.get(keyA).push({
          anchorProductKey: keyA,
          anchorName: metaA.name,
          productKey: keyB,
          productId: metaB.productId,
          name: metaB.name,
          category: metaB.category,
          pairTrips,
          totalTrips,
          support,
          confidence: confidenceAB,
          baseline: baselineB,
          lift: liftAB
        });
      }

      if (passesBA) {
        if (!rulesByAnchor.has(keyB)) rulesByAnchor.set(keyB, []);
        rulesByAnchor.get(keyB).push({
          anchorProductKey: keyB,
          anchorName: metaB.name,
          productKey: keyA,
          productId: metaA.productId,
          name: metaA.name,
          category: metaA.category,
          pairTrips,
          totalTrips,
          support,
          confidence: confidenceBA,
          baseline: baselineA,
          lift: liftBA
        });
      }
    }

    for (const rules of rulesByAnchor.values()) {
      rules.sort((a, b) =>
        (b.lift - a.lift) ||
        (b.confidence - a.confidence) ||
        (b.pairTrips - a.pairTrips) ||
        a.name.localeCompare(b.name)
      );
    }

    pairs.sort((a, b) =>
      (b.pairTrips - a.pairTrips) ||
      (Math.max(b.liftAtoB, b.liftBtoA) - Math.max(a.liftAtoB, a.liftBtoA)) ||
      a.nameA.localeCompare(b.nameA) ||
      a.nameB.localeCompare(b.nameB)
    );

    return {
      totalTrips,
      meetsMinTotalTrips,
      tripCounts,
      pairs,
      rulesByAnchor
    };
  }

  getComplementaryItems({
    anchorItems = null,
    excludeCurrentList = true,
    limit = 3,
    windowDays = null,
    now = Date.now(),
    tripGapMs = DEFAULT_UNBASKETED_TRIP_GAP_MS,
    crossDeviceWindowMs = DEFAULT_CROSS_DEVICE_WINDOW_MS,
    minTotalTrips = DEFAULT_MIN_TOTAL_TRIPS,
    minPairTrips = DEFAULT_MIN_PAIR_TRIPS,
    minConfidence = DEFAULT_MIN_CONFIDENCE,
    minLift = DEFAULT_MIN_LIFT
  } = {}) {
    const anchors = Array.isArray(anchorItems)
      ? anchorItems
      : (this.shoppingList?.getAll?.() || []);
    if (anchors.length === 0) return [];

    const stats = this.getCooccurrenceStats({
      windowDays,
      now,
      tripGapMs,
      crossDeviceWindowMs,
      minTotalTrips,
      minPairTrips,
      minConfidence,
      minLift
    });

    if (!stats.meetsMinTotalTrips || stats.rulesByAnchor.size === 0) {
      return [];
    }

    const bestByCandidate = new Map();

    for (const anchor of anchors) {
      const anchorKey = typeof anchor === 'string'
        ? anchor
        : this.getProductIdentity(anchor);
      if (!anchorKey) continue;

      const rules = stats.rulesByAnchor.get(anchorKey) || [];
      for (const rule of rules) {
        if (excludeCurrentList && this._isItemOnCurrentList(rule)) {
          continue;
        }
        const existing = bestByCandidate.get(rule.productKey);
        const isBetter = !existing ||
          rule.lift > existing.lift ||
          (rule.lift === existing.lift && rule.confidence > existing.confidence) ||
          (rule.lift === existing.lift && rule.confidence === existing.confidence && rule.pairTrips > existing.pairTrips) ||
          (rule.lift === existing.lift && rule.confidence === existing.confidence && rule.pairTrips === existing.pairTrips &&
            rule.anchorName.localeCompare(existing.anchorName) < 0);

        if (isBetter) {
          bestByCandidate.set(rule.productKey, {
            ...rule,
            reason: `Frequently purchased together with ${rule.anchorName}.`
          });
        }
      }
    }

    return [...bestByCandidate.values()]
      .sort((a, b) =>
        (b.lift - a.lift) ||
        (b.confidence - a.confidence) ||
        (b.pairTrips - a.pairTrips) ||
        a.name.localeCompare(b.name)
      )
      .slice(0, Math.max(0, limit));
  }

  getBudgetSummary({ budgetCapUsd = undefined, nearLimitRatio = DEFAULT_NEAR_LIMIT_RATIO } = {}) {
    const explicitCap = budgetCapUsd !== undefined
      ? (Number.isFinite(Number(budgetCapUsd)) && Number(budgetCapUsd) > 0 ? Number(budgetCapUsd) : null)
      : this.getBudgetCapUsd();
    const currentItems = this.shoppingList?.getAll?.() || [];

    let estimatedTotalUsd = 0;
    let completedEstimatedTotalUsd = 0;
    let remainingListEstimatedTotalUsd = 0;
    let pricedItemCount = 0;
    let unpricedItemCount = 0;
    const unpricedItems = [];
    const unpricedItemNames = [];

    for (const item of currentItems) {
      const { estimatedTotal } = this._resolveCatalogDetails(item);
      if (estimatedTotal !== null && Number.isFinite(estimatedTotal)) {
        pricedItemCount += 1;
        estimatedTotalUsd += estimatedTotal;
        if (item.completed) {
          completedEstimatedTotalUsd += estimatedTotal;
        } else {
          remainingListEstimatedTotalUsd += estimatedTotal;
        }
      } else {
        unpricedItemCount += 1;
        unpricedItems.push({
          id: item.id ?? null,
          name: item.name,
          quantity: normalizePositiveNumber(item.quantity, 1),
          unit: item.unit ?? null,
          completed: Boolean(item.completed)
        });
        unpricedItemNames.push(item.name);
      }
    }

    estimatedTotalUsd = roundTo(estimatedTotalUsd, 6);
    completedEstimatedTotalUsd = roundTo(completedEstimatedTotalUsd, 6);
    remainingListEstimatedTotalUsd = roundTo(remainingListEstimatedTotalUsd, 6);

    let status = 'no_cap';
    let headroomUsd = null;
    let overspendUsd = 0;
    const normalizedCapUsd = explicitCap !== null ? roundTo(explicitCap, 6) : null;

    if (explicitCap !== null) {
      const diff = roundTo(explicitCap - estimatedTotalUsd, 6);
      if (diff < 0) {
        status = 'over_budget';
        headroomUsd = 0;
        overspendUsd = roundTo(Math.abs(diff), 6);
      } else if (diff <= explicitCap * nearLimitRatio) {
        status = 'near_limit';
        headroomUsd = diff;
      } else {
        status = 'under_budget';
        headroomUsd = diff;
      }
    }

    return {
      estimatedTotalUsd,
      completedEstimatedTotalUsd,
      remainingListEstimatedTotalUsd,
      budgetCapUsd: normalizedCapUsd,
      rawBudgetCapUsd: explicitCap,
      headroomUsd,
      overspendUsd,
      status,
      pricedItemCount,
      unpricedItemCount,
      unpricedItems,
      unpricedItemNames,
      totalItemCount: pricedItemCount + unpricedItemCount,
      hasUnpricedItems: unpricedItemCount > 0,
      isEstimate: true
    };
  }

  _areMeasuresCompatible(item, currentProduct, candidateProduct) {
    const parseMeasure = this.productCatalog?.parseMeasure?.bind(this.productCatalog);
    if (typeof parseMeasure !== 'function') return true;

    const currentSize = this._getProductSize(currentProduct);
    const candidateSize = this._getProductSize(candidateProduct);
    const itemMeasure = parseMeasure(item.unit) || parseMeasure(currentSize);
    const candMeasure = parseMeasure(candidateSize);

    if (itemMeasure && candMeasure) {
      return itemMeasure.dim === candMeasure.dim;
    }
    if (itemMeasure || candMeasure) {
      return false;
    }
    const curSize = String(currentSize || '').toLowerCase().trim();
    const candSize = String(candidateSize || '').toLowerCase().trim();
    return Boolean(curSize && candSize && curSize === candSize);
  }

  getBudgetSwaps({ limit = 3, minSavingsUsd = 0.01 } = {}) {
    if (!this.productCatalog || !this.shoppingList?.getAll) return [];
    const currentItems = this.shoppingList.getAll();
    const catalogProducts = typeof this.productCatalog.getAll === 'function'
      ? this.productCatalog.getAll()
      : [];
    if (currentItems.length === 0 || catalogProducts.length === 0) return [];

    const currentProductIds = new Set(
      currentItems
        .map(item => item.productId)
        .filter(id => id !== null && id !== undefined && id !== '')
        .map(id => String(id))
    );
    const currentNames = new Set(currentItems.map(item => normalizeProductName(item.name)));

    const bestSwapByItem = new Map();

    for (const item of currentItems) {
      if (item.completed) continue;
      const currentProduct = (item.productId != null && this.productCatalog.getById?.(item.productId))
        || this.productCatalog.findBestMatch?.(item.name);
      if (!currentProduct) continue;

      const currentFallbackPrice = this._getProductPriceUsd(currentProduct);
      const currentCostUsd = typeof this.productCatalog.estimateItemPrice === 'function'
        ? this.productCatalog.estimateItemPrice(item, currentProduct)
        : (currentFallbackPrice !== null ? currentFallbackPrice * normalizePositiveNumber(item.quantity, 1) : null);
      if (currentCostUsd === null || !Number.isFinite(currentCostUsd)) continue;

      const currentSubNames = new Set(
        (currentProduct.substitutes || []).map(name => normalizeProductName(name))
      );
      const currentNameNorm = normalizeProductName(currentProduct.name);

      for (const candidate of catalogProducts) {
        if (!candidate || candidate.id === currentProduct.id) continue;
        if (currentProductIds.has(String(candidate.id))) continue;
        const candNameNorm = normalizeProductName(candidate.name);
        if (!candNameNorm || currentNames.has(candNameNorm)) continue;
        if (candidate.category !== currentProduct.category) continue;

        const candSubNames = new Set(
          (candidate.substitutes || []).map(name => normalizeProductName(name))
        );
        const isComparable = currentSubNames.has(candNameNorm) || candSubNames.has(currentNameNorm);
        if (!isComparable) continue;
        if (!this._areMeasuresCompatible(item, currentProduct, candidate)) continue;

        const candidateItem = {
          ...item,
          name: candidate.name,
          productId: candidate.id
        };
        const candidateFallbackPrice = this._getProductPriceUsd(candidate);
        const candidateCostUsd = typeof this.productCatalog.estimateItemPrice === 'function'
          ? this.productCatalog.estimateItemPrice(candidateItem, candidate)
          : (candidateFallbackPrice !== null ? candidateFallbackPrice * normalizePositiveNumber(item.quantity, 1) : null);
        if (candidateCostUsd === null || !Number.isFinite(candidateCostUsd)) continue;

        const savingsUsd = roundTo(currentCostUsd - candidateCostUsd, 2);
        if (savingsUsd < minSavingsUsd) continue;

        const itemKey = item.id || `${currentNameNorm}:${item.unit || ''}`;
        const existing = bestSwapByItem.get(itemKey);
        if (!existing || savingsUsd > existing.savingsUsd ||
            (savingsUsd === existing.savingsUsd && candidate.name.localeCompare(existing.replacementProduct.name) < 0)) {
          bestSwapByItem.set(itemKey, {
            currentItem: { ...item },
            currentProduct,
            replacementProduct: candidate,
            currentCostUsd: roundTo(currentCostUsd, 2),
            replacementCostUsd: roundTo(candidateCostUsd, 2),
            savingsUsd,
            reason: `Swap ${item.name} for ${candidate.name} to save ~$${savingsUsd.toFixed(2)}`
          });
        }
      }
    }

    const dedupedByReplacement = new Map();
    for (const swap of bestSwapByItem.values()) {
      const repKey = String(swap.replacementProduct.id ?? normalizeProductName(swap.replacementProduct.name));
      const existing = dedupedByReplacement.get(repKey);
      if (!existing || swap.savingsUsd > existing.savingsUsd) {
        dedupedByReplacement.set(repKey, swap);
      }
    }

    return [...dedupedByReplacement.values()]
      .sort((a, b) => (b.savingsUsd - a.savingsUsd) || a.replacementProduct.name.localeCompare(b.replacementProduct.name))
      .slice(0, Math.max(0, limit));
  }

  getSuggestions({ now = Date.now(), windowDays = DEFAULT_WINDOW_DAYS, budgetCapUsd = undefined } = {}) {
    const suggestions = [];
    const currentItems = this.shoppingList.getAll();
    const currentNames = new Set(currentItems.map(i => normalizeProductName(i.name)));
    const seen = new Set();
    const effectiveCapUsd = budgetCapUsd !== undefined
      ? (Number.isFinite(Number(budgetCapUsd)) && Number(budgetCapUsd) > 0 ? Number(budgetCapUsd) : null)
      : this.getBudgetCapUsd();

    const addSuggestion = (entry) => {
      const key = normalizeProductName(entry.product?.name);
      if (!key || currentNames.has(key) || seen.has(key)) return false;
      seen.add(key);
      suggestions.push(entry);
      return true;
    };

    const budgetSummary = effectiveCapUsd !== null
      ? this.getBudgetSummary({ budgetCapUsd: effectiveCapUsd })
      : null;

    if (budgetSummary && (budgetSummary.status === 'near_limit' || budgetSummary.status === 'over_budget')) {
      const swaps = this.getBudgetSwaps({ limit: 2 });
      for (const swap of swaps) {
        addSuggestion({
          type: 'budget_swap',
          product: swap.replacementProduct,
          reason: `Cheaper alternative for ${swap.currentItem.name}`,
          budgetFit: 'fits',
          budgetNote: `Cheaper alternative available (saves $${swap.savingsUsd.toFixed(2)}).`,
          metadata: { swap }
        });
      }
    }

    const complementaryItems = this.getComplementaryItems({
      anchorItems: currentItems,
      excludeCurrentList: true,
      limit: 4,
      now
    });

    let complementaryAdded = 0;
    for (const item of complementaryItems) {
      if (complementaryAdded >= 2) break;
      const product = (item.productId != null && this.productCatalog.getById(item.productId)) ||
                     this.productCatalog.findBestMatch(item.name);
      if (product) {
        if (addSuggestion({
          type: 'complementary',
          product,
          reason: item.reason,
          metadata: {
            productKey: item.productKey,
            anchorProductKey: item.anchorProductKey,
            anchorName: item.anchorName,
            pairTrips: item.pairTrips,
            totalTrips: item.totalTrips,
            support: item.support,
            confidence: item.confidence,
            lift: item.lift
          }
        })) {
          complementaryAdded += 1;
        }
      }
    }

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

    if (effectiveCapUsd === null) {
      return suggestions.slice(0, 4);
    }

    const remainingBudgetUsd = roundTo(effectiveCapUsd - budgetSummary.estimatedTotalUsd, 2);

    const fitRank = { fits: 0, unpriced: 1, exceeds: 2 };
    const annotated = suggestions.map((entry, index) => {
      if (entry.budgetFit && entry.budgetNote) {
        return { entry, index };
      }
      const price = this._getProductPriceUsd(entry.product);
      let budgetFit;
      let budgetNote;
      if (price === null) {
        budgetFit = 'unpriced';
        budgetNote = 'No reliable price estimate available.';
      } else if (remainingBudgetUsd >= price) {
        budgetFit = 'fits';
        budgetNote = 'Fits within remaining budget.';
      } else {
        budgetFit = 'exceeds';
        budgetNote = 'Exceeds remaining budget.';
      }
      return {
        entry: {
          ...entry,
          budgetFit,
          budgetNote
        },
        index
      };
    });

    annotated.sort((a, b) => {
      const rankDiff = (fitRank[a.entry.budgetFit] ?? 1) - (fitRank[b.entry.budgetFit] ?? 1);
      if (rankDiff !== 0) return rankDiff;
      return a.index - b.index;
    });

    return annotated.slice(0, 4).map(item => item.entry);
  }

  _buildReplenishmentReason({ name, purchaseOccasions, medianIntervalDays, daysSinceLastPurchase, daysUntilDue, dueStatus, confidence, isInconsistent }) {
    if (purchaseOccasions <= 1 || dueStatus === 'insufficient_history') {
      return `Purchased ${name} once recently — not enough history to predict replenishment.`;
    }
    if (isInconsistent || dueStatus === 'inconsistent') {
      return `Purchase timing for ${name} varies too much to reliably predict replenishment.`;
    }
    const intervalDays = Math.max(1, Math.round(medianIntervalDays));
    const sinceDays = Math.max(0, Math.round(daysSinceLastPurchase));
    if (confidence === 'low' || purchaseOccasions === 2) {
      return `Preliminary ~${intervalDays}-day interval from 2 purchases of ${name}; more history needed for reminders.`;
    }
    if (dueStatus === 'overdue') {
      const overdueDays = Math.max(1, Math.round(Math.abs(daysUntilDue)));
      return `Usually purchased every ~${intervalDays} days. Last bought ${sinceDays} days ago (~${overdueDays} day${overdueDays === 1 ? '' : 's'} past estimated replenishment).`;
    }
    if (dueStatus === 'due_soon') {
      const remainingDays = Math.max(0, Math.round(daysUntilDue));
      if (remainingDays === 0) {
        return `Usually purchased every ~${intervalDays} days. Estimated replenishment is today.`;
      }
      return `Usually purchased every ~${intervalDays} days. Estimated replenishment in ~${remainingDays} day${remainingDays === 1 ? '' : 's'}.`;
    }
    const remainingDays = Math.max(1, Math.round(daysUntilDue));
    return `Usually purchased every ~${intervalDays} days. Estimated replenishment in ~${remainingDays} day${remainingDays === 1 ? '' : 's'}.`;
  }

  getReplenishmentPredictions({
    now = Date.now(),
    dueSoonDays = DEFAULT_DUE_SOON_DAYS,
    includeInsufficient = false,
    excludeCurrentList = false
  } = {}) {
    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const safeDueSoonDays = normalizeNonNegativeNumber(dueSoonDays, DEFAULT_DUE_SOON_DAYS);
    const statsList = this.getAllProductStats({ includeLegacy: false, now: safeNow });
    const predictions = [];

    const statusRank = { overdue: 0, due_soon: 1, upcoming: 2, low_confidence: 3, inconsistent: 4, insufficient_history: 5 };
    const confidenceRank = { high: 0, medium: 1, low: 2, historical: 3, none: 4 };

    for (const stats of statsList) {
      if (excludeCurrentList && this._isItemOnCurrentList(stats)) {
        continue;
      }

      if (stats.purchaseOccasions <= 1) {
        if (!includeInsufficient) continue;
        const entry = {
          productKey: stats.productKey,
          productId: stats.productId,
          name: stats.name,
          category: stats.category,
          purchaseOccasions: stats.purchaseOccasions,
          lastPurchasedAt: stats.lastPurchasedAt,
          daysSinceLastPurchase: stats.daysSinceLastPurchase,
          medianIntervalDays: null,
          averageIntervalDays: null,
          estimatedNextPurchaseAt: null,
          daysUntilDue: null,
          daysOverdue: 0,
          confidence: stats.confidence,
          isInconsistent: false,
          predictionStatus: 'insufficient_history',
          dueStatus: 'insufficient_history',
          isProactiveEligible: false
        };
        entry.reason = this._buildReplenishmentReason(entry);
        predictions.push(entry);
        continue;
      }

      if (stats.isInconsistent) {
        const entry = {
          productKey: stats.productKey,
          productId: stats.productId,
          name: stats.name,
          category: stats.category,
          purchaseOccasions: stats.purchaseOccasions,
          lastPurchasedAt: stats.lastPurchasedAt,
          daysSinceLastPurchase: stats.daysSinceLastPurchase,
          medianIntervalDays: stats.medianIntervalDays,
          averageIntervalDays: stats.averageIntervalDays,
          estimatedNextPurchaseAt: null,
          daysUntilDue: null,
          daysOverdue: 0,
          confidence: stats.confidence,
          isInconsistent: true,
          predictionStatus: 'suppressed',
          dueStatus: 'inconsistent',
          isProactiveEligible: false
        };
        entry.reason = this._buildReplenishmentReason(entry);
        predictions.push(entry);
        continue;
      }

      if (!stats.medianIntervalDays || stats.medianIntervalDays <= 0) {
        continue;
      }

      const estimatedNextPurchaseAt = Math.round(stats.lastPurchasedAt + stats.medianIntervalDays * MS_PER_DAY);
      const daysUntilDue = roundTo((estimatedNextPurchaseAt - safeNow) / MS_PER_DAY, 2);
      const daysOverdue = daysUntilDue < 0 ? roundTo(Math.abs(daysUntilDue), 2) : 0;

      if (stats.purchaseOccasions === 2 || stats.confidence === 'low') {
        const entry = {
          productKey: stats.productKey,
          productId: stats.productId,
          name: stats.name,
          category: stats.category,
          purchaseOccasions: stats.purchaseOccasions,
          lastPurchasedAt: stats.lastPurchasedAt,
          daysSinceLastPurchase: stats.daysSinceLastPurchase,
          medianIntervalDays: stats.medianIntervalDays,
          averageIntervalDays: stats.averageIntervalDays,
          estimatedNextPurchaseAt,
          daysUntilDue,
          daysOverdue,
          confidence: 'low',
          isInconsistent: false,
          predictionStatus: 'preliminary',
          dueStatus: 'low_confidence',
          isProactiveEligible: false
        };
        entry.reason = this._buildReplenishmentReason(entry);
        predictions.push(entry);
        continue;
      }

      let dueStatus = 'upcoming';
      if (daysUntilDue < 0) {
        dueStatus = 'overdue';
      } else if (daysUntilDue <= safeDueSoonDays) {
        dueStatus = 'due_soon';
      }

      const entry = {
        productKey: stats.productKey,
        productId: stats.productId,
        name: stats.name,
        category: stats.category,
        purchaseOccasions: stats.purchaseOccasions,
        lastPurchasedAt: stats.lastPurchasedAt,
        daysSinceLastPurchase: stats.daysSinceLastPurchase,
        medianIntervalDays: stats.medianIntervalDays,
        averageIntervalDays: stats.averageIntervalDays,
        estimatedNextPurchaseAt,
        daysUntilDue,
        daysOverdue,
        confidence: stats.confidence,
        isInconsistent: false,
        predictionStatus: stats.confidence === 'high' ? 'high_confidence' : 'medium_confidence',
        dueStatus,
        isProactiveEligible: dueStatus === 'overdue' || dueStatus === 'due_soon'
      };
      entry.reason = this._buildReplenishmentReason(entry);
      predictions.push(entry);
    }

    return predictions.sort((a, b) => {
      const rankDiff = (statusRank[a.dueStatus] ?? 99) - (statusRank[b.dueStatus] ?? 99);
      if (rankDiff !== 0) return rankDiff;
      const aDue = a.daysUntilDue ?? Number.POSITIVE_INFINITY;
      const bDue = b.daysUntilDue ?? Number.POSITIVE_INFINITY;
      if (aDue !== bDue) return aDue - bDue;
      const confDiff = (confidenceRank[a.confidence] ?? 99) - (confidenceRank[b.confidence] ?? 99);
      if (confDiff !== 0) return confDiff;
      return a.name.localeCompare(b.name);
    });
  }

  _resolveReminderTarget(productOrKey, { now = Date.now(), dueSoonDays = DEFAULT_DUE_SOON_DAYS } = {}) {
    const key = typeof productOrKey === 'string'
      ? productOrKey.trim()
      : this.getProductIdentity(productOrKey);
    if (!key) return null;
    const predictions = this.getReplenishmentPredictions({
      now,
      dueSoonDays,
      includeInsufficient: false,
      excludeCurrentList: false
    });
    const prediction = predictions.find(item => item.productKey === key) || null;
    if (!prediction) return null;
    return { productKey: key, prediction };
  }

  getReplenishmentReminders({
    now = Date.now(),
    dueSoonDays = DEFAULT_DUE_SOON_DAYS,
    limit = DEFAULT_MAX_REMINDERS,
    includeSnoozed = false,
    includeDismissed = false,
    excludeCurrentList = true
  } = {}) {
    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const safeLimit = normalizeNonNegativeNumber(limit, DEFAULT_MAX_REMINDERS);
    const predictions = this.getReplenishmentPredictions({
      now: safeNow,
      dueSoonDays,
      includeInsufficient: false,
      excludeCurrentList: false
    });

    let stateChanged = false;
    for (const prediction of predictions) {
      const existingState = this.reminderState.get(prediction.productKey);
      if (existingState && prediction.lastPurchasedAt > existingState.lastPurchasedAtAtAction) {
        this.reminderState.delete(prediction.productKey);
        stateChanged = true;
      }
    }
    if (stateChanged) {
      this.saveReminderState();
    }

    const reminders = [];
    for (const prediction of predictions) {
      if (!prediction.isProactiveEligible) continue;
      if (excludeCurrentList && this._isItemOnCurrentList(prediction)) continue;

      const state = this.reminderState.get(prediction.productKey);
      let reminderStatus = 'active';
      let snoozeUntil = null;

      if (state?.status === 'dismissed') {
        if (!includeDismissed) continue;
        reminderStatus = 'dismissed';
      } else if (state?.status === 'snoozed' && Number.isFinite(state.snoozeUntil)) {
        if (safeNow < state.snoozeUntil) {
          if (!includeSnoozed) continue;
          reminderStatus = 'snoozed';
          snoozeUntil = state.snoozeUntil;
        }
      } else if (state?.status === 'added') {
        reminderStatus = 'active';
      }

      reminders.push({
        ...prediction,
        reminderStatus,
        snoozeUntil
      });
    }

    return reminders.slice(0, safeLimit);
  }

  dismissReminder(productOrKey, { now = Date.now(), dueSoonDays = DEFAULT_DUE_SOON_DAYS } = {}) {
    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const resolved = this._resolveReminderTarget(productOrKey, { now: safeNow, dueSoonDays });
    if (!resolved || !resolved.prediction.isProactiveEligible) {
      return null;
    }
    const record = {
      productKey: resolved.productKey,
      status: 'dismissed',
      actionAt: safeNow,
      lastPurchasedAtAtAction: resolved.prediction.lastPurchasedAt,
      snoozeUntil: null
    };
    this.reminderState.set(resolved.productKey, record);
    this.saveReminderState();
    return record;
  }

  snoozeReminder(productOrKey, { days = DEFAULT_SNOOZE_DAYS, now = Date.now(), dueSoonDays = DEFAULT_DUE_SOON_DAYS } = {}) {
    const numericDays = Number(days);
    if (!Number.isFinite(numericDays) || numericDays <= 0 || numericDays > MAX_SNOOZE_DAYS) {
      throw new Error(`Snooze duration must be between 1 and ${MAX_SNOOZE_DAYS} days.`);
    }
    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const resolved = this._resolveReminderTarget(productOrKey, { now: safeNow, dueSoonDays });
    if (!resolved || !resolved.prediction.isProactiveEligible) {
      return null;
    }
    const record = {
      productKey: resolved.productKey,
      status: 'snoozed',
      actionAt: safeNow,
      lastPurchasedAtAtAction: resolved.prediction.lastPurchasedAt,
      snoozeUntil: safeNow + Math.round(numericDays * MS_PER_DAY)
    };
    this.reminderState.set(resolved.productKey, record);
    this.saveReminderState();
    return record;
  }

  markReminderAdded(productOrKey, { now = Date.now(), dueSoonDays = DEFAULT_DUE_SOON_DAYS } = {}) {
    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const resolved = this._resolveReminderTarget(productOrKey, { now: safeNow, dueSoonDays });
    if (!resolved || !resolved.prediction.isProactiveEligible) {
      return null;
    }
    const record = {
      productKey: resolved.productKey,
      status: 'added',
      actionAt: safeNow,
      lastPurchasedAtAtAction: resolved.prediction.lastPurchasedAt,
      snoozeUntil: null
    };
    this.reminderState.set(resolved.productKey, record);
    this.saveReminderState();
    return record;
  }

  clearReminderState(productOrKey) {
    const key = typeof productOrKey === 'string'
      ? productOrKey.trim()
      : this.getProductIdentity(productOrKey);
    if (!key || !this.reminderState.has(key)) return false;
    this.reminderState.delete(key);
    this.saveReminderState();
    return true;
  }

  _cleanComparisonQuery(rawQuery) {
    return String(rawQuery || '')
      .toLowerCase()
      .replace(/[?!.,]+$/g, '')
      .replace(/^(?:a|an|the|some)\s+/i, '')
      .trim()
      .replace(/\s+/g, ' ');
  }

  _resolveProductForComparison(rawQuery) {
    const cleaned = this._cleanComparisonQuery(rawQuery);
    if (!cleaned) {
      return { status: 'unknown', query: String(rawQuery || '').trim(), candidates: [] };
    }

    const products = typeof this.productCatalog?.getAll === 'function'
      ? this.productCatalog.getAll()
      : (Array.isArray(this.productCatalog?.products) ? this.productCatalog.products : []);
    if (!products.length) {
      return { status: 'unknown', query: String(rawQuery || '').trim(), candidates: [] };
    }

    // 1. Exact name or ID match
    const exactNameMatch = products.find(p => normalizeProductName(p.name) === cleaned || String(p.id) === cleaned);
    if (exactNameMatch) {
      return { status: 'matched', matchType: 'exact', query: String(rawQuery || '').trim(), product: exactNameMatch };
    }

    // 2. Exact keyword match (only unambiguous if single match)
    const exactKeywordMatches = products.filter(p =>
      Array.isArray(p.keywords) && p.keywords.some(k => normalizeProductName(k) === cleaned)
    );
    if (exactKeywordMatches.length === 1) {
      return { status: 'matched', matchType: 'exact_keyword', query: String(rawQuery || '').trim(), product: exactKeywordMatches[0] };
    }
    if (exactKeywordMatches.length > 1) {
      return {
        status: 'ambiguous',
        query: String(rawQuery || '').trim(),
        candidates: exactKeywordMatches.slice(0, 4)
      };
    }

    // 3. Token & substring confidence scoring
    const queryTokens = cleaned.split(' ').filter(Boolean);
    const scored = [];

    for (const product of products) {
      const nameNorm = normalizeProductName(product.name);
      const nameTokens = nameNorm.split(' ').filter(Boolean);
      const keywords = Array.isArray(product.keywords) ? product.keywords.map(k => normalizeProductName(k)) : [];
      let score = 0;

      if (nameNorm.includes(cleaned)) {
        score += 12 + (cleaned.length / Math.max(1, nameNorm.length)) * 8;
      } else if (cleaned.includes(nameNorm)) {
        score += 10 + (nameNorm.length / Math.max(1, cleaned.length)) * 6;
      }

      const matchingTokens = queryTokens.filter(t => nameTokens.includes(t));
      if (matchingTokens.length > 0) {
        score += (matchingTokens.length / Math.max(queryTokens.length, nameTokens.length)) * 10;
      }

      for (const kw of keywords) {
        if (kw.includes(cleaned) || cleaned.includes(kw)) {
          score += 5;
          break;
        }
      }

      if (score >= 8) {
        scored.push({ product, score });
      }
    }

    if (scored.length === 0) {
      return { status: 'unknown', query: String(rawQuery || '').trim(), candidates: [] };
    }

    scored.sort((a, b) => (b.score - a.score) || a.product.name.localeCompare(b.product.name));
    const top = scored[0];
    const second = scored[1];

    if (second && (top.score - second.score) <= 2.5) {
      const closeCandidates = scored
        .filter(entry => (top.score - entry.score) <= 3.5)
        .slice(0, 4)
        .map(entry => entry.product);
      return {
        status: 'ambiguous',
        query: String(rawQuery || '').trim(),
        candidates: closeCandidates
      };
    }

    return {
      status: 'matched',
      matchType: 'approximate',
      query: String(rawQuery || '').trim(),
      product: top.product
    };
  }

  _computeNormalizedUnitPrice(product) {
    const price = this._getProductPriceUsd(product);
    if (price === null) {
      return { comparable: false, unitPriceUsd: null, unitLabel: null, dim: null, reason: 'Price unavailable' };
    }

    const parseMeasure = this.productCatalog?.parseMeasure?.bind(this.productCatalog);
    if (typeof parseMeasure !== 'function') {
      return { comparable: false, unitPriceUsd: null, unitLabel: null, dim: null, reason: 'Pack size parser unavailable' };
    }

    const measure = parseMeasure(this._getProductSize(product));
    if (!measure || !Number.isFinite(measure.value) || measure.value <= 0) {
      return {
        comparable: false,
        unitPriceUsd: null,
        unitLabel: null,
        dim: null,
        reason: 'Pack size cannot be normalized to a standard unit'
      };
    }

    if (measure.dim === 'mass') {
      return {
        comparable: true,
        unitPriceUsd: roundTo((price / measure.value) * 1000, 4),
        unitLabel: 'kg',
        dim: 'mass',
        reason: null
      };
    }
    if (measure.dim === 'vol') {
      return {
        comparable: true,
        unitPriceUsd: roundTo((price / measure.value) * 1000, 4),
        unitLabel: 'L',
        dim: 'vol',
        reason: null
      };
    }
    if (measure.dim === 'count') {
      return {
        comparable: true,
        unitPriceUsd: roundTo(price / measure.value, 4),
        unitLabel: 'pc',
        dim: 'count',
        reason: null
      };
    }

    return {
      comparable: false,
      unitPriceUsd: null,
      unitLabel: null,
      dim: null,
      reason: 'Unsupported unit dimension'
    };
  }

  _buildComparisonItem(product, { now = Date.now(), budgetSummary = null, remainingBudgetUsd = null } = {}) {
    const effectivePrice = this._getProductPriceUsd(product);
    const priceUsd = effectivePrice !== null ? roundTo(effectivePrice, 2) : null;
    const unitInfo = this._computeNormalizedUnitPrice(product);
    const deal = typeof this.productCatalog?.getDeal === 'function'
      ? (this.productCatalog.getDeal(product) || null)
      : null;
    const isOrganic = Array.isArray(product?.keywords) &&
      product.keywords.some(k => String(k).toLowerCase().includes('organic'));

    const stats = this.getProductPurchaseStats({ productId: product.id, name: product.name }, { now });
    const purchaseHistory = stats && stats.purchaseOccasions > 0
      ? {
          purchaseOccasions: stats.purchaseOccasions,
          totalPurchases: stats.totalPurchases,
          lastPurchasedAt: stats.lastPurchasedAt,
          medianIntervalDays: stats.medianIntervalDays,
          confidence: stats.confidence
        }
      : null;

    let budgetFit = null;
    if (budgetSummary && budgetSummary.rawBudgetCapUsd !== null && remainingBudgetUsd !== null) {
      if (priceUsd === null) {
        budgetFit = {
          status: 'unpriced',
          fits: null,
          remainingAfterAddUsd: null,
          note: 'No valid price available for budget check'
        };
      } else {
        const fits = remainingBudgetUsd >= priceUsd;
        budgetFit = {
          status: fits ? 'fits' : 'exceeds',
          fits,
          remainingAfterAddUsd: roundTo(remainingBudgetUsd - priceUsd, 2),
          note: fits ? 'Fits remaining budget' : 'Exceeds remaining budget'
        };
      }
    }

    return {
      product,
      id: product.id,
      name: product.name,
      brand: this._getProductBrand(product),
      category: product.category || null,
      size: this._getProductSize(product),
      priceUsd,
      unitPriceUsd: unitInfo.unitPriceUsd,
      unitLabel: unitInfo.unitLabel,
      unitDim: unitInfo.dim,
      unitParseReason: unitInfo.reason,
      isOrganic,
      deal,
      purchaseHistory,
      budgetFit,
      onCurrentList: this._isItemOnCurrentList({ productId: product.id, name: product.name })
    };
  }

  _compareTwoItems(itemA, itemB) {
    let packComparison = {
      comparable: false,
      cheaperProductId: null,
      cheaperName: null,
      isTie: false,
      savingsUsd: null,
      savingsPct: null,
      reason: 'One or both products lack a valid positive price'
    };

    if (itemA.priceUsd !== null && itemB.priceUsd !== null) {
      const diff = roundTo(Math.abs(itemA.priceUsd - itemB.priceUsd), 2);
      if (diff === 0) {
        packComparison = {
          comparable: true,
          cheaperProductId: null,
          cheaperName: null,
          isTie: true,
          savingsUsd: 0,
          savingsPct: 0,
          reason: null
        };
      } else {
        const cheaper = itemA.priceUsd < itemB.priceUsd ? itemA : itemB;
        const pricier = itemA.priceUsd < itemB.priceUsd ? itemB : itemA;
        packComparison = {
          comparable: true,
          cheaperProductId: cheaper.id,
          cheaperName: cheaper.name,
          isTie: false,
          savingsUsd: diff,
          savingsPct: roundTo((diff / pricier.priceUsd) * 100, 1),
          reason: null
        };
      }
    }

    let unitComparison = {
      comparable: false,
      dim: null,
      unitLabel: null,
      cheaperProductId: null,
      cheaperName: null,
      isTie: false,
      savingsPerUnitUsd: null,
      savingsPct: null,
      reason: null
    };

    if (itemA.priceUsd === null || itemB.priceUsd === null) {
      unitComparison.reason = 'Price unavailable for one or both products';
    } else if (!itemA.unitDim || !itemB.unitDim) {
      unitComparison.reason = 'Pack size cannot be normalized to a standard unit — comparing pack price only.';
    } else if (itemA.unitDim !== itemB.unitDim) {
      unitComparison.reason = `Incompatible unit dimensions (${itemA.unitDim} vs ${itemB.unitDim}) — comparing pack price only.`;
    } else {
      const diffUnit = Math.abs(itemA.unitPriceUsd - itemB.unitPriceUsd);
      if (diffUnit < 0.0001) {
        unitComparison = {
          comparable: true,
          dim: itemA.unitDim,
          unitLabel: itemA.unitLabel,
          cheaperProductId: null,
          cheaperName: null,
          isTie: true,
          savingsPerUnitUsd: 0,
          savingsPct: 0,
          reason: null
        };
      } else {
        const cheaper = itemA.unitPriceUsd < itemB.unitPriceUsd ? itemA : itemB;
        const pricier = itemA.unitPriceUsd < itemB.unitPriceUsd ? itemB : itemA;
        unitComparison = {
          comparable: true,
          dim: itemA.unitDim,
          unitLabel: itemA.unitLabel,
          cheaperProductId: cheaper.id,
          cheaperName: cheaper.name,
          isTie: false,
          savingsPerUnitUsd: roundTo(diffUnit, 2),
          savingsPct: roundTo((diffUnit / pricier.unitPriceUsd) * 100, 1),
          reason: null
        };
      }
    }

    return { packComparison, unitComparison };
  }

  compareProducts(queries, { now = Date.now(), maxSubstitutes = 3 } = {}) {
    const queryList = Array.isArray(queries)
      ? queries.map(q => String(q || '').trim()).filter(Boolean)
      : [String(queries || '').trim()].filter(Boolean);

    if (queryList.length === 0) {
      return {
        status: 'unknown',
        mode: 'none',
        items: [],
        message: 'Please specify one or two products to compare.'
      };
    }

    const capUsd = this.getBudgetCapUsd();
    const budgetSummary = capUsd !== null ? this.getBudgetSummary({ budgetCapUsd: capUsd }) : null;
    const remainingBudgetUsd = budgetSummary && capUsd !== null
      ? roundTo(capUsd - budgetSummary.estimatedTotalUsd, 2)
      : null;

    if (queryList.length === 1) {
      const resolved = this._resolveProductForComparison(queryList[0]);
      if (resolved.status !== 'matched') {
        const candidateNames = (resolved.candidates || []).map(c => c.name);
        return {
          status: resolved.status,
          mode: 'single',
          queries: queryList,
          unresolved: [resolved],
          items: [],
          message: resolved.status === 'ambiguous'
            ? `"${resolved.query}" matches multiple products: ${candidateNames.join(', ')}. Please be more specific.`
            : `Could not find "${resolved.query}" in the product catalog.`
        };
      }

      const rawSubstitutes = typeof this.productCatalog?.getSubstitutes === 'function'
        ? (this.productCatalog.getSubstitutes(resolved.product.name) || [])
        : [];
      const substitutes = rawSubstitutes.slice(0, Math.max(0, maxSubstitutes));

      if (substitutes.length === 0) {
        const singleItem = this._buildComparisonItem(resolved.product, { now, budgetSummary, remainingBudgetUsd });
        return {
          status: 'no_substitutes',
          mode: 'single',
          queries: queryList,
          items: [singleItem],
          message: `No catalog alternatives found for ${resolved.product.name}.`
        };
      }

      const products = [resolved.product, ...substitutes];
      const items = products.map(p => this._buildComparisonItem(p, { now, budgetSummary, remainingBudgetUsd }));
      const primary = items[0];
      const bestUnitCandidate = items
        .filter(i => i.unitDim && i.unitDim === primary.unitDim && i.unitPriceUsd !== null)
        .sort((a, b) => a.unitPriceUsd - b.unitPriceUsd)[0] || null;
      const bestPackCandidate = items
        .filter(i => i.priceUsd !== null)
        .sort((a, b) => a.priceUsd - b.priceUsd)[0] || null;

      let summary = `Comparing ${primary.name} with ${substitutes.map(s => s.name).join(', ')}.`;
      if (bestUnitCandidate && bestUnitCandidate.id !== primary.id) {
        const pct = roundTo(((primary.unitPriceUsd - bestUnitCandidate.unitPriceUsd) / primary.unitPriceUsd) * 100, 1);
        if (pct > 0) {
          summary = `${bestUnitCandidate.name} has the lowest unit price among alternatives (${pct}% less per ${bestUnitCandidate.unitLabel} than ${primary.name}).`;
        }
      } else if (bestPackCandidate && bestPackCandidate.id === primary.id && items.filter(i => i.priceUsd !== null).length > 1) {
        summary = `${primary.name} has the lowest pack price among these options.`;
      }

      return {
        status: 'ok',
        mode: 'substitutes',
        queries: queryList,
        primaryProductId: primary.id,
        items,
        packComparison: null,
        unitComparison: null,
        summary
      };
    }

    const resA = this._resolveProductForComparison(queryList[0]);
    const resB = this._resolveProductForComparison(queryList[1]);
    const unresolved = [resA, resB].filter(r => r.status !== 'matched');

    if (unresolved.length > 0) {
      const firstIssue = unresolved[0];
      const candidateNames = (firstIssue.candidates || []).map(c => c.name);
      return {
        status: firstIssue.status,
        mode: 'pair',
        queries: queryList,
        unresolved,
        items: [],
        message: firstIssue.status === 'ambiguous'
          ? `"${firstIssue.query}" matches multiple products: ${candidateNames.join(', ')}. Please be more specific.`
          : `Could not find "${firstIssue.query}" in the product catalog.`
      };
    }

    if (resA.product.id === resB.product.id) {
      const item = this._buildComparisonItem(resA.product, { now, budgetSummary, remainingBudgetUsd });
      return {
        status: 'same_product',
        mode: 'pair',
        queries: queryList,
        items: [item],
        message: `Both "${queryList[0]}" and "${queryList[1]}" matched ${resA.product.name}.`
      };
    }

    const itemA = this._buildComparisonItem(resA.product, { now, budgetSummary, remainingBudgetUsd });
    const itemB = this._buildComparisonItem(resB.product, { now, budgetSummary, remainingBudgetUsd });
    const { packComparison, unitComparison } = this._compareTwoItems(itemA, itemB);

    let summary;
    if (!packComparison.comparable) {
      summary = `Comparing ${itemA.name} and ${itemB.name}. Price comparison is unavailable because one or both items lack a valid price.`;
    } else if (unitComparison.comparable) {
      if (unitComparison.isTie) {
        summary = `${itemA.name} and ${itemB.name} have the same normalized unit price per ${unitComparison.unitLabel}.`;
      } else {
        const other = unitComparison.cheaperProductId === itemA.id ? itemB : itemA;
        summary = `${unitComparison.cheaperName} is ${unitComparison.savingsPct}% cheaper per ${unitComparison.unitLabel} than ${other.name}.`;
      }
    } else if (packComparison.isTie) {
      summary = `${itemA.name} and ${itemB.name} have the same pack price. ${unitComparison.reason}`;
    } else {
      const other = packComparison.cheaperProductId === itemA.id ? itemB : itemA;
      summary = `${packComparison.cheaperName} has a ${packComparison.savingsPct}% lower pack price than ${other.name}. ${unitComparison.reason}`;
    }

    return {
      status: 'ok',
      mode: 'pair',
      queries: queryList,
      items: [itemA, itemB],
      packComparison,
      unitComparison,
      summary
    };
  }

  dismissSuggestion(productOrName) {
    const rawName = typeof productOrName === 'string'
      ? productOrName
      : (productOrName?.product?.name || productOrName?.name || '');
    const key = normalizeProductName(rawName);
    if (!key) return false;
    this.dismissedSuggestions.add(key);
    return true;
  }

  clearDismissedSuggestions() {
    this.dismissedSuggestions.clear();
  }

  _formatSignalLabel(signalType, lang = 'en-US') {
    const keyMap = {
      replenishment: 'signalReplenishment',
      cooccurrence: 'signalCooccurrence',
      history: 'signalHistory',
      budget: 'signalBudget',
      budget_swap: 'signalBudgetSwap',
      seasonal: 'signalSeasonal',
      deal: 'signalDeal',
      substitute: 'signalSubstitute',
    };
    return translate(keyMap[signalType] || 'recommendedTitle', lang);
  }

  _buildCandidatePool({ now = Date.now(), windowDays = DEFAULT_WINDOW_DAYS, budgetCapUsd = undefined, lang = 'en-US', currency = 'USD', includeDismissed = false } = {}) {
    const currentItems = this.shoppingList?.getAll?.() || [];
    const currentNames = new Set(currentItems.map(i => normalizeProductName(i.name)));
    const effectiveCapUsd = budgetCapUsd !== undefined
      ? (Number.isFinite(Number(budgetCapUsd)) && Number(budgetCapUsd) > 0 ? Number(budgetCapUsd) : null)
      : this.getBudgetCapUsd();
    const budgetSummary = this.getBudgetSummary({ budgetCapUsd: effectiveCapUsd });
    const remainingBudgetUsd = effectiveCapUsd !== null
      ? roundTo(effectiveCapUsd - budgetSummary.estimatedTotalUsd, 2)
      : null;

    const candidates = new Map();

    const ensureCandidate = (product, actionType = 'add', extraKey = '') => {
      if (!product?.name) return null;
      const normName = normalizeProductName(product.name);
      if (!normName) return null;
      if (actionType === 'add' && currentNames.has(normName)) return null;
      if (!includeDismissed && this.dismissedSuggestions.has(normName)) return null;

      const candidateKey = `${actionType}:${normName}${extraKey ? `:${extraKey}` : ''}`;
      if (!candidates.has(candidateKey)) {
        candidates.set(candidateKey, {
          candidateKey,
          product,
          actionType,
          primaryType: null,
          primaryScore: 0,
          signals: [],
          signalDetails: [],
          metadata: {},
          deal: typeof this.productCatalog?.getDeal === 'function' ? (this.productCatalog.getDeal(product) || null) : null,
        });
      }
      return candidates.get(candidateKey);
    };

    const addSignal = (candidate, signalType, score, reasonText, meta = {}) => {
      if (!candidate) return;
      if (!candidate.signals.includes(signalType)) {
        candidate.signals.push(signalType);
        candidate.signalDetails.push({ type: signalType, label: this._formatSignalLabel(signalType, lang), score, reason: reasonText, ...meta });
      }
      if (score > candidate.primaryScore || !candidate.primaryType) {
        candidate.primaryScore = score;
        candidate.primaryType = signalType;
      }
      Object.assign(candidate.metadata, meta);
    };

    // 1. Budget Swaps (highest urgency when near/over budget, optional savings otherwise)
    const swaps = this.getBudgetSwaps({ limit: 3 });
    for (const swap of swaps) {
      const candidate = ensureCandidate(swap.replacementProduct, 'swap', swap.currentItem.id || normalizeProductName(swap.currentItem.name));
      if (!candidate) continue;
      const baseScore = budgetSummary.status === 'over_budget'
        ? 95
        : budgetSummary.status === 'near_limit'
          ? 82
          : 45;
      const score = baseScore + Math.min(15, Math.round(swap.savingsUsd * 5));
      const reasonText = formatMessage('reasonBudgetSwap', {
        current: swap.currentItem.name,
        replacement: swap.replacementProduct.name,
        savings: formatMoney(swap.savingsUsd, currency)
      }, lang);
      addSignal(candidate, 'budget_swap', score, reasonText, { swap });
    }

    // 2. Replenishment Urgency (respects snoozed and dismissed reminders)
    const activeReminders = this.getReplenishmentReminders({
      now,
      limit: 10,
      includeSnoozed: false,
      includeDismissed: false,
      excludeCurrentList: true
    });
    const suppressedReminderKeys = new Set(
      this.getReplenishmentReminders({
        now,
        limit: 50,
        includeSnoozed: true,
        includeDismissed: true,
        excludeCurrentList: true
      })
        .filter(r => r.reminderStatus === 'snoozed' || r.reminderStatus === 'dismissed')
        .map(r => r.productKey)
    );

    for (const rem of activeReminders) {
      const product = (rem.productId != null && this.productCatalog?.getById?.(rem.productId)) ||
        this.productCatalog?.findBestMatch?.(rem.name);
      if (!product) continue;
      const candidate = ensureCandidate(product, 'add');
      if (!candidate) continue;
      const interval = Math.max(1, Math.round(rem.medianIntervalDays || 7));
      const isOverdue = rem.dueStatus === 'overdue';
      const score = isOverdue
        ? 85 + Math.min(15, Math.round((rem.daysOverdue || 0) * 2))
        : 70 + Math.min(10, Math.round((3 - Math.max(0, rem.daysUntilDue || 0)) * 3));
      const reasonText = isOverdue
        ? formatMessage('reasonOverdue', { name: product.name, days: Math.max(1, Math.round(rem.daysOverdue || 1)), interval }, lang)
        : formatMessage('reasonDueSoon', { name: product.name, interval }, lang);
      addSignal(candidate, 'replenishment', score, reasonText, {
        dueStatus: rem.dueStatus,
        daysOverdue: rem.daysOverdue,
        daysUntilDue: rem.daysUntilDue,
        medianIntervalDays: rem.medianIntervalDays,
        confidence: rem.confidence
      });
    }

    // 3. Co-occurrence with current list items
    const complementary = this.getComplementaryItems({
      anchorItems: currentItems,
      excludeCurrentList: true,
      limit: 6,
      now
    });
    for (const comp of complementary) {
      if (suppressedReminderKeys.has(comp.productKey)) continue;
      const product = (comp.productId != null && this.productCatalog?.getById?.(comp.productId)) ||
        this.productCatalog?.findBestMatch?.(comp.name);
      if (!product) continue;
      const candidate = ensureCandidate(product, 'add');
      if (!candidate) continue;
      const score = Math.min(75, Math.round((comp.confidence || 0.35) * 45 + Math.min(comp.lift || 1.2, 3) * 10));
      const reasonText = formatMessage('reasonCooccurrence', {
        anchor: comp.anchorName,
        pct: Math.round((comp.confidence || 0) * 100)
      }, lang);
      addSignal(candidate, 'cooccurrence', score, reasonText, {
        anchorName: comp.anchorName,
        confidence: comp.confidence,
        lift: comp.lift,
        pairTrips: comp.pairTrips
      });
    }

    // 4. Purchase History (Frequency & Recency)
    const frequent = this.getFrequentItems({
      includeLegacy: false,
      windowDays,
      limit: 8,
      excludeCurrentList: true,
      now
    });
    for (const freq of frequent) {
      if (suppressedReminderKeys.has(freq.productKey)) continue;
      const product = (freq.productId != null && this.productCatalog?.getById?.(freq.productId)) ||
        this.productCatalog?.findBestMatch?.(freq.name);
      if (!product) continue;
      const candidate = ensureCandidate(product, 'add');
      if (!candidate) continue;
      const score = Math.round((freq.recencyScore || 20) * 0.65);
      let reasonText;
      if (freq.purchaseOccasions <= 1) {
        reasonText = formatMessage('reasonHistoryOnce', { name: product.name }, lang);
      } else if (freq.purchasesInWindow >= 2) {
        reasonText = formatMessage('reasonHistoryWindow', { count: freq.purchasesInWindow, window: windowDays }, lang);
      } else if (freq.medianIntervalDays !== null) {
        reasonText = formatMessage('reasonHistoryInterval', { interval: Math.max(1, Math.round(freq.medianIntervalDays)) }, lang);
      } else {
        reasonText = formatMessage('reasonHistoryOnce', { name: product.name }, lang);
      }
      addSignal(candidate, 'history', score, reasonText, {
        purchasesInWindow: freq.purchasesInWindow,
        recencyScore: freq.recencyScore,
        medianIntervalDays: freq.medianIntervalDays
      });
    }

    // 5. Seasonal & Deals
    const month = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now()).getMonth() + 1;
    const seasonalProducts = typeof this.productCatalog?.getSeasonal === 'function'
      ? (this.productCatalog.getSeasonal(month) || [])
      : [];
    for (const product of seasonalProducts.slice(0, 3)) {
      const candidate = ensureCandidate(product, 'add');
      if (!candidate) continue;
      addSignal(candidate, 'seasonal', 32, formatMessage('reasonSeasonal', { name: product.name }, lang), { month });
    }

    // 6. Smart Substitutes for current list items
    for (const item of currentItems) {
      const subs = typeof this.productCatalog?.getSubstitutes === 'function'
        ? (this.productCatalog.getSubstitutes(item.name) || [])
        : [];
      for (const sub of subs.slice(0, 1)) {
        const candidate = ensureCandidate(sub, 'add');
        if (!candidate) continue;
        addSignal(candidate, 'substitute', 28, formatMessage('reasonSubstitute', { anchor: item.name }, lang), { anchorName: item.name });
        break;
      }
    }

    // 7. Score, annotate budgetFit (never treating unpriced as free), and apply deal boosts
    const fitRank = { fits: 0, unpriced: 1, exceeds: 2 };
    const scored = [];
    for (const candidate of candidates.values()) {
      const price = this._getProductPriceUsd(candidate.product);

      if (candidate.deal && candidate.actionType === 'add') {
        addSignal(candidate, 'deal', 24, formatMessage('reasonDeal', { badge: candidate.deal.badge, name: candidate.product.name }, lang), { deal: candidate.deal });
      }

      let budgetFit = 'unpriced';
      let budgetNote = '';
      let budgetDelta = 0;

      if (candidate.actionType === 'swap' && candidate.metadata.swap) {
        budgetFit = 'fits';
        budgetNote = formatMessage('reasonBudgetSwap', {
          current: candidate.metadata.swap.currentItem.name,
          replacement: candidate.metadata.swap.replacementProduct.name,
          savings: formatMoney(candidate.metadata.swap.savingsUsd, currency)
        }, lang);
      } else if (effectiveCapUsd !== null && remainingBudgetUsd !== null) {
        if (price === null) {
          budgetFit = 'unpriced';
          budgetNote = translate('budgetUnpriced', lang);
        } else if (remainingBudgetUsd >= price) {
          budgetFit = 'fits';
          budgetNote = formatMessage('budgetFits', { remaining: formatMoney(roundTo(remainingBudgetUsd - price, 2), currency) }, lang);
          budgetDelta = 12;
        } else {
          budgetFit = 'exceeds';
          budgetNote = formatMessage('budgetExceeds', { excess: formatMoney(roundTo(price - remainingBudgetUsd, 2), currency) }, lang);
          budgetDelta = -25;
        }
      }

      const multiSignalBonus = Math.max(0, candidate.signals.length - 1) * 8;
      const dealBonus = candidate.deal ? 8 : 0;
      const totalScore = Math.max(0, candidate.primaryScore + multiSignalBonus + dealBonus + budgetDelta);

      const orderedDetails = [...candidate.signalDetails].sort((a, b) => b.score - a.score);
      const primaryReason = orderedDetails[0]?.reason || '';
      const secondaryReasons = orderedDetails.slice(1).map(d => d.reason);

      scored.push({
        type: candidate.primaryType === 'budget_swap' ? 'budget_swap' : candidate.primaryType,
        actionType: candidate.actionType,
        product: candidate.product,
        score: totalScore,
        signals: candidate.signals,
        signalLabels: candidate.signals.map(s => this._formatSignalLabel(s, lang)),
        signalDetails: orderedDetails,
        reason: primaryReason,
        reasons: orderedDetails.map(d => d.reason),
        secondaryReasons,
        budgetFit: effectiveCapUsd !== null || candidate.actionType === 'swap' ? budgetFit : null,
        budgetNote: budgetNote || null,
        metadata: candidate.metadata,
      });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (effectiveCapUsd !== null) {
        const fitDiff = (fitRank[a.budgetFit] ?? 1) - (fitRank[b.budgetFit] ?? 1);
        if (fitDiff !== 0) return fitDiff;
      }
      if (b.signals.length !== a.signals.length) return b.signals.length - a.signals.length;
      return a.product.name.localeCompare(b.product.name);
    });

    return { scored, budgetSummary, effectiveCapUsd, remainingBudgetUsd };
  }

  getContextualRecommendations({ now = Date.now(), windowDays = DEFAULT_WINDOW_DAYS, budgetCapUsd = undefined, lang = 'en-US', currency = 'USD', limit = 4 } = {}) {
    const { scored } = this._buildCandidatePool({ now, windowDays, budgetCapUsd, lang, currency, includeDismissed: false });
    return scored.slice(0, Math.max(0, limit));
  }

  explainRecommendation(productNameOrQuery, { now = Date.now(), windowDays = DEFAULT_WINDOW_DAYS, budgetCapUsd = undefined, lang = 'en-US', currency = 'USD' } = {}) {
    const query = normalizeProductName(productNameOrQuery);
    if (!query) {
      return { found: false, message: formatMessage('explainNotFound', { name: '' }, lang) };
    }
    const { scored } = this._buildCandidatePool({ now, windowDays, budgetCapUsd, lang, currency, includeDismissed: true });
    const matchedProduct = this.productCatalog?.findBestMatch?.(productNameOrQuery);
    const targetName = matchedProduct?.name || String(productNameOrQuery).trim();
    const targetNorm = normalizeProductName(targetName);

    const rec = scored.find(r => normalizeProductName(r.product.name) === targetNorm) ||
      scored.find(r => normalizeProductName(r.product.name).includes(query) || query.includes(normalizeProductName(r.product.name)));

    if (!rec) {
      return {
        found: false,
        productName: targetName,
        message: formatMessage('explainNotFound', { name: targetName }, lang)
      };
    }

    const allReasons = [...rec.reasons];
    if (rec.budgetNote && rec.actionType !== 'swap') {
      allReasons.push(rec.budgetNote);
    }
    return {
      found: true,
      recommendation: rec,
      productName: rec.product.name,
      signals: rec.signals,
      reasons: allReasons,
      message: formatMessage('explainPrefix', { name: rec.product.name, reasons: allReasons.join(' ') }, lang)
    };
  }

  getAssistantBriefing({ now = Date.now(), windowDays = DEFAULT_WINDOW_DAYS, budgetCapUsd = undefined, lang = 'en-US', currency = 'USD', limit = 4 } = {}) {
    const { scored, budgetSummary } = this._buildCandidatePool({ now, windowDays, budgetCapUsd, lang, currency, includeDismissed: false });
    const recommendations = scored.slice(0, Math.max(0, limit));
    const parts = [];

    if (budgetSummary.totalItemCount === 0) {
      parts.push(translate('briefingEmptyList', lang));
    } else {
      parts.push(formatMessage('briefingListStatus', {
        count: budgetSummary.totalItemCount,
        total: formatMoney(budgetSummary.estimatedTotalUsd, currency)
      }, lang));
    }

    if (budgetSummary.status === 'over_budget') {
      parts.push(formatMessage('briefingOverBudget', { amount: formatMoney(budgetSummary.overspendUsd, currency) }, lang));
    } else if (budgetSummary.status === 'near_limit' || budgetSummary.status === 'under_budget') {
      parts.push(formatMessage('briefingRemainingBudget', { amount: formatMoney(budgetSummary.headroomUsd, currency) }, lang));
    } else {
      parts.push(translate('briefingNoCap', lang));
    }

    if (recommendations.length > 0) {
      const picks = recommendations.slice(0, 3).map(r => r.product.name).join(', ');
      parts.push(formatMessage('briefingTopPicks', { picks }, lang));
    } else {
      parts.push(translate('briefingNoRecommendations', lang));
    }

    return {
      summaryText: parts.join(' '),
      budgetSummary,
      recommendations
    };
  }

  _captureWeeklyPlanBaseline(explicitBudgetCapUsd = undefined) {
    const currentItems = this.shoppingList?.getAll?.() || [];
    const listSignature = currentItems
      .map((item) => {
        const key = this.getProductIdentity(item) || normalizeProductName(item.name);
        const qty = normalizePositiveNumber(item.quantity, 1);
        const unit = String(item.unit || '').trim().toLowerCase();
        return `${key}:${qty}:${unit}`;
      })
      .sort()
      .join('|');
    const effectiveCapUsd = explicitBudgetCapUsd !== undefined
      ? (Number.isFinite(Number(explicitBudgetCapUsd)) && Number(explicitBudgetCapUsd) > 0 ? roundTo(Number(explicitBudgetCapUsd), 6) : null)
      : this.getBudgetCapUsd();
    return {
      listSignature,
      budgetCapUsd: effectiveCapUsd !== null ? roundTo(effectiveCapUsd, 6) : null
    };
  }

  _getWeeklyPlanSwaps(product, quantity, existingPlanKeys = new Set()) {
    if (!this.productCatalog || !product) return [];
    const currentPrice = this._getProductPriceUsd(product);
    if (currentPrice === null) return [];

    const catalogProducts = typeof this.productCatalog.getAll === 'function'
      ? this.productCatalog.getAll()
      : [];
    if (!catalogProducts.length) return [];

    const currentItems = this.shoppingList?.getAll?.() || [];
    const currentNames = new Set(currentItems.map(i => normalizeProductName(i.name)));
    const currentIds = new Set(
      currentItems
        .map(i => i.productId)
        .filter(id => id !== null && id !== undefined && id !== '')
        .map(id => String(id))
    );

    const currentSubNames = new Set((product.substitutes || []).map(n => normalizeProductName(n)));
    const currentNameNorm = normalizeProductName(product.name);
    const currentSize = this._getProductSize(product);
    const dummyItem = { name: product.name, productId: product.id, unit: currentSize, quantity };

    const options = [];
    for (const candidate of catalogProducts) {
      if (!candidate || candidate.id === product.id) continue;
      const candNameNorm = normalizeProductName(candidate.name);
      if (!candNameNorm || currentNames.has(candNameNorm)) continue;
      if (currentIds.has(String(candidate.id))) continue;
      const candKey = this.getProductIdentity({ productId: candidate.id, name: candidate.name });
      if (candKey && existingPlanKeys.has(candKey)) continue;
      if (candidate.category !== product.category) continue;

      const candSubNames = new Set((candidate.substitutes || []).map(n => normalizeProductName(n)));
      const isComparable = currentSubNames.has(candNameNorm) || candSubNames.has(currentNameNorm);
      if (!isComparable) continue;
      if (!this._areMeasuresCompatible(dummyItem, product, candidate)) continue;

      const candPrice = this._getProductPriceUsd(candidate);
      if (candPrice === null || candPrice >= currentPrice) continue;

      const savingsPerUnitUsd = roundTo(currentPrice - candPrice, 2);
      if (savingsPerUnitUsd < 0.01) continue;
      options.push({
        product: candidate,
        productId: candidate.id,
        name: candidate.name,
        unit: this._getProductSize(candidate) || currentSize || 'pcs',
        unitPriceUsd: roundTo(candPrice, 2),
        savingsPerUnitUsd,
        savingsTotalUsd: roundTo(savingsPerUnitUsd * quantity, 2)
      });
    }

    return options.sort((a, b) => (b.savingsTotalUsd - a.savingsTotalUsd) || a.name.localeCompare(b.name)).slice(0, 2);
  }

  _recalculateWeeklyPlan(plan, { lang = 'en-US', currency = 'USD' } = {}) {
    if (!plan) return null;
    const activeCapOverride = plan._explicitBudgetCapUsd;
    const budgetSummary = this.getBudgetSummary(
      activeCapOverride !== undefined ? { budgetCapUsd: activeCapOverride } : {}
    );
    const currentBaseline = this._captureWeeklyPlanBaseline(activeCapOverride);
    const isStale = Boolean(
      plan.baselineSnapshot &&
      (plan.baselineSnapshot.listSignature !== currentBaseline.listSignature ||
       plan.baselineSnapshot.budgetCapUsd !== currentBaseline.budgetCapUsd)
    );

    let planEstimatedTotalUsd = 0;
    let includedCount = 0;
    let pricedIncludedCount = 0;
    const unpricedItemNames = [];

    for (const item of plan.items) {
      if (item.unitPriceUsd !== null && Number.isFinite(item.unitPriceUsd) && item.unitPriceUsd > 0) {
        item.estimatedTotalUsd = roundTo(item.unitPriceUsd * item.quantity, 2);
      } else {
        item.estimatedTotalUsd = null;
      }
      if (Array.isArray(item.swapOptions) && item.unitPriceUsd !== null) {
        for (const opt of item.swapOptions) {
          opt.savingsTotalUsd = roundTo((item.unitPriceUsd - opt.unitPriceUsd) * item.quantity, 2);
        }
      }
      if (!item.included) continue;
      includedCount += 1;
      if (item.estimatedTotalUsd !== null && Number.isFinite(item.estimatedTotalUsd)) {
        pricedIncludedCount += 1;
        planEstimatedTotalUsd += item.estimatedTotalUsd;
      } else {
        unpricedItemNames.push(item.name);
      }
    }

    planEstimatedTotalUsd = roundTo(planEstimatedTotalUsd, 2);
    const existingListEstimatedTotalUsd = budgetSummary.estimatedTotalUsd;
    const projectedListTotalUsd = roundTo(existingListEstimatedTotalUsd + planEstimatedTotalUsd, 2);
    const rawCapUsd = budgetSummary.rawBudgetCapUsd;
    const budgetCapUsd = rawCapUsd !== null ? roundTo(rawCapUsd, 2) : null;

    let budgetStatus = 'no_cap';
    let headroomUsd = null;
    let overspendUsd = 0;

    if (rawCapUsd !== null && Number.isFinite(rawCapUsd) && rawCapUsd > 0) {
      const diff = roundTo(rawCapUsd - projectedListTotalUsd, 2);
      if (diff < 0) {
        budgetStatus = 'over_budget';
        headroomUsd = 0;
        overspendUsd = roundTo(Math.abs(diff), 2);
      } else if (diff <= rawCapUsd * DEFAULT_NEAR_LIMIT_RATIO) {
        budgetStatus = 'near_limit';
        headroomUsd = diff;
      } else {
        budgetStatus = 'under_budget';
        headroomUsd = diff;
      }
    }

    plan.estimatedTotalUsd = planEstimatedTotalUsd;
    plan.planEstimatedTotalUsd = planEstimatedTotalUsd;
    plan.existingListEstimatedTotalUsd = existingListEstimatedTotalUsd;
    plan.projectedListTotalUsd = projectedListTotalUsd;
    plan.includedCount = includedCount;
    plan.totalItemCount = plan.items.length;
    plan.pricedIncludedCount = pricedIncludedCount;
    plan.unpricedItemCount = unpricedItemNames.length;
    plan.unpricedItemNames = unpricedItemNames;
    plan.existingUnpricedItemCount = budgetSummary.unpricedItemCount;
    plan.existingUnpricedItemNames = budgetSummary.unpricedItemNames;
    plan.totalUnpricedItemCount = unpricedItemNames.length + budgetSummary.unpricedItemCount;
    plan.hasUnpricedItems = plan.totalUnpricedItemCount > 0;
    plan.budgetCapUsd = budgetCapUsd;
    plan.budgetStatus = budgetStatus;
    plan.headroomUsd = headroomUsd;
    plan.overspendUsd = overspendUsd;
    plan.isStale = isStale;
    plan.lang = lang;
    plan.currency = currency;
    plan.updatedAt = Date.now();
    return plan;
  }

  generateWeeklyPlan({
    now = Date.now(),
    horizonDays = 7,
    windowDays = DEFAULT_WINDOW_DAYS,
    budgetCapUsd = undefined,
    lang = 'en-US',
    currency = 'USD',
    maxItems = 10
  } = {}) {
    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const safeHorizonDays = normalizePositiveNumber(horizonDays, 7);
    const safeWindowDays = normalizePositiveNumber(windowDays, DEFAULT_WINDOW_DAYS);
    const safeMaxItems = normalizeNonNegativeNumber(maxItems, 10);
    const explicitCap = budgetCapUsd !== undefined
      ? (Number.isFinite(Number(budgetCapUsd)) && Number(budgetCapUsd) > 0 ? Number(budgetCapUsd) : null)
      : undefined;

    const currentItems = this.shoppingList?.getAll?.() || [];
    const statsByKey = new Map(
      this.getAllProductStats({ includeLegacy: false, windowDays: safeWindowDays, now: safeNow })
        .map(s => [s.productKey, s])
    );

    const suppressedReminderKeys = new Set(
      this.getReplenishmentReminders({
        now: safeNow,
        limit: 100,
        includeSnoozed: true,
        includeDismissed: true,
        excludeCurrentList: false
      })
        .filter(r => r.reminderStatus === 'snoozed' || r.reminderStatus === 'dismissed')
        .map(r => r.productKey)
    );

    const candidates = new Map();

    const upsertCandidate = ({ product, productKey, name, category, unit, productId, signal, score, reason }) => {
      const resolvedProduct = product ||
        (productId != null && this.productCatalog?.getById?.(productId)) ||
        this.productCatalog?.findBestMatch?.(name) ||
        null;
      const resolvedName = resolvedProduct?.name || String(name || '').trim();
      if (!resolvedName) return null;
      const normName = normalizeProductName(resolvedName);
      if (this.dismissedSuggestions.has(normName)) return null;

      const entryObj = {
        productId: resolvedProduct?.id ?? productId ?? null,
        name: resolvedName
      };
      const resolvedKey = productKey || this.getProductIdentity(entryObj);
      if (!resolvedKey || suppressedReminderKeys.has(resolvedKey)) return null;
      if (this._isItemOnCurrentList(entryObj)) return null;

      if (!candidates.has(resolvedKey)) {
        const stats = statsByKey.get(resolvedKey);
        let estimatedQty = 1;
        if (stats && stats.purchaseOccasions > 0 && Number.isFinite(stats.totalQuantity)) {
          const avgQty = stats.totalQuantity / stats.purchaseOccasions;
          if (Number.isFinite(avgQty) && avgQty >= 1) {
            estimatedQty = roundTo(avgQty, 2);
          }
        }
        const resolvedUnit = this._getProductSize(resolvedProduct) || unit || 'pcs';
        const effectivePrice = this._getProductPriceUsd(resolvedProduct);
        const rawPrice = effectivePrice !== null ? roundTo(effectivePrice, 2) : null;

        candidates.set(resolvedKey, {
          id: `plan_${resolvedKey}`,
          productKey: resolvedKey,
          productId: resolvedProduct?.id ?? productId ?? null,
          product: resolvedProduct,
          name: resolvedName,
          category: resolvedProduct?.category || category || this.productCatalog?.inferCategory?.(resolvedName) || 'Other',
          quantity: estimatedQty,
          unit: resolvedUnit,
          unitPriceUsd: rawPrice,
          estimatedTotalUsd: rawPrice !== null ? roundTo(rawPrice * estimatedQty, 2) : null,
          priorityScore: 0,
          signals: [],
          signalLabels: [],
          reason: reason || translate('weeklyPlanReasonContextual', lang),
          included: true,
          swapOptions: []
        });
      }

      const cand = candidates.get(resolvedKey);
      if (!cand.signals.includes(signal)) {
        cand.signals.push(signal);
        cand.signalLabels.push(this._formatSignalLabel(signal, lang));
      }
      if (score > cand.priorityScore) {
        cand.priorityScore = score;
        if (reason) cand.reason = reason;
      } else if (cand.signals.length > 1) {
        cand.priorityScore += 6;
      }
      return cand;
    };

    // 1. Replenishment predictions due within horizonDays (or overdue)
    const predictions = this.getReplenishmentPredictions({
      now: safeNow,
      dueSoonDays: safeHorizonDays,
      includeInsufficient: false,
      excludeCurrentList: true
    });
    for (const pred of predictions) {
      if (!pred.isProactiveEligible) continue;
      const interval = Math.max(1, Math.round(pred.medianIntervalDays || safeHorizonDays));
      const isOverdue = pred.dueStatus === 'overdue';
      const days = isOverdue
        ? Math.max(1, Math.round(pred.daysOverdue || 1))
        : Math.max(0, Math.round(pred.daysUntilDue || 0));
      const reason = formatMessage(
        isOverdue ? 'weeklyPlanReasonOverdue' : 'weeklyPlanReasonDue',
        { days, interval },
        lang
      );
      const score = isOverdue
        ? 95 + Math.min(15, Math.round(pred.daysOverdue || 0))
        : 80 + Math.max(0, Math.round((safeHorizonDays - Math.max(0, pred.daysUntilDue || 0)) * 2));
      upsertCandidate({
        productKey: pred.productKey,
        productId: pred.productId,
        name: pred.name,
        category: pred.category,
        signal: 'replenishment',
        score,
        reason
      });
    }

    // 2. Frequent staples (2+ purchases in window)
    const frequentItems = this.getFrequentItems({
      includeLegacy: false,
      windowDays: safeWindowDays,
      limit: 12,
      excludeCurrentList: true,
      now: safeNow
    });
    for (const freq of frequentItems) {
      if (freq.purchasesInWindow < 2) continue;
      const reason = formatMessage('weeklyPlanReasonStaple', {
        count: freq.purchasesInWindow,
        window: safeWindowDays
      }, lang);
      upsertCandidate({
        productKey: freq.productKey,
        productId: freq.productId,
        name: freq.name,
        category: freq.category,
        signal: 'history',
        score: 60 + Math.min(20, Math.round((freq.recencyScore || 0) * 0.2)),
        reason
      });
    }

    // 3. Co-occurrence companions anchored on current list + already-selected plan staples
    const anchorItems = [
      ...currentItems,
      ...[...candidates.values()].map(c => ({ productId: c.productId, name: c.name }))
    ];
    const complementary = this.getComplementaryItems({
      anchorItems,
      excludeCurrentList: true,
      limit: 8,
      now: safeNow
    });
    for (const comp of complementary) {
      const reason = formatMessage('weeklyPlanReasonCooccurrence', {
        anchor: comp.anchorName,
        pct: Math.round((comp.confidence || 0) * 100)
      }, lang);
      upsertCandidate({
        productKey: comp.productKey,
        productId: comp.productId,
        name: comp.name,
        category: comp.category,
        signal: 'cooccurrence',
        score: 52 + Math.min(20, Math.round((comp.confidence || 0.35) * 25)),
        reason
      });
    }

    // 4. Contextual recommendations (add actions)
    const contextual = this.getContextualRecommendations({
      now: safeNow,
      windowDays: safeWindowDays,
      budgetCapUsd: explicitCap,
      lang,
      currency,
      limit: 8
    });
    for (const rec of contextual) {
      if (rec.actionType !== 'add' || !rec.product) continue;
      upsertCandidate({
        product: rec.product,
        name: rec.product.name,
        category: rec.product.category,
        signal: rec.signals?.[0] || rec.type || 'history',
        score: Math.min(78, Math.round((rec.score || 30) * 0.75)),
        reason: rec.reason || translate('weeklyPlanReasonContextual', lang)
      });
    }

    const sorted = [...candidates.values()]
      .sort((a, b) => (b.priorityScore - a.priorityScore) || a.name.localeCompare(b.name))
      .slice(0, safeMaxItems);

    const planKeys = new Set(sorted.map(item => item.productKey));
    for (const item of sorted) {
      if (item.product) {
        item.swapOptions = this._getWeeklyPlanSwaps(item.product, item.quantity, planKeys);
      }
    }

    // Budget-aware initial selection: keep total within remaining headroom when cap is set
    const budgetSummary = this.getBudgetSummary(explicitCap !== undefined ? { budgetCapUsd: explicitCap } : {});
    const effectiveCapUsd = budgetSummary.rawBudgetCapUsd;
    if (effectiveCapUsd !== null && Number.isFinite(effectiveCapUsd) && effectiveCapUsd > 0) {
      const remainingHeadroom = roundTo(effectiveCapUsd - budgetSummary.estimatedTotalUsd, 2);
      let runningPlanCost = 0;
      for (const item of sorted) {
        if (item.estimatedTotalUsd !== null && Number.isFinite(item.estimatedTotalUsd)) {
          if (roundTo(runningPlanCost + item.estimatedTotalUsd, 2) <= remainingHeadroom) {
            item.included = true;
            runningPlanCost = roundTo(runningPlanCost + item.estimatedTotalUsd, 2);
          } else {
            item.included = false;
          }
        } else {
          item.included = true;
        }
      }
    }

    const plan = {
      id: makeId(),
      horizonDays: safeHorizonDays,
      generatedAt: safeNow,
      updatedAt: safeNow,
      _explicitBudgetCapUsd: explicitCap,
      baselineSnapshot: this._captureWeeklyPlanBaseline(explicitCap),
      items: sorted
    };

    this._recalculateWeeklyPlan(plan, { lang, currency });
    this.weeklyPlan = plan;
    return this.getWeeklyPlan();
  }

  getWeeklyPlan() {
    if (!this.weeklyPlan) return null;
    return {
      ...this.weeklyPlan,
      items: this.weeklyPlan.items.map(item => ({
        ...item,
        signals: [...item.signals],
        signalLabels: [...item.signalLabels],
        swapOptions: (item.swapOptions || []).map(opt => ({ ...opt }))
      })),
      unpricedItemNames: [...(this.weeklyPlan.unpricedItemNames || [])],
      existingUnpricedItemNames: [...(this.weeklyPlan.existingUnpricedItemNames || [])]
    };
  }

  dismissWeeklyPlan() {
    const hadPlan = Boolean(this.weeklyPlan);
    this.weeklyPlan = null;
    return hadPlan;
  }

  refreshWeeklyPlanDerivedTotals({ lang = 'en-US', currency = 'USD' } = {}) {
    if (!this.weeklyPlan) return null;
    this._recalculateWeeklyPlan(this.weeklyPlan, { lang, currency });
    return this.getWeeklyPlan();
  }

  updateWeeklyPlanItem(planItemId, { included, quantity, remove } = {}, { lang = 'en-US', currency = 'USD' } = {}) {
    if (!this.weeklyPlan) return null;
    const idx = this.weeklyPlan.items.findIndex(item => item.id === planItemId || item.productKey === planItemId);
    if (idx === -1) return null;

    if (remove === true) {
      this.weeklyPlan.items.splice(idx, 1);
      this._recalculateWeeklyPlan(this.weeklyPlan, { lang, currency });
      return this.getWeeklyPlan();
    }

    const item = this.weeklyPlan.items[idx];
    if (included !== undefined) {
      item.included = Boolean(included);
    }
    if (quantity !== undefined) {
      const numericQty = Number(quantity);
      if (!Number.isFinite(numericQty) || numericQty < 1) {
        throw new Error('Weekly plan quantity must be a finite number greater than or equal to 1.');
      }
      item.quantity = roundTo(numericQty, 2);
    }

    this._recalculateWeeklyPlan(this.weeklyPlan, { lang, currency });
    return this.getWeeklyPlan();
  }

  swapWeeklyPlanItem(planItemId, replacementProductOrId, { lang = 'en-US', currency = 'USD' } = {}) {
    if (!this.weeklyPlan) return null;
    const item = this.weeklyPlan.items.find(entry => entry.id === planItemId || entry.productKey === planItemId);
    if (!item) return null;

    const replacement = (typeof replacementProductOrId === 'object' && replacementProductOrId !== null)
      ? replacementProductOrId
      : this.productCatalog?.getById?.(replacementProductOrId);
    if (!replacement || !replacement.name) {
      throw new Error('Replacement product not found.');
    }
    const effectiveRepPrice = this._getProductPriceUsd(replacement);
    const repPrice = effectiveRepPrice !== null ? roundTo(effectiveRepPrice, 2) : null;
    if (repPrice === null) {
      throw new Error('Replacement product must have a valid positive price.');
    }
    if (item.product && !this._areMeasuresCompatible(item, item.product, replacement)) {
      throw new Error('Replacement product has an incompatible unit dimension.');
    }
    if (this._isItemOnCurrentList({ productId: replacement.id, name: replacement.name })) {
      throw new Error(`${replacement.name} is already on your shopping list.`);
    }

    const newKey = this.getProductIdentity({ productId: replacement.id, name: replacement.name });
    const duplicateInPlan = this.weeklyPlan.items.some(other => other.id !== item.id && other.productKey === newKey);
    if (duplicateInPlan) {
      throw new Error(`${replacement.name} is already in your weekly plan.`);
    }

    item.swappedFrom = item.name;
    item.product = replacement;
    item.productId = replacement.id ?? null;
    item.productKey = newKey;
    item.name = replacement.name;
    item.category = replacement.category || item.category;
    item.unit = this._getProductSize(replacement) || item.unit;
    item.unitPriceUsd = repPrice;
    item.estimatedTotalUsd = roundTo(repPrice * item.quantity, 2);
    const planKeys = new Set(this.weeklyPlan.items.map(entry => entry.productKey));
    item.swapOptions = this._getWeeklyPlanSwaps(replacement, item.quantity, planKeys);

    this._recalculateWeeklyPlan(this.weeklyPlan, { lang, currency });
    return this.getWeeklyPlan();
  }

  approveWeeklyPlan({ now = Date.now(), lang = 'en-US', currency = 'USD' } = {}) {
    if (!this.weeklyPlan) {
      return {
        approved: false,
        partial: false,
        reason: 'no_plan',
        wasStale: false,
        addedItems: [],
        skippedItems: [],
        failedItems: [],
        remainingPlan: null
      };
    }

    const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    this._recalculateWeeklyPlan(this.weeklyPlan, { lang, currency });
    const wasStale = Boolean(this.weeklyPlan.isStale);

    const selectedItems = this.weeklyPlan.items.filter(item => item.included);
    const currentList = [...(this.shoppingList?.getAll?.() || [])];
    const addedItems = [];
    const skippedItems = [];
    const failedItems = [];
    const resolvedPlanIds = new Set();

    for (const planItem of selectedItems) {
      const targetKey = this.getProductIdentity(planItem);
      const targetName = normalizeProductName(planItem.name);
      const alreadyOnList = currentList.some(existing => {
        if (planItem.productId != null && existing.productId != null && String(planItem.productId) === String(existing.productId)) {
          return true;
        }
        if (targetKey && this.getProductIdentity(existing) === targetKey) {
          return true;
        }
        return normalizeProductName(existing.name) === targetName;
      });

      if (alreadyOnList) {
        skippedItems.push(planItem);
        resolvedPlanIds.add(planItem.id);
        continue;
      }

      const qty = Number(planItem.quantity);
      if (!Number.isFinite(qty) || qty < 1) {
        failedItems.push({ item: planItem, error: 'Invalid quantity' });
        continue;
      }

      const newItem = {
        id: makeId(),
        name: planItem.name,
        category: planItem.category || 'Other',
        quantity: roundTo(qty, 2),
        unit: planItem.unit || 'pcs',
        productId: planItem.productId ?? undefined,
        completed: false
      };

      try {
        const result = this.shoppingList.add(newItem);
        if (result === false) {
          failedItems.push({ item: planItem, error: 'Failed to add item to shopping list' });
          continue;
        }
      } catch (err) {
        failedItems.push({ item: planItem, error: err?.message || 'Failed to add item to shopping list' });
        continue;
      }

      currentList.push(newItem);
      addedItems.push(newItem);
      resolvedPlanIds.add(planItem.id);

      if (planItem.signals.includes('replenishment')) {
        this.markReminderAdded(planItem.productKey, { now: safeNow });
      }
    }

    if (failedItems.length > 0) {
      this.weeklyPlan.items = this.weeklyPlan.items.filter(item => !resolvedPlanIds.has(item.id));
      this._recalculateWeeklyPlan(this.weeklyPlan, { lang, currency });
      return {
        approved: false,
        partial: addedItems.length > 0,
        wasStale,
        addedItems,
        skippedItems,
        failedItems,
        remainingPlan: this.getWeeklyPlan()
      };
    }

    this.weeklyPlan = null;
    return {
      approved: true,
      partial: false,
      wasStale,
      addedItems,
      skippedItems,
      failedItems: [],
      remainingPlan: null
    };
  }
}

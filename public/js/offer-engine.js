import { DEFAULT_REGION, getRegionConfig } from './i18n.js';

const SPOTLIGHT_DISCOUNTS = [10, 15, 20, 25];
const SPOTLIGHT_COUNT = 4;

function hashString(input) {
  let hash = 2166136261;
  const str = String(input || '');
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function getOfferWeekWindow(now = Date.now()) {
  const ts = typeof now === 'number' && Number.isFinite(now) ? now : Date.parse(now) || Date.now();
  const d = new Date(ts);
  const utcDay = d.getUTCDay(); // 0 = Sun .. 6 = Sat
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;

  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMonday));
  const sunday = new Date(Date.UTC(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate() + 6));

  // ISO week number calculation
  const thursday = new Date(Date.UTC(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate() + 3));
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil((((thursday - yearStart) / 86400000) + 1) / 7);
  const weekKey = `${thursday.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;

  const todayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const daysRemaining = Math.max(0, Math.round((sunday.getTime() - todayUtc) / 86400000));

  const fmt = (dateObj) => {
    try {
      return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(dateObj);
    } catch {
      return dateObj.toISOString().slice(0, 10);
    }
  };

  return {
    weekKey,
    startDate: monday.toISOString().slice(0, 10),
    endDate: sunday.toISOString().slice(0, 10),
    dateRangeLabel: `${fmt(monday)} – ${fmt(sunday)}`,
    daysRemaining,
  };
}

export class WeeklyOfferEngine {
  constructor(productCatalog, { nowFn = () => Date.now() } = {}) {
    this.productCatalog = productCatalog;
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
  }

  getWeekWindow(now = this.nowFn()) {
    return getOfferWeekWindow(now);
  }

  getWeeklyOffers({ regionCode = null, now = this.nowFn(), weekKey = null } = {}) {
    const resolvedRegion = getRegionConfig(regionCode)?.code ||
      this.productCatalog?.getRegion?.() ||
      DEFAULT_REGION;
    const windowInfo = this.getWeekWindow(now);
    const activeWeekKey = weekKey || windowInfo.weekKey;
    const products = this.productCatalog?.getAll?.() || [];
    if (!products.length) return [];

    const offers = [];
    const nonCoreProducts = [];

    for (const product of products) {
      const coreDeal = typeof this.productCatalog?.getDeal === 'function'
        ? this.productCatalog.getDeal(product, resolvedRegion)
        : null;
      if (coreDeal) {
        offers.push(this._buildOfferRecord(product, {
          discountPct: coreDeal.discountPct,
          badge: coreDeal.badge,
          isCoreDeal: true,
          isWeeklySpotlight: false,
          regionCode: resolvedRegion,
          weekKey: activeWeekKey,
          validUntilLabel: windowInfo.endDate,
        }));
      } else {
        nonCoreProducts.push(product);
      }
    }

    // Deterministically rotate SPOTLIGHT_COUNT weekly spotlight deals from non-core products
    const rankedSpotlight = nonCoreProducts
      .map((product) => ({
        product,
        score: hashString(`${activeWeekKey}:${resolvedRegion}:${product.id ?? product.name}`),
      }))
      .sort((a, b) => a.score - b.score)
      .slice(0, SPOTLIGHT_COUNT);

    for (const { product, score } of rankedSpotlight) {
      const discountPct = SPOTLIGHT_DISCOUNTS[score % SPOTLIGHT_DISCOUNTS.length];
      offers.push(this._buildOfferRecord(product, {
        discountPct,
        badge: `${discountPct}% OFF`,
        isCoreDeal: false,
        isWeeklySpotlight: true,
        regionCode: resolvedRegion,
        weekKey: activeWeekKey,
        validUntilLabel: windowInfo.endDate,
      }));
    }

    return offers.sort((a, b) => {
      if (a.isWeeklySpotlight !== b.isWeeklySpotlight) return a.isWeeklySpotlight ? -1 : 1;
      if (b.discountPct !== a.discountPct) return b.discountPct - a.discountPct;
      return String(a.name).localeCompare(String(b.name));
    });
  }

  getOfferForProduct(product, { regionCode = null, now = this.nowFn(), weekKey = null } = {}) {
    if (!product) return null;
    const offers = this.getWeeklyOffers({ regionCode, now, weekKey });
    return offers.find((o) =>
      (product.id != null && o.productId != null && String(o.productId) === String(product.id)) ||
      String(o.name || '').toLowerCase() === String(product.name || '').toLowerCase()
    ) || null;
  }

  getMatchedWeeklyOffers({
    shoppingList = null,
    recommendationEngine = null,
    regionCode = null,
    now = this.nowFn(),
    weekKey = null,
  } = {}) {
    const weekWindow = this.getWeekWindow(now);
    const activeWeekKey = weekKey || weekWindow.weekKey;
    const offers = this.getWeeklyOffers({ regionCode, now, weekKey: activeWeekKey });

    const listItems = (shoppingList?.getAll?.() || []).filter((i) => !i.completed);
    const reminders = recommendationEngine?.getReplenishmentReminders?.({ now }) || [];

    const listByProductId = new Map();
    const listByName = new Map();
    for (const item of listItems) {
      if (item.productId != null) listByProductId.set(String(item.productId), item);
      if (item.name) listByName.set(String(item.name).toLowerCase().trim(), item);
    }

    const reminderByProductId = new Map();
    const reminderByName = new Map();
    for (const rem of reminders) {
      if (rem.productId != null) reminderByProductId.set(String(rem.productId), rem);
      if (rem.name) reminderByName.set(String(rem.name).toLowerCase().trim(), rem);
    }

    let matchedOnListCount = 0;
    let matchedRestockCount = 0;
    let potentialSavingsUsd = 0;

    const enriched = offers.map((offer) => {
      const pid = offer.productId != null ? String(offer.productId) : null;
      const lowerName = String(offer.name || '').toLowerCase().trim();
      const listMatch = (pid && listByProductId.get(pid)) || listByName.get(lowerName) || null;
      const reminderMatch = (pid && reminderByProductId.get(pid)) || reminderByName.get(lowerName) || null;

      let matchType = 'weekly_spotlight';
      if (listMatch) {
        matchType = 'on_list';
        matchedOnListCount += 1;
        const qty = Math.max(1, Number(listMatch.quantity) || 1);
        potentialSavingsUsd += (offer.savingsUsd || 0) * qty;
      } else if (reminderMatch) {
        matchType = 'restock_due';
        matchedRestockCount += 1;
        potentialSavingsUsd += offer.savingsUsd || 0;
      }

      return {
        ...offer,
        matchType,
        matchedListItem: listMatch,
        matchedReminder: reminderMatch,
      };
    });

    const priorityRank = { on_list: 0, restock_due: 1, weekly_spotlight: 2 };
    enriched.sort((a, b) => {
      const rankDiff = priorityRank[a.matchType] - priorityRank[b.matchType];
      if (rankDiff !== 0) return rankDiff;
      if (b.discountPct !== a.discountPct) return b.discountPct - a.discountPct;
      return String(a.name).localeCompare(String(b.name));
    });

    return {
      weekWindow: { ...weekWindow, weekKey: activeWeekKey },
      offers: enriched,
      matchedOnListCount,
      matchedRestockCount,
      potentialSavingsUsd: Number(potentialSavingsUsd.toFixed(2)),
    };
  }

  _buildOfferRecord(product, { discountPct, badge, isCoreDeal, isWeeklySpotlight, regionCode, weekKey, validUntilLabel }) {
    const catalogOffer = typeof this.productCatalog?.getRegionalOffer === 'function'
      ? this.productCatalog.getRegionalOffer(product, regionCode)
      : {
          region: regionCode,
          price: product.price,
          currency: 'USD',
          priceUsd: product.price,
          isSampleUsdFallback: true,
        };

    const offerPriceUsd = typeof catalogOffer.priceUsd === 'number'
      ? Number(catalogOffer.priceUsd.toFixed(2))
      : Number((product.price || 0).toFixed(2));
    const originalPriceUsd = Number((offerPriceUsd / (1 - discountPct / 100)).toFixed(2));
    const savingsUsd = Number(Math.max(0, originalPriceUsd - offerPriceUsd).toFixed(2));

    const hasNative = !catalogOffer.isSampleUsdFallback && typeof catalogOffer.price === 'number';
    const offerNativePrice = hasNative ? Number(catalogOffer.price.toFixed(2)) : null;
    const originalNativePrice = hasNative
      ? Number((offerNativePrice / (1 - discountPct / 100)).toFixed(2))
      : null;
    const savingsNative = hasNative
      ? Number(Math.max(0, originalNativePrice - offerNativePrice).toFixed(2))
      : null;

    return {
      id: `offer:${weekKey}:${product.id ?? product.name}`,
      product,
      productId: product.id,
      name: product.name,
      category: product.category,
      discountPct,
      badge,
      isCoreDeal,
      isWeeklySpotlight,
      weekKey,
      validUntilLabel,
      offerPriceUsd,
      originalPriceUsd,
      savingsUsd,
      offerNativePrice,
      originalNativePrice,
      savingsNative,
      currency: catalogOffer.currency || 'USD',
      isSampleUsdFallback: Boolean(catalogOffer.isSampleUsdFallback),
    };
  }
}

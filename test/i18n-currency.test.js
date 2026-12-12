import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_EXCHANGE_RATES,
  CURRENCIES,
  REGIONS,
  TRANSLATIONS,
  applyExchangeRates,
  convertCurrency,
  evaluateFxFreshness,
  formatCurrencyAmount,
  formatMoney,
  formatRegionDate,
  getAllRegions,
  getCurrentExchangeRates,
  getDefaultRegionForCurrency,
  getRegionConfig,
  loadStoredRegion,
  refreshDailyExchangeRates,
  resetExchangeRatesToBuiltin,
  saveStoredRegion,
  translate,
} from '../public/js/i18n.js';

describe('i18n & Currency', () => {
  it('formats USD and INR cleanly', () => {
    assert.equal(formatMoney(10, 'USD'), '$10.00');
    assert.equal(formatMoney(10, 'INR'), '₹845.00');
    assert.equal(formatMoney(1, 'JPY'), '¥152');
    assert.ok(CURRENCIES.INR.symbol === '₹');
  });

  it('translates UI keys across EN, HI, TE, TA with fallback', () => {
    assert.equal(translate('shoppingListTitle', 'en-US'), 'Shopping List');
    assert.equal(translate('shoppingListTitle', 'hi-IN'), 'खरीदारी सूची');
    assert.equal(translate('shoppingListTitle', 'te-IN'), 'షాపింగ్ జాబితా');
    assert.equal(translate('shoppingListTitle', 'ta-IN'), 'ஷாப்பிங் பட்டியல்');
    assert.equal(translate('shoppingListTitle', 'xx-XX'), 'Shopping List');
  });

  it('provides complete Stage 4-6 UI translations across EN, HI, TE, and TA', () => {
    const stageKeys = [
      'replenishmentTitle',
      'comparisonTitle',
      'budgetSwapsTitle',
      'budgetSwapsSubtitle',
      'closeBtn',
      'addToListBtn',
      'onListBtn',
      'snoozeBtn',
      'dismissBtn',
      'swapBtn',
      'addBtn',
      'overdueBadge',
      'dueSoonBadge',
      'highConfidenceBadge',
      'mediumConfidenceBadge',
      'itemsInListLabel',
      'dealsOnly',
      'handsFree',
      'speaking',
      'didntCatch',
      'noMatchingItemsTitle',
      'noMatchingItemsSubtitle',
      'itemsCompletedLabel',
      'remainingLabel',
      'overByLabel',
      'overBudgetByLabel',
      'nearLimitLabel',
      'priceUnavailable',
      'lowestUnitPrice',
      'lowestPackPrice',
      'assistantBriefingLabel',
      'signalReplenishment',
      'signalCooccurrence',
      'signalHistory',
      'signalBudget',
      'signalBudgetSwap',
      'signalSeasonal',
      'signalDeal',
      'signalSubstitute',
      'reasonOverdue',
      'reasonDueSoon',
      'reasonCooccurrence',
      'reasonHistoryWindow',
      'reasonHistoryInterval',
      'reasonHistoryOnce',
      'reasonBudgetSwap',
      'reasonSeasonal',
      'reasonDeal',
      'reasonSubstitute',
      'budgetFits',
      'budgetUnpriced',
      'budgetExceeds',
      'briefingEmptyList',
      'briefingListStatus',
      'briefingOverBudget',
      'briefingRemainingBudget',
      'briefingNoCap',
      'briefingTopPicks',
      'briefingNoRecommendations',
      'explainNotFound',
      'explainPrefix',
      'dismissedSuggestionToast',
      'regionLabel',
      'currencyLabel',
      'languageLabel',
      'resetCurrencyBtn',
      'fxFallbackNote',
      'fxStaleNote',
      'fxCachedNote',
      'fxLiveNote',
      'budgetOriginNote',
      'sampleCatalogUsdNote',
    ];

    for (const key of stageKeys) {
      const en = TRANSLATIONS['en-US'][key];
      assert.ok(typeof en === 'string' && en.length > 0, `Missing en-US key: ${key}`);
      for (const locale of ['hi-IN', 'te-IN', 'ta-IN']) {
        const localized = TRANSLATIONS[locale][key];
        assert.ok(typeof localized === 'string' && localized.length > 0, `Missing ${locale} key: ${key}`);
        assert.notEqual(localized, en, `${locale}.${key} should be localized, not left in English`);
      }
    }
  });

  it('fetches and caches daily exchange rates in cloud mode without re-fetching same day', async () => {
    const store = new Map();
    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    };
    let fetchCount = 0;
    let requestedUrl = '';
    const mockFetch = async (url) => {
      requestedUrl = url;
      fetchCount += 1;
      return {
        ok: true,
        json: async () => ({
          result: 'success',
          base_code: 'USD',
          rates: { USD: 1, INR: 86.25, EUR: 0.94, GBP: 0.80, JPY: 154 },
        }),
      };
    };

    try {
      const first = await refreshDailyExchangeRates({
        runtimeMode: 'cloud',
        fetchFn: mockFetch,
        storage,
        now: new Date('2026-12-08T10:00:00Z'),
      });
      assert.equal(fetchCount, 1);
      assert.equal(requestedUrl, 'https://open.er-api.com/v6/latest/USD');
      assert.equal(first.rates.INR, 86.25);
      assert.equal(first.status, 'fresh');
      assert.equal(formatMoney(10, 'INR'), '₹862.50');

      const second = await refreshDailyExchangeRates({
        runtimeMode: 'cloud',
        fetchFn: mockFetch,
        storage,
        now: new Date('2026-12-08T18:00:00Z'),
      });
      assert.equal(fetchCount, 1);
      assert.equal(second.cached, true);
      assert.equal(second.status, 'cached');
    } finally {
      resetExchangeRatesToBuiltin();
    }
  });

  it('supports all 6 Market Regions, storage helpers, formatting, and zero-drift currency conversions', () => {
    const regions = getAllRegions();
    assert.deepEqual(regions.map(r => r.code), ['IN', 'US', 'GB', 'FR', 'DE', 'JP']);
    assert.equal(REGIONS.IN.currency, 'INR');
    assert.equal(getRegionConfig('in')?.code, 'IN');
    assert.equal(getRegionConfig('unknown'), null);
    assert.equal(getDefaultRegionForCurrency('GBP'), 'GB');
    assert.equal(getDefaultRegionForCurrency('EUR'), 'FR');

    const store = new Map();
    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    };
    assert.equal(loadStoredRegion(storage), 'US');
    assert.equal(saveStoredRegion('IN', storage), 'IN');
    assert.equal(loadStoredRegion(storage), 'IN');
    assert.equal(saveStoredRegion('XX', storage), null);

    // Zero-drift same-currency conversion & null on missing/invalid rates
    assert.equal(convertCurrency(5000, 'INR', 'INR'), 5000);
    assert.equal(convertCurrency(100, 'USD', 'INR'), 8450);
    assert.equal(convertCurrency(100, 'USD', 'XYZ'), null);
    assert.equal(convertCurrency(-5, 'USD', 'INR'), null);

    // Locale-aware currency & date formatting
    const formattedInr = formatCurrencyAmount(5000, 'INR', { regionCode: 'IN' });
    assert.ok(formattedInr.includes('5,000.00'));
    assert.ok(formattedInr.includes('₹'));
    const formattedDate = formatRegionDate('2026-12-11', { regionCode: 'US' });
    assert.ok(formattedDate.includes('2026'));
  });

  it('evaluates FX freshness accurately and preserves cached rates on malformed/error responses', async () => {
    const now = new Date('2026-12-11T12:00:00Z');
    assert.equal(evaluateFxFreshness(null, { now }).status, 'built-in');
    assert.equal(evaluateFxFreshness({ source: 'built-in', rates: BUILTIN_EXCHANGE_RATES }, { now }).isFallback, true);
    assert.equal(evaluateFxFreshness({ source: 'open.er-api.com', date: '2026-12-11', rates: BUILTIN_EXCHANGE_RATES }, { now }).status, 'fresh');
    assert.equal(evaluateFxFreshness({ source: 'open.er-api.com', date: '2026-12-10', rates: BUILTIN_EXCHANGE_RATES }, { now }).status, 'cached');
    const stale = evaluateFxFreshness({ source: 'open.er-api.com', date: '2026-12-08', rates: BUILTIN_EXCHANGE_RATES }, { now });
    assert.equal(stale.status, 'stale');
    assert.equal(stale.isStale, true);

    const store = new Map();
    store.set('voice_shopping_fx_rates', JSON.stringify({
      date: '2026-12-08',
      base: 'USD',
      rates: { USD: 1, INR: 85.5, EUR: 0.92, GBP: 0.79, JPY: 152 },
      source: 'open.er-api.com',
    }));
    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    };

    try {
      const result = await refreshDailyExchangeRates({
        runtimeMode: 'cloud',
        fetchFn: async () => ({
          ok: true,
          json: async () => ({ result: 'error', 'error-type': 'unsupported-code' }),
        }),
        storage,
        now,
      });
      assert.equal(result.status, 'stale');
      assert.equal(result.isStale, true);
      assert.equal(getCurrentExchangeRates().rates.INR, 85.5);
    } finally {
      resetExchangeRatesToBuiltin();
    }
  });
});

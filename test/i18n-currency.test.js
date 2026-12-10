import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRENCIES,
  TRANSLATIONS,
  applyExchangeRates,
  formatMoney,
  refreshDailyExchangeRates,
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
      assert.equal(formatMoney(10, 'INR'), '₹862.50');

      const second = await refreshDailyExchangeRates({
        runtimeMode: 'cloud',
        fetchFn: mockFetch,
        storage,
        now: new Date('2026-12-08T18:00:00Z'),
      });
      assert.equal(fetchCount, 1);
      assert.equal(second.cached, true);
    } finally {
      applyExchangeRates({ USD: 1, INR: 84.5, EUR: 0.92, GBP: 0.79, JPY: 152 });
    }
  });
});

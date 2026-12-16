export const CURRENCIES = {
  USD: { code: 'USD', symbol: '$', rate: 1, decimals: 2, label: 'USD ($)' },
  INR: { code: 'INR', symbol: '₹', rate: 84.5, decimals: 2, label: 'INR (₹)' },
  EUR: { code: 'EUR', symbol: '€', rate: 0.92, decimals: 2, label: 'EUR (€)' },
  GBP: { code: 'GBP', symbol: '£', rate: 0.79, decimals: 2, label: 'GBP (£)' },
  JPY: { code: 'JPY', symbol: '¥', rate: 152, decimals: 0, label: 'JPY (¥)' },
};

export const BUILTIN_EXCHANGE_RATES = Object.freeze({
  USD: 1,
  INR: 84.5,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 152,
});

export const REGIONS = {
  IN: { code: 'IN', name: 'India', currency: 'INR', locale: 'en-IN' },
  US: { code: 'US', name: 'United States', currency: 'USD', locale: 'en-US' },
  GB: { code: 'GB', name: 'United Kingdom', currency: 'GBP', locale: 'en-GB' },
  FR: { code: 'FR', name: 'France', currency: 'EUR', locale: 'fr-FR' },
  DE: { code: 'DE', name: 'Germany', currency: 'EUR', locale: 'de-DE' },
  JP: { code: 'JP', name: 'Japan', currency: 'JPY', locale: 'ja-JP' },
};

export const DEFAULT_REGION = 'US';
export const REGION_STORAGE_KEY = 'voice_shopping_region';
export const FX_STALE_DAYS = 1;

export function getRegionConfig(regionCode) {
  if (!regionCode || typeof regionCode !== 'string') return null;
  const normalized = regionCode.trim().toUpperCase();
  return REGIONS[normalized] || null;
}

export function getAllRegions() {
  return Object.values(REGIONS);
}

export function getDefaultRegionForCurrency(currencyCode) {
  const code = typeof currencyCode === 'string' ? currencyCode.trim().toUpperCase() : '';
  const map = {
    INR: 'IN',
    USD: 'US',
    GBP: 'GB',
    EUR: 'FR',
    JPY: 'JP',
  };
  return map[code] || null;
}

export function loadStoredRegion(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(REGION_STORAGE_KEY);
    const cfg = getRegionConfig(raw);
    return cfg ? cfg.code : DEFAULT_REGION;
  } catch {
    return DEFAULT_REGION;
  }
}

export function saveStoredRegion(regionCode, storage = globalThis.localStorage) {
  const cfg = getRegionConfig(regionCode);
  if (!cfg) return null;
  try {
    storage?.setItem?.(REGION_STORAGE_KEY, cfg.code);
  } catch {
    // Ignore storage errors
  }
  return cfg.code;
}

export function getCurrencyConfig(currencyCode = 'USD', rates = CURRENCIES) {
  if (!currencyCode || typeof currencyCode !== 'string' || !rates || typeof rates !== 'object') {
    return null;
  }
  const cfg = rates[currencyCode];
  if (!cfg || !Number.isFinite(Number(cfg.rate)) || Number(cfg.rate) <= 0) {
    return null;
  }
  return cfg;
}

export function convertToUsd(amount, currencyCode = 'USD', rates = CURRENCIES) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 0) return null;
  const cfg = getCurrencyConfig(currencyCode, rates);
  if (!cfg) return null;
  return Number((num / Number(cfg.rate)).toFixed(6));
}

export function convertFromUsd(usdAmount, currencyCode = 'USD', rates = CURRENCIES) {
  const num = Number(usdAmount);
  if (!Number.isFinite(num) || num < 0) return null;
  const cfg = getCurrencyConfig(currencyCode, rates);
  if (!cfg) return null;
  return Number((num * Number(cfg.rate)).toFixed(cfg.decimals ?? 2));
}

export function convertCurrency(amount, fromCurrency = 'USD', toCurrency = 'USD', rates = CURRENCIES) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 0) return null;
  const fromCfg = getCurrencyConfig(fromCurrency, rates);
  const toCfg = getCurrencyConfig(toCurrency, rates);
  if (!fromCfg || !toCfg) return null;
  if (fromCurrency === toCurrency) {
    return Number(num.toFixed(toCfg.decimals ?? 2));
  }
  const usd = num / Number(fromCfg.rate);
  if (!Number.isFinite(usd) || usd < 0) return null;
  return Number((usd * Number(toCfg.rate)).toFixed(toCfg.decimals ?? 2));
}

export function formatMoney(usdAmount, currencyCode = 'USD') {
  const cfg = CURRENCIES[currencyCode] || CURRENCIES.USD;
  const amount = (Number(usdAmount) || 0) * cfg.rate;
  return `${cfg.symbol}${amount.toFixed(cfg.decimals)}`;
}

export function formatCurrencyAmount(
  amount,
  currencyCode = 'USD',
  { regionCode = null, locale = null, useGrouping = true } = {}
) {
  const num = Number(amount);
  const cfg = CURRENCIES[currencyCode] || CURRENCIES.USD;
  const safeNum = Number.isFinite(num) ? num : 0;
  const resolvedRegion = getRegionConfig(regionCode) || getRegionConfig(getDefaultRegionForCurrency(cfg.code));
  const resolvedLocale = locale || resolvedRegion?.locale || 'en-US';
  const decimals = cfg.decimals ?? 2;
  try {
    return new Intl.NumberFormat(resolvedLocale, {
      style: 'currency',
      currency: cfg.code,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping,
    }).format(safeNum);
  } catch {
    return `${cfg.symbol}${safeNum.toFixed(decimals)}`;
  }
}

export function formatRegionDate(dateInput, { regionCode = DEFAULT_REGION, locale = null, dateStyle = 'medium' } = {}) {
  if (!dateInput) return '';
  const resolvedRegion = getRegionConfig(regionCode) || REGIONS[DEFAULT_REGION];
  const resolvedLocale = locale || resolvedRegion.locale || 'en-US';
  const isIsoDateOnly = typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim());
  const dateObj = isIsoDateOnly ? new Date(`${dateInput.trim()}T00:00:00Z`) : new Date(dateInput);
  if (Number.isNaN(dateObj.getTime())) return String(dateInput);
  try {
    return new Intl.DateTimeFormat(resolvedLocale, {
      dateStyle,
      ...(isIsoDateOnly ? { timeZone: 'UTC' } : {}),
    }).format(dateObj);
  } catch {
    return dateObj.toISOString().slice(0, 10);
  }
}

export const TRANSLATIONS = {
  'en-US': {
    brandTitle: 'Voice Assistant',
    brandBadge: 'Offline-First • $0 Cloud',
    navStudio: 'Shopping Studio',
    navCatalog: 'Catalog & Deals',
    navBudget: 'Budget & Insights',
    navDiagnostics: 'AI & Architecture',
    tapToSpeak: 'Tap to speak',
    listening: 'Listening…',
    processing: 'Processing intent…',
    understood: 'Understood',
    inputPlaceholder: "Try voice or type (e.g. 'Add 2 bottles of milk and 3 apples')",
    sendBtn: 'Send',
    demoLabel: 'Demo cases — tap to run:',
    shoppingListTitle: 'Shopping List',
    shareBtn: 'Share',
    clearDone: 'Clear done',
    clearAll: 'Clear all',
    filterPlaceholder: 'Filter items in list…',
    emptyTitle: 'Your shopping list is empty',
    emptySubtitle: 'Tap the microphone or run a demo case above to see voice commands in action',
    recommendedTitle: 'Recommended for you',
    estimatedTotal: 'Estimated Total',
    budgetCapLabel: 'Budget Cap',
    noCapSet: 'No cap set',
    catalogTitle: 'Product Catalog & Deals',
    catalogSubtitle: 'Browse verified items and add them to your list with one tap.',
    catalogSearchPlaceholder: 'Search catalog by name, brand, or category…',
    organicOnly: 'Organic only',
    budgetPageTitle: 'Budget & Category Insights',
    budgetPageSubtitle: 'Track spending cap, completion progress, and category breakdown.',
    categoryBreakdown: 'Spend by Category',
    diagPageTitle: 'NLP Intent Inspector & Architecture',
    diagPageSubtitle: 'Live parser engine metrics, AST output, and offline-first sync architecture.',
    replenishmentTitle: 'Replenishment Reminders',
    comparisonTitle: 'Product Comparison',
    budgetSwapsTitle: 'Cheaper Comparable Swaps',
    budgetSwapsSubtitle: 'Optional savings based on normalized unit price. Items are only swapped when you approve.',
    closeBtn: 'Close',
    addToListBtn: 'Add to list',
    onListBtn: 'On list',
    snoozeBtn: 'Snooze',
    dismissBtn: 'Dismiss',
    swapBtn: 'Swap',
    addBtn: 'Add',
    overdueBadge: 'Overdue',
    dueSoonBadge: 'Due soon',
    highConfidenceBadge: 'High confidence',
    mediumConfidenceBadge: 'Medium confidence',
    itemsInListLabel: 'Items in List',
    dealsOnly: 'Deals only',
    handsFree: 'Hands-free',
    speaking: 'Speaking…',
    didntCatch: "Didn't catch that",
    noMatchingItemsTitle: 'No matching items found',
    noMatchingItemsSubtitle: 'Try clearing your search or filter',
    itemsCompletedLabel: 'items completed',
    remainingLabel: 'remaining',
    overByLabel: 'Over by',
    overBudgetByLabel: 'Over budget by',
    nearLimitLabel: 'Near limit',
    priceUnavailable: 'Price unavailable',
    lowestUnitPrice: 'Lowest unit price',
    lowestPackPrice: 'Lowest pack price',
    assistantBriefingLabel: 'Assistant Briefing',
    signalReplenishment: 'Restock',
    signalCooccurrence: 'Bought together',
    signalHistory: 'Habit',
    signalBudget: 'Budget fit',
    signalBudgetSwap: 'Budget swap',
    signalSeasonal: 'In season',
    signalDeal: 'Deal',
    signalSubstitute: 'Alternative',
    reasonOverdue: '{name} is overdue by ~{days}d (usually every ~{interval}d).',
    reasonDueSoon: '{name} is due soon (usually every ~{interval}d).',
    reasonCooccurrence: 'Often bought with {anchor} ({pct}% of trips).',
    reasonHistoryWindow: 'Purchased {count} times in the last {window} days.',
    reasonHistoryInterval: 'Usually purchased every ~{interval} days.',
    reasonHistoryOnce: 'Purchased {name} once recently — reorder?',
    reasonBudgetSwap: 'Swap {current} for {replacement} to save {savings}.',
    reasonSeasonal: '{name} is in season now.',
    reasonDeal: '{badge} deal available on {name}.',
    reasonSubstitute: 'Smart alternative for {anchor}.',
    budgetFits: 'Fits remaining budget ({remaining} left).',
    budgetUnpriced: 'No reliable price estimate available.',
    budgetExceeds: 'Exceeds remaining budget by {excess}.',
    briefingEmptyList: 'Your list is empty.',
    briefingListStatus: '{count} item(s) on your list (~{total}).',
    briefingOverBudget: 'Over budget by {amount}.',
    briefingRemainingBudget: '{amount} budget remaining.',
    briefingNoCap: 'No budget cap set.',
    briefingTopPicks: 'Top picks: {picks}.',
    briefingNoRecommendations: 'No new recommendations right now.',
    explainNotFound: "I don't have a strong contextual signal for {name} right now.",
    explainPrefix: 'Recommended {name}: {reasons}',
    dismissedSuggestionToast: 'Dismissed suggestion for {name}.',
    weeklyPlanBtn: 'Weekly Plan',
    weeklyPlanTitle: 'Weekly Shopping Plan',
    weeklyPlanHorizon: '7-day draft',
    weeklyPlanRefresh: 'Refresh',
    weeklyPlanApprove: 'Approve Selected',
    weeklyPlanEmpty: 'No new items needed for the next 7 days based on your current list and history.',
    weeklyPlanCostLabel: 'Plan cost',
    weeklyPlanExistingLabel: 'Current list',
    weeklyPlanProjectedLabel: 'Projected total',
    weeklyPlanUnpricedNote: 'Excludes {count} unpriced item(s) ({names}) — not counted as free.',
    weeklyPlanStaleNote: 'Your shopping list or budget changed since this draft was generated. Totals have been updated.',
    weeklyPlanSwapTo: 'Swap to {name} (save {savings})',
    weeklyPlanRemoveBtn: 'Remove',
    weeklyPlanReasonDue: 'Due within {days}d (usually every ~{interval}d).',
    weeklyPlanReasonOverdue: 'Overdue by ~{days}d (usually every ~{interval}d).',
    weeklyPlanReasonStaple: 'Frequent staple ({count}x in last {window}d).',
    weeklyPlanReasonCooccurrence: 'Pairs with {anchor} ({pct}% of trips).',
    weeklyPlanReasonContextual: 'Recommended for this week.',
    weeklyPlanApprovedToast: 'Approved weekly plan: added {added} item(s).',
    weeklyPlanSkippedToast: 'Skipped {skipped} item(s) already on your list.',
    weeklyPlanDismissedToast: 'Weekly shopping plan draft dismissed.',
    regionLabel: 'Market Region',
    currencyLabel: 'Display Currency',
    languageLabel: 'Language',
    resetCurrencyBtn: 'Use market currency',
    fxFallbackNote: 'Built-in sample FX rates (not live)',
    fxStaleNote: 'Stale FX rate from {date}',
    fxCachedNote: 'Cached FX rate ({date})',
    fxLiveNote: 'Live FX ({date})',
    budgetOriginNote: 'Saved as {native} in {region} • converted via {source}',
    sampleCatalogUsdNote: 'Catalog prices are sample USD estimates converted for display.',
    sampleUsdFallbackBadge: 'USD est.',
    catalogRegionalMixedNote: '{regional} items use {region} sample prices/packs; {fallback} use converted sample USD estimates.',
    catalogRegionalAllNote: 'All {total} items use {region} sample prices/packs.',
    dashBasketLabel: 'Active Basket',
    dashSpendLabel: 'Estimated Spend',
    dashDealsLabel: 'Catalog & Deals',
    dashRemindersLabel: 'Restock & Plan',
    dashBrowseCatalog: 'Browse catalog',
    dashTapToPlan: 'Tap for 7-day plan',
    movableBasketTitle: 'Movable Basket',
    resetPositionBtn: 'Reset position',
    openStudioBtn: 'Open Studio',
    receiptExportBtn: 'Receipt / Export',
    movableBasketEmpty: 'Your basket is empty. Add items from voice or Catalog.',
    notificationsTitle: 'Notifications',
    markAllReadBtn: 'Mark all read',
    clearNotificationsBtn: 'Clear all',
    browserAlertsLabel: 'Browser alerts',
    notificationsEmpty: 'All caught up — no new alerts right now.',
    weeklyOffersTitle: 'Weekly Offers',
    matchedToBasketBadge: 'In your basket',
    matchedToRestockBadge: 'Restock match',
    weeklySpotlightBadge: 'Weekly spotlight',
    notifTypeRestock: 'Restock',
    notifTypeOffer: 'Weekly Offer',
    notifTypeBudget: 'Budget',
    pairRoleLabel: 'Device role',
    roleOwner: 'Owner',
    roleEditor: 'Editor',
    roleViewer: 'Viewer (read-only)',
    connectedDevicesTitle: 'Connected Devices',
    noConnectedDevices: 'No paired devices yet.',
    revokeAccessBtn: 'Revoke',
    readOnlyViewerNote: 'Read-only viewer: ask the list owner for Editor access to make changes.',
    recipeToCartTitle: 'Recipe-to-Cart',
    recipeToCartSubtitle: 'Pick a meal, adjust servings, and add only the missing ingredients to your basket.',
    recipeServingsLabel: 'Servings',
    recipeAddMissingBtn: 'Add Missing',
    recipeAddAllBtn: 'Add All',
    recipeInBasketBadge: 'In basket',
    recipeAllInBasket: 'All ingredients already in basket',
    voiceFeedTitle: 'Recent Commands',
    voiceFeedClearBtn: 'Clear',
    voiceFeedRerunBtn: 'Re-run',
    recipesChipLabel: 'Recipes',
  },
  'hi-IN': {
    brandTitle: 'वॉइस असिस्टेंट',
    brandBadge: 'ऑफ़लाइन-फ़र्स्ट • $0 क्लाउड',
    navStudio: 'शॉपिंग स्टूडियो',
    navCatalog: 'कैटलॉग और डील्स',
    navBudget: 'बजट और जानकारी',
    navDiagnostics: 'एआई और आर्किटेक्चर',
    tapToSpeak: 'बोलने के लिए टैप करें',
    listening: 'सुन रहे हैं…',
    processing: 'समझ रहे हैं…',
    understood: 'समझ गया',
    inputPlaceholder: "बोलें या लिखें (जैसे '2 दूध और 3 सेब जोड़ें')",
    sendBtn: 'भेजें',
    demoLabel: 'डेमो उदाहरण — चलाने के लिए टैप करें:',
    shoppingListTitle: 'खरीदारी सूची',
    shareBtn: 'शेयर',
    clearDone: 'पूर्ण हटाएं',
    clearAll: 'सब हटाएं',
    filterPlaceholder: 'सूची में आइटम खोजें…',
    emptyTitle: 'आपकी खरीदारी सूची खाली है',
    emptySubtitle: 'माइक दबाएं या ऊपर दिए गए डेमो उदाहरण आज़माएं',
    recommendedTitle: 'आपके लिए सुझाव',
    estimatedTotal: 'अनुमानित कुल',
    budgetCapLabel: 'बजट सीमा',
    noCapSet: 'कोई सीमा नहीं',
    catalogTitle: 'उत्पाद कैटलॉग और डील्स',
    catalogSubtitle: 'उपलब्ध उत्पाद देखें और एक टैप में सूची में जोड़ें।',
    catalogSearchPlaceholder: 'नाम, ब्रांड या श्रेणी से खोजें…',
    organicOnly: 'केवल ऑर्गेनिक',
    budgetPageTitle: 'बजट और श्रेणी विवरण',
    budgetPageSubtitle: 'खर्च सीमा, पूर्णता प्रगति और श्रेणीवार खर्च देखें।',
    categoryBreakdown: 'श्रेणी के अनुसार खर्च',
    diagPageTitle: 'एनएलपी इंस्पेक्टर और आर्किटेक्चर',
    diagPageSubtitle: 'लाइव पार्सर मेट्रिक्स, AST आउटपुट और ऑफ़लाइन-फ़र्स्ट सिंक डिज़ाइन।',
    replenishmentTitle: 'रीस्टॉक रिमाइंडर',
    comparisonTitle: 'उत्पाद तुलना',
    budgetSwapsTitle: 'सस्ते समान विकल्प',
    budgetSwapsSubtitle: 'सामान्यीकृत इकाई मूल्य पर आधारित वैकल्पिक बचत। केवल आपकी स्वीकृति पर बदला जाएगा।',
    closeBtn: 'बंद करें',
    addToListBtn: 'सूची में जोड़ें',
    onListBtn: 'सूची में है',
    snoozeBtn: 'टालें',
    dismissBtn: 'हटाएं',
    swapBtn: 'बदलें',
    addBtn: 'जोड़ें',
    overdueBadge: 'अतिदेय',
    dueSoonBadge: 'जल्द आवश्यक',
    highConfidenceBadge: 'उच्च विश्वास',
    mediumConfidenceBadge: 'मध्यम विश्वास',
    itemsInListLabel: 'सूची में आइटम',
    dealsOnly: 'केवल डील्स',
    handsFree: 'हैंड्स-फ्री',
    speaking: 'बोल रहे हैं…',
    didntCatch: 'समझ नहीं आया',
    noMatchingItemsTitle: 'कोई मिलता आइटम नहीं मिला',
    noMatchingItemsSubtitle: 'खोज या फ़िल्टर हटाकर देखें',
    itemsCompletedLabel: 'आइटम पूर्ण',
    remainingLabel: 'शेष',
    overByLabel: 'बजट से अधिक',
    overBudgetByLabel: 'बजट से अधिक',
    nearLimitLabel: 'सीमा के करीब',
    priceUnavailable: 'कीमत उपलब्ध नहीं',
    lowestUnitPrice: 'सबसे कम इकाई मूल्य',
    lowestPackPrice: 'सबसे कम पैक मूल्य',
    assistantBriefingLabel: 'सहायक सारांश',
    signalReplenishment: 'रीस्टॉक',
    signalCooccurrence: 'साथ खरीदा गया',
    signalHistory: 'आदत',
    signalBudget: 'बजट के अनुकूल',
    signalBudgetSwap: 'बजट विकल्प',
    signalSeasonal: 'मौसमी',
    signalDeal: 'डील',
    signalSubstitute: 'विकल्प',
    reasonOverdue: '{name} ~{days} दिन से अतिदेय है (आमतौर पर हर ~{interval} दिन)।',
    reasonDueSoon: '{name} जल्द आवश्यक है (आमतौर पर हर ~{interval} दिन)।',
    reasonCooccurrence: '{anchor} के साथ अक्सर खरीदा जाता है ({pct}% ट्रिप्स में)।',
    reasonHistoryWindow: 'पिछले {window} दिनों में {count} बार खरीदा गया।',
    reasonHistoryInterval: 'आमतौर पर हर ~{interval} दिन में खरीदा जाता है।',
    reasonHistoryOnce: '{name} हाल ही में एक बार खरीदा गया — फिर जोड़ें?',
    reasonBudgetSwap: '{current} की जगह {replacement} चुनें और {savings} बचाएं।',
    reasonSeasonal: '{name} अभी मौसम में है।',
    reasonDeal: '{name} पर {badge} डील उपलब्ध है।',
    reasonSubstitute: '{anchor} का स्मार्ट विकल्प।',
    budgetFits: 'बचे बजट में फिट ({remaining} शेष)।',
    budgetUnpriced: 'विश्वसनीय कीमत अनुमान उपलब्ध नहीं।',
    budgetExceeds: 'बचे बजट से {excess} अधिक।',
    briefingEmptyList: 'आपकी खरीदारी सूची खाली है।',
    briefingListStatus: 'सूची में {count} आइटम (~{total})।',
    briefingOverBudget: 'बजट से {amount} अधिक।',
    briefingRemainingBudget: '{amount} बजट शेष।',
    briefingNoCap: 'कोई बजट सीमा तय नहीं।',
    briefingTopPicks: 'मुख्य सुझाव: {picks}।',
    briefingNoRecommendations: 'अभी कोई नया सुझाव नहीं है।',
    explainNotFound: 'अभी {name} के लिए कोई मजबूत संदर्भ संकेत नहीं है।',
    explainPrefix: '{name} का सुझाव: {reasons}',
    dismissedSuggestionToast: '{name} का सुझाव हटाया गया।',
    weeklyPlanBtn: 'साप्ताहिक प्लान',
    weeklyPlanTitle: 'साप्ताहिक शॉपिंग प्लान',
    weeklyPlanHorizon: '7-दिन ड्राफ्ट',
    weeklyPlanRefresh: 'रीफ्रेश',
    weeklyPlanApprove: 'चयनित स्वीकृत करें',
    weeklyPlanEmpty: 'आपकी वर्तमान सूची और इतिहास के आधार पर अगले 7 दिनों के लिए कोई नया आइटम आवश्यक नहीं है।',
    weeklyPlanCostLabel: 'प्लान खर्च',
    weeklyPlanExistingLabel: 'वर्तमान सूची',
    weeklyPlanProjectedLabel: 'अनुमानित कुल',
    weeklyPlanUnpricedNote: '{count} बिना कीमत वाले आइटम ({names}) शामिल नहीं — इन्हें मुफ्त नहीं माना गया है।',
    weeklyPlanStaleNote: 'इस ड्राफ्ट के बाद आपकी सूची या बजट बदला है। कुल राशि अपडेट कर दी गई है।',
    weeklyPlanSwapTo: '{name} से बदलें ({savings} बचाएं)',
    weeklyPlanRemoveBtn: 'हटाएं',
    weeklyPlanReasonDue: '{days} दिनों में आवश्यक (आमतौर पर हर ~{interval} दिन)।',
    weeklyPlanReasonOverdue: '~{days} दिन से अतिदेय (आमतौर पर हर ~{interval} दिन)।',
    weeklyPlanReasonStaple: 'नियमित आइटम (पिछले {window} दिनों में {count} बार)।',
    weeklyPlanReasonCooccurrence: '{anchor} के साथ खरीदा जाता है ({pct}% ट्रिप्स)।',
    weeklyPlanReasonContextual: 'इस सप्ताह के लिए अनुशंसित।',
    weeklyPlanApprovedToast: 'साप्ताहिक प्लान स्वीकृत: {added} आइटम जोड़े गए।',
    weeklyPlanSkippedToast: 'सूची में पहले से मौजूद {skipped} आइटम छोड़े गए।',
    weeklyPlanDismissedToast: 'साप्ताहिक शॉपिंग प्लान ड्राफ्ट हटाया गया।',
    regionLabel: 'बाज़ार क्षेत्र',
    currencyLabel: 'प्रदर्शन मुद्रा',
    languageLabel: 'भाषा',
    resetCurrencyBtn: 'बाज़ार मुद्रा चुनें',
    fxFallbackNote: 'अंतर्निहित नमूना FX दरें (लाइव नहीं)',
    fxStaleNote: '{date} की पुरानी FX दर',
    fxCachedNote: 'कैश की गई FX दर ({date})',
    fxLiveNote: 'लाइव FX ({date})',
    budgetOriginNote: '{region} में {native} के रूप में सहेजा गया • {source} द्वारा परिवर्तित',
    sampleCatalogUsdNote: 'कैटलॉग कीमतें नमूना USD अनुमान हैं जिन्हें प्रदर्शन के लिए बदला गया है।',
    sampleUsdFallbackBadge: 'USD अनुमान',
    catalogRegionalMixedNote: '{regional} आइटम {region} की नमूना कीमतों/पैक का उपयोग करते हैं; {fallback} परिवर्तित नमूना USD अनुमान का उपयोग करते हैं।',
    catalogRegionalAllNote: 'सभी {total} आइटम {region} की नमूना कीमतों/पैक का उपयोग करते हैं।',
    dashBasketLabel: 'सक्रिय बास्केट',
    dashSpendLabel: 'अनुमानित खर्च',
    dashDealsLabel: 'कैटलॉग और डील्स',
    dashRemindersLabel: 'रीस्टॉक और प्लान',
    dashBrowseCatalog: 'कैटलॉग देखें',
    dashTapToPlan: '7-दिन प्लान के लिए टैप करें',
    movableBasketTitle: 'मूवेबल बास्केट',
    resetPositionBtn: 'स्थिति रीसेट करें',
    openStudioBtn: 'स्टूडियो खोलें',
    receiptExportBtn: 'रसीद / एक्सपोर्ट',
    movableBasketEmpty: 'आपका बास्केट खाली है। वॉइस या कैटलॉग से आइटम जोड़ें।',
    notificationsTitle: 'सूचनाएं',
    markAllReadBtn: 'सभी को पढ़ा हुआ चिह्नित करें',
    clearNotificationsBtn: 'सभी साफ़ करें',
    browserAlertsLabel: 'ब्राउज़र अलर्ट',
    notificationsEmpty: 'सब अपडेट है — अभी कोई नया अलर्ट नहीं है।',
    weeklyOffersTitle: 'साप्ताहिक ऑफ़र',
    matchedToBasketBadge: 'आपके बास्केट में',
    matchedToRestockBadge: 'रीस्टॉक मैच',
    weeklySpotlightBadge: 'साप्ताहिक स्पॉटलाइट',
    notifTypeRestock: 'रीस्टॉक',
    notifTypeOffer: 'साप्ताहिक ऑफ़र',
    notifTypeBudget: 'बजट',
    pairRoleLabel: 'डिवाइस भूमिका',
    roleOwner: 'मालिक',
    roleEditor: 'संपादक',
    roleViewer: 'दर्शक (केवल पढ़ने योग्य)',
    connectedDevicesTitle: 'जुड़े हुए डिवाइस',
    noConnectedDevices: 'अभी कोई डिवाइस जुड़ा नहीं है।',
    revokeAccessBtn: 'हटाएं',
    readOnlyViewerNote: 'केवल पढ़ने योग्य दर्शक: बदलाव करने के लिए सूची मालिक से संपादक अनुमति मांगें।',
    recipeToCartTitle: 'रेसिपी-टू-कार्ट',
    recipeToCartSubtitle: 'कोई रेसिपी चुनें, सर्विंग्स सेट करें, और केवल छूटी हुई सामग्री बास्केट में जोड़ें।',
    recipeServingsLabel: 'सर्विंग्स',
    recipeAddMissingBtn: 'बाकी जोड़ें',
    recipeAddAllBtn: 'सभी जोड़ें',
    recipeInBasketBadge: 'बास्केट में है',
    recipeAllInBasket: 'सभी सामग्री पहले से बास्केट में है',
    voiceFeedTitle: 'हाल के कमांड',
    voiceFeedClearBtn: 'साफ़ करें',
    voiceFeedRerunBtn: 'फिर चलाएं',
    recipesChipLabel: 'रेसिपी',
  },
  'te-IN': {
    brandTitle: 'వాయిస్ అసిస్టెంట్',
    brandBadge: 'ఆఫ్‌లైన్-ఫస్ట్ • $0 క్లౌడ్',
    navStudio: 'షాపింగ్ స్టూడియో',
    navCatalog: 'కేటలాగ్ & డీల్స్',
    navBudget: 'బడ్జెట్ & వివరాలు',
    navDiagnostics: 'AI & ఆర్కిటెక్చర్',
    tapToSpeak: 'మాట్లాడటానికి నొక్కండి',
    listening: 'వింటున్నాను…',
    processing: 'ప్రాసెస్ చేస్తోంది…',
    understood: 'అర్థమైంది',
    inputPlaceholder: "మాట్లాడండి లేదా టైప్ చేయండి (ఉదా. 'Add 2 milk')",
    sendBtn: 'పంపండి',
    demoLabel: 'డెమో ఉదాహరణలు — నొక్కండి:',
    shoppingListTitle: 'షాపింగ్ జాబితా',
    shareBtn: 'షేర్',
    clearDone: 'పూర్తయినవి తొలగించు',
    clearAll: 'అన్నీ తొలగించు',
    filterPlaceholder: 'జాబితాలో శోధించండి…',
    emptyTitle: 'మీ షాపింగ్ జాబితా ఖాళీగా ఉంది',
    emptySubtitle: 'మైక్రోఫోన్ నొక్కండి లేదా పైన డెమో నడపండి',
    recommendedTitle: 'మీ కోసం సూచనలు',
    estimatedTotal: 'అంచనా మొత్తం',
    budgetCapLabel: 'బడ్జెట్ పరిమితి',
    noCapSet: 'పరిమితి లేదు',
    catalogTitle: 'ఉత్పత్తుల కేటలాగ్ & డీల్స్',
    catalogSubtitle: 'అందుబాటులో ఉన్న వస్తువులను ఒకే ట్యాప్‌తో జోడించండి.',
    catalogSearchPlaceholder: 'పేరు, బ్రాండ్ లేదా వర్గం ద్వారా వెతకండి…',
    organicOnly: 'ఆర్గానిక్ మాత్రమే',
    budgetPageTitle: 'బడ్జెట్ & వర్గ వివరాలు',
    budgetPageSubtitle: 'ఖర్చు పరిమితి, పురోగతి మరియు వర్గాల వారీగా ఖర్చు చూడండి.',
    categoryBreakdown: 'వర్గం వారీగా ఖర్చు',
    diagPageTitle: 'NLP ఇన్‌స్పెక్టర్ & ఆర్కిటెక్చర్',
    diagPageSubtitle: 'లైవ్ పార్సర్ మెట్రిక్స్ మరియు ఆఫ్‌లైన్-ఫస్ట్ సింక్ నిర్మాణం.',
    replenishmentTitle: 'రీస్టాక్ రిమైండర్లు',
    comparisonTitle: 'ఉత్పత్తుల పోలిక',
    budgetSwapsTitle: 'తక్కువ ధర ప్రత్యామ్నాయాలు',
    budgetSwapsSubtitle: 'యూనిట్ ధర ఆధారంగా ఐచ్ఛిక పొదుపు. మీ అనుమతితోనే మార్చబడుతుంది.',
    closeBtn: 'మూసివేయి',
    addToListBtn: 'జాబితాలో చేర్చు',
    onListBtn: 'జాబితాలో ఉంది',
    snoozeBtn: 'స్నూజ్',
    dismissBtn: 'తొలగించు',
    swapBtn: 'మార్చు',
    addBtn: 'జోడించు',
    overdueBadge: 'గడువు దాటింది',
    dueSoonBadge: 'త్వరలో అవసరం',
    highConfidenceBadge: 'అధిక నమ్మకం',
    mediumConfidenceBadge: 'మధ్యస్థ నమ్మకం',
    itemsInListLabel: 'జాబితాలోని వస్తువులు',
    dealsOnly: 'డీల్స్ మాత్రమే',
    handsFree: 'హ్యాండ్స్-ఫ్రీ',
    speaking: 'మాట్లాడుతోంది…',
    didntCatch: 'అర్థం కాలేదు',
    noMatchingItemsTitle: 'సరిపోలే వస్తువులు లేవు',
    noMatchingItemsSubtitle: 'శోధన లేదా ఫిల్టర్ తొలగించండి',
    itemsCompletedLabel: 'వస్తువులు పూర్తయ్యాయి',
    remainingLabel: 'మిగిలింది',
    overByLabel: 'బడ్జెట్‌కు మించి',
    overBudgetByLabel: 'బడ్జెట్‌కు మించి',
    nearLimitLabel: 'పరిమితికి దగ్గరగా',
    priceUnavailable: 'ధర అందుబాటులో లేదు',
    lowestUnitPrice: 'అత్యల్ప యూనిట్ ధర',
    lowestPackPrice: 'అత్యల్ప ప్యాక్ ధర',
    assistantBriefingLabel: 'సహాయక సారాంశం',
    signalReplenishment: 'రీస్టాక్',
    signalCooccurrence: 'కలిసి కొన్నారు',
    signalHistory: 'అలవాటు',
    signalBudget: 'బడ్జెట్‌కు సరిపోతుంది',
    signalBudgetSwap: 'బడ్జెట్ మార్పు',
    signalSeasonal: 'సీజనల్',
    signalDeal: 'డీల్',
    signalSubstitute: 'ప్రత్యామ్నాయం',
    reasonOverdue: '{name} ~{days} రోజులు ఆలస్యమైంది (సాధారణంగా ప్రతి ~{interval} రోజులకు).',
    reasonDueSoon: '{name} త్వరలో అవసరం (సాధారణంగా ప్రతి ~{interval} రోజులకు).',
    reasonCooccurrence: '{anchor} తో తరచుగా కొనుగోలు చేయబడుతుంది ({pct}% ట్రిప్పుల్లో).',
    reasonHistoryWindow: 'గత {window} రోజుల్లో {count} సార్లు కొనుగోలు చేశారు.',
    reasonHistoryInterval: 'సాధారణంగా ప్రతి ~{interval} రోజులకు కొనుగోలు చేస్తారు.',
    reasonHistoryOnce: '{name} ఇటీవల ఒకసారి కొన్నారు — మళ్లీ చేర్చాలా?',
    reasonBudgetSwap: '{current} బదులు {replacement} తీసుకుంటే {savings} ఆదా.',
    reasonSeasonal: '{name} ఇప్పుడు సీజన్‌లో ఉంది.',
    reasonDeal: '{name} పై {badge} డీల్ అందుబాటులో ఉంది.',
    reasonSubstitute: '{anchor} కి స్మార్ట్ ప్రత్యామ్నాయం.',
    budgetFits: 'మిగిలిన బడ్జెట్‌లో సరిపోతుంది ({remaining} మిగిలింది).',
    budgetUnpriced: 'ఖచ్చితమైన ధర అంచనా అందుబాటులో లేదు.',
    budgetExceeds: 'మిగిలిన బడ్జెట్ కంటే {excess} ఎక్కువ.',
    briefingEmptyList: 'మీ షాపింగ్ జాబితా ఖాళీగా ఉంది.',
    briefingListStatus: 'జాబితాలో {count} వస్తువులు (~{total}).',
    briefingOverBudget: 'బడ్జెట్ కంటే {amount} ఎక్కువ.',
    briefingRemainingBudget: '{amount} బడ్జెట్ మిగిలింది.',
    briefingNoCap: 'బడ్జెట్ పరిమితి సెట్ చేయలేదు.',
    briefingTopPicks: 'ముఖ్య సూచనలు: {picks}.',
    briefingNoRecommendations: 'ప్రస్తుతం కొత్త సూచనలు లేవు.',
    explainNotFound: 'ప్రస్తుతం {name} కోసం బలమైన సందర్భ సంకేతం లేదు.',
    explainPrefix: '{name} సూచన: {reasons}',
    dismissedSuggestionToast: '{name} సూచనను తొలగించాము.',
    weeklyPlanBtn: 'వారపు ప్లాన్',
    weeklyPlanTitle: 'వారపు షాపింగ్ ప్లాన్',
    weeklyPlanHorizon: '7-రోజుల డ్రాఫ్ట్',
    weeklyPlanRefresh: 'రిఫ్రెష్',
    weeklyPlanApprove: 'ఎంచుకున్నవి ఆమోదించు',
    weeklyPlanEmpty: 'మీ ప్రస్తుత జాబితా మరియు చరిత్ర ఆధారంగా వచ్చే 7 రోజులకు కొత్త వస్తువులు అవసరం లేదు.',
    weeklyPlanCostLabel: 'ప్లాన్ ఖర్చు',
    weeklyPlanExistingLabel: 'ప్రస్తుత జాబితా',
    weeklyPlanProjectedLabel: 'అంచనా మొత్తం',
    weeklyPlanUnpricedNote: 'ధర లేని {count} వస్తువు(లు) ({names}) మినహాయించబడ్డాయి — ఉచితంగా లెక్కించబడలేదు.',
    weeklyPlanStaleNote: 'ఈ డ్రాఫ్ట్ తర్వాత మీ జాబితా లేదా బడ్జెట్ మారింది. మొత్తాలు అప్‌డేట్ చేయబడ్డాయి.',
    weeklyPlanSwapTo: '{name} కి మార్చండి ({savings} ఆదా)',
    weeklyPlanRemoveBtn: 'తొలగించు',
    weeklyPlanReasonDue: '{days} రోజుల్లో అవసరం (సాధారణంగా ప్రతి ~{interval} రోజులకు).',
    weeklyPlanReasonOverdue: '~{days} రోజులు ఆలస్యమైంది (సాధారణంగా ప్రతి ~{interval} రోజులకు).',
    weeklyPlanReasonStaple: 'తరచుగా కొనే వస్తువు (గత {window} రోజుల్లో {count} సార్లు).',
    weeklyPlanReasonCooccurrence: '{anchor} తో కలిపి కొన్నారు ({pct}% ట్రిప్పులు).',
    weeklyPlanReasonContextual: 'ఈ వారం కోసం సిఫార్సు చేయబడింది.',
    weeklyPlanApprovedToast: 'వారపు ప్లాన్ ఆమోదించబడింది: {added} వస్తువు(లు) జోడించబడ్డాయి.',
    weeklyPlanSkippedToast: 'జాబితాలో ఇప్పటికే ఉన్న {skipped} వస్తువు(లు) దాటవేయబడ్డాయి.',
    weeklyPlanDismissedToast: 'వారపు షాపింగ్ ప్లాన్ డ్రాఫ్ట్ తొలగించబడింది.',
    regionLabel: 'మార్కెట్ ప్రాంతం',
    currencyLabel: 'ప్రదర్శన కరెన్సీ',
    languageLabel: 'భాష',
    resetCurrencyBtn: 'మార్కెట్ కరెన్సీ వాడండి',
    fxFallbackNote: 'అంతర్నిర్మిత నమూనా FX ధరలు (లైవ్ కాదు)',
    fxStaleNote: '{date} నాటి పాత FX ధర',
    fxCachedNote: 'క్యాష్ చేసిన FX ధర ({date})',
    fxLiveNote: 'లైవ్ FX ({date})',
    budgetOriginNote: '{region}లో {native}గా సేవ్ చేయబడింది • {source} ద్వారా మార్చబడింది',
    sampleCatalogUsdNote: 'కేటలాగ్ ధరలు ప్రదర్శన కోసం మార్చబడిన నమూనా USD అంచనాలు.',
    sampleUsdFallbackBadge: 'USD అంచనా',
    catalogRegionalMixedNote: '{regional} వస్తువులు {region} నమూనా ధరలు/ప్యాక్‌లను ఉపయోగిస్తాయి; {fallback} మార్చబడిన నమూనా USD అంచనాలను ఉపయోగిస్తాయి.',
    catalogRegionalAllNote: 'మొత్తం {total} వస్తువులు {region} నమూనా ధరలు/ప్యాక్‌లను ఉపయోగిస్తాయి.',
    dashBasketLabel: 'యాక్టివ్ బాస్కెట్',
    dashSpendLabel: 'అంచనా ఖర్చు',
    dashDealsLabel: 'కేటలాగ్ & డీల్స్',
    dashRemindersLabel: 'రీస్టాక్ & ప్లాన్',
    dashBrowseCatalog: 'కేటలాగ్ చూడండి',
    dashTapToPlan: '7-రోజుల ప్లాన్ కోసం నొక్కండి',
    movableBasketTitle: 'మూవబుల్ బాస్కెట్',
    resetPositionBtn: 'స్థానం రీసెట్',
    openStudioBtn: 'స్టూడియో తెరువు',
    receiptExportBtn: 'రసీదు / ఎక్స్‌పోర్ట్',
    movableBasketEmpty: 'మీ బాస్కెట్ ఖాళీగా ఉంది. వాయిస్ లేదా కేటలాగ్ నుండి జోడించండి.',
    notificationsTitle: 'నోటిఫికేషన్లు',
    markAllReadBtn: 'అన్నీ చదివినట్లు గుర్తించు',
    clearNotificationsBtn: 'అన్నీ తొలగించు',
    browserAlertsLabel: 'బ్రౌజర్ అలర్ట్‌లు',
    notificationsEmpty: 'అన్నీ అప్‌డేట్ అయ్యాయి — ప్రస్తుతం కొత్త అలర్ట్‌లు లేవు.',
    weeklyOffersTitle: 'వారపు ఆఫర్లు',
    matchedToBasketBadge: 'మీ బాస్కెట్‌లో',
    matchedToRestockBadge: 'రీస్టాక్ మ్యాచ్',
    weeklySpotlightBadge: 'వారపు స్పాట్‌లైట్',
    notifTypeRestock: 'రీస్టాక్',
    notifTypeOffer: 'వారపు ఆఫర్',
    notifTypeBudget: 'బడ్జెట్',
    pairRoleLabel: 'పరికర పాత్ర',
    roleOwner: 'యజమాని',
    roleEditor: 'ఎడిటర్',
    roleViewer: 'వీక్షకుడు (చదవడానికి మాత్రమే)',
    connectedDevicesTitle: 'కనెక్ట్ అయిన పరికరాలు',
    noConnectedDevices: 'ఇంకా ఏ పరికరాలు జతచేయబడలేదు.',
    revokeAccessBtn: 'తొలగించు',
    readOnlyViewerNote: 'చదవడానికి మాత్రమే వీక్షకుడు: మార్పులు చేయడానికి యజమానిని ఎడిటర్ అనుమతి అడగండి.',
    recipeToCartTitle: 'రెసిపీ-టు-కార్ట్',
    recipeToCartSubtitle: 'రెసిపీని ఎంచుకుని, సర్వింగ్స్ మార్చి, లేని పదార్థాలను మాత్రమే బాస్కెట్‌లో చేర్చండి.',
    recipeServingsLabel: 'సర్వింగ్స్',
    recipeAddMissingBtn: 'లేనివి చేర్చు',
    recipeAddAllBtn: 'అన్నీ చేర్చు',
    recipeInBasketBadge: 'బాస్కెట్‌లో ఉంది',
    recipeAllInBasket: 'అన్ని పదార్థాలు ఇప్పటికే బాస్కెట్‌లో ఉన్నాయి',
    voiceFeedTitle: 'ఇటీవలి కమాండ్‌లు',
    voiceFeedClearBtn: 'క్లియర్',
    voiceFeedRerunBtn: 'మళ్లీ నడుపు',
    recipesChipLabel: 'రెసిపీలు',
  },
  'ta-IN': {
    brandTitle: 'குரல் உதவியாளர்',
    brandBadge: 'ஆஃப்லைன்-முதல் • $0 கிளவுட்',
    navStudio: 'ஷாப்பிங் ஸ்டுடியோ',
    navCatalog: 'பட்டியல் & சலுகைகள்',
    navBudget: 'பட்ஜெட் & விவரம்',
    navDiagnostics: 'AI & கட்டமைப்பு',
    tapToSpeak: 'பேச தட்டவும்',
    listening: 'கேட்கிறது…',
    processing: 'செயலாக்குகிறது…',
    understood: 'புரிந்தது',
    inputPlaceholder: "பேசவும் அல்லது தட்டச்சு செய்யவும் (எ.கா. 'Add 2 milk')",
    sendBtn: 'அனுப்பு',
    demoLabel: 'மாதிரி கட்டளைகள் — தட்டவும்:',
    shoppingListTitle: 'ஷாப்பிங் பட்டியல்',
    shareBtn: 'பகிர்',
    clearDone: 'முடிந்ததை நீக்கு',
    clearAll: 'அனைத்தும் நீக்கு',
    filterPlaceholder: 'பட்டியலில் தேடு…',
    emptyTitle: 'உங்கள் ஷாப்பிங் பட்டியல் காலியாக உள்ளது',
    emptySubtitle: 'மைக்கை அழுத்தவும் அல்லது மேலுள்ள மாதிரியை இயக்கவும்',
    recommendedTitle: 'உங்களுக்கான பரிந்துரைகள்',
    estimatedTotal: 'மதிப்பிடப்பட்ட மொத்தம்',
    budgetCapLabel: 'பட்ஜெட் வரம்பு',
    noCapSet: 'வரம்பு இல்லை',
    catalogTitle: 'பொருட்கள் பட்டியல் & சலுகைகள்',
    catalogSubtitle: 'பொருட்களைப் பார்த்து ஒரே தட்டில் பட்டியலில் சேர்க்கவும்.',
    catalogSearchPlaceholder: 'பெயர், பிராண்ட் அல்லது வகையால் தேடு…',
    organicOnly: 'ஆர்கானிக் மட்டும்',
    budgetPageTitle: 'பட்ஜெட் & வகை விவரங்கள்',
    budgetPageSubtitle: 'செலவு வரம்பு, முன்னேற்றம் மற்றும் வகை வாரியான செலவைப் பார்க்கவும்.',
    categoryBreakdown: 'வகை வாரியான செலவு',
    diagPageTitle: 'NLP ஆய்வாளர் & கட்டமைப்பு',
    diagPageSubtitle: 'நேரடி பார்சர் அளவீடுகள் மற்றும் ஆஃப்லைன்-முதல் ஒத்திசைவு.',
    replenishmentTitle: 'மீள்நிரப்பு நினைவூட்டல்கள்',
    comparisonTitle: 'தயாரிப்பு ஒப்பீடு',
    budgetSwapsTitle: 'மலிவான ஒத்த மாற்றுகள்',
    budgetSwapsSubtitle: 'அலகு விலையின் அடிப்படையில் விருப்பச் சேமிப்பு. உங்கள் ஒப்புதலுடன் மட்டுமே மாற்றப்படும்.',
    closeBtn: 'மூடு',
    addToListBtn: 'பட்டியலில் சேர்',
    onListBtn: 'பட்டியலில் உள்ளது',
    snoozeBtn: 'ஒத்திவை',
    dismissBtn: 'நிராகரி',
    swapBtn: 'மாற்று',
    addBtn: 'சேர்',
    overdueBadge: 'தாமதமானது',
    dueSoonBadge: 'விரைவில் தேவை',
    highConfidenceBadge: 'உயர் நம்பிக்கை',
    mediumConfidenceBadge: 'நடுத்தர நம்பிக்கை',
    itemsInListLabel: 'பட்டியலில் உள்ளவை',
    dealsOnly: 'சலுகைகள் மட்டும்',
    handsFree: 'ஹேண்ட்ஸ்-ஃப்ரீ',
    speaking: 'பேசுகிறது…',
    didntCatch: 'புரியவில்லை',
    noMatchingItemsTitle: 'பொருத்தமானவை இல்லை',
    noMatchingItemsSubtitle: 'தேடல் அல்லது வடிகட்டியை நீக்கவும்',
    itemsCompletedLabel: 'பொருட்கள் முடிந்தன',
    remainingLabel: 'மீதம்',
    overByLabel: 'பட்ஜெட்டை விட அதிகம்',
    overBudgetByLabel: 'பட்ஜெட்டை விட அதிகம்',
    nearLimitLabel: 'வரம்புக்கு அருகில்',
    priceUnavailable: 'விலை இல்லை',
    lowestUnitPrice: 'குறைந்த அலகு விலை',
    lowestPackPrice: 'குறைந்த பேக் விலை',
    assistantBriefingLabel: 'உதவியாளர் சுருக்கம்',
    signalReplenishment: 'மீள்நிரப்பு',
    signalCooccurrence: 'சேர்த்து வாங்கப்பட்டது',
    signalHistory: 'வழக்கம்',
    signalBudget: 'பட்ஜெட்டிற்கு ஏற்றது',
    signalBudgetSwap: 'பட்ஜெட் மாற்று',
    signalSeasonal: 'பருவகாலம்',
    signalDeal: 'சலுகை',
    signalSubstitute: 'மாற்று',
    reasonOverdue: '{name} ~{days} நாள் தாமதம் (வழக்கமாக ~{interval} நாட்களுக்கு ஒருமுறை).',
    reasonDueSoon: '{name} விரைவில் தேவை (வழக்கமாக ~{interval} நாட்களுக்கு ஒருமுறை).',
    reasonCooccurrence: '{anchor} உடன் அடிக்கடி வாங்கப்படுகிறது ({pct}% பயணங்களில்).',
    reasonHistoryWindow: 'கடந்த {window} நாட்களில் {count} முறை வாங்கப்பட்டது.',
    reasonHistoryInterval: 'வழக்கமாக ஒவ்வொரு ~{interval} நாட்களுக்கும் வாங்கப்படும்.',
    reasonHistoryOnce: '{name} சமீபத்தில் ஒருமுறை வாங்கப்பட்டது — மீண்டும் சேர்க்கவா?',
    reasonBudgetSwap: '{current} பதிலாக {replacement} மாற்றினால் {savings} சேமிப்பு.',
    reasonSeasonal: '{name} இப்போது பருவத்தில் உள்ளது.',
    reasonDeal: '{name} மீது {badge} சலுகை உள்ளது.',
    reasonSubstitute: '{anchor} க்கான சிறந்த மாற்று.',
    budgetFits: 'மீதமுள்ள பட்ஜெட்டில் பொருந்தும் ({remaining} மீதம்).',
    budgetUnpriced: 'நம்பகமான விலை மதிப்பீடு இல்லை.',
    budgetExceeds: 'மீதமுள்ள பட்ஜெட்டை விட {excess} அதிகம்.',
    briefingEmptyList: 'உங்கள் ஷாப்பிங் பட்டியல் காலியாக உள்ளது.',
    briefingListStatus: 'பட்டியலில் {count} பொருட்கள் (~{total}).',
    briefingOverBudget: 'பட்ஜெட்டை விட {amount} அதிகம்.',
    briefingRemainingBudget: '{amount} பட்ஜெட் மீதம்.',
    briefingNoCap: 'பட்ஜெட் வரம்பு அமைக்கப்படவில்லை.',
    briefingTopPicks: 'முக்கிய பரிந்துரைகள்: {picks}.',
    briefingNoRecommendations: 'இப்போது புதிய பரிந்துரைகள் இல்லை.',
    explainNotFound: 'இப்போது {name} க்கான வலுவான சூழல் குறிப்பு இல்லை.',
    explainPrefix: '{name} பரிந்துரை: {reasons}',
    dismissedSuggestionToast: '{name} பரிந்துரை நிராகரிக்கப்பட்டது.',
    weeklyPlanBtn: 'வாரத் திட்டம்',
    weeklyPlanTitle: 'வாராந்திர ஷாப்பிங் திட்டம்',
    weeklyPlanHorizon: '7-நாள் வரைவு',
    weeklyPlanRefresh: 'புதுப்பி',
    weeklyPlanApprove: 'தேர்ந்தெடுத்ததை ஏற்பு செய்',
    weeklyPlanEmpty: 'உங்கள் தற்போதைய பட்டியல் மற்றும் வரலாற்றின் அடிப்படையில் அடுத்த 7 நாட்களுக்கு புதிய பொருட்கள் தேவையில்லை.',
    weeklyPlanCostLabel: 'திட்டச் செலவு',
    weeklyPlanExistingLabel: 'தற்போதைய பட்டியல்',
    weeklyPlanProjectedLabel: 'மதிப்பிடப்பட்ட மொத்தம்',
    weeklyPlanUnpricedNote: 'விலை இல்லாத {count} பொருள்(கள்) ({names}) சேர்க்கப்படவில்லை — இலவசமாகக் கணக்கிடப்படவில்லை.',
    weeklyPlanStaleNote: 'இந்த வரைவுக்குப் பிறகு உங்கள் பட்டியல் அல்லது பட்ஜெட் மாறியுள்ளது. மொத்தங்கள் புதுப்பிக்கப்பட்டுள்ளன.',
    weeklyPlanSwapTo: '{name} ஆக மாற்று ({savings} சேமிப்பு)',
    weeklyPlanRemoveBtn: 'நீக்கு',
    weeklyPlanReasonDue: '{days} நாட்களில் தேவை (வழக்கமாக ~{interval} நாட்களுக்கு ஒருமுறை).',
    weeklyPlanReasonOverdue: '~{days} நாட்கள் தாமதம் (வழக்கமாக ~{interval} நாட்களுக்கு ஒருமுறை).',
    weeklyPlanReasonStaple: 'வழக்கமான பொருள் (கடந்த {window} நாட்களில் {count} முறை).',
    weeklyPlanReasonCooccurrence: '{anchor} உடன் வாங்கப்பட்டது ({pct}% பயணங்கள்).',
    weeklyPlanReasonContextual: 'இந்த வாரத்திற்கான பரிந்துரை.',
    weeklyPlanApprovedToast: 'வாரத் திட்டம் ஏற்கப்பட்டது: {added} பொருள்(கள்) சேர்க்கப்பட்டன.',
    weeklyPlanSkippedToast: 'பட்டியலில் ஏற்கனவே உள்ள {skipped} பொருள்(கள்) தவிர்க்கப்பட்டன.',
    weeklyPlanDismissedToast: 'வாராந்திர ஷாப்பிங் திட்ட வரைவு நிராகரிக்கப்பட்டது.',
    regionLabel: 'சந்தைப் பகுதி',
    currencyLabel: 'காட்சி நாணயம்',
    languageLabel: 'மொழி',
    resetCurrencyBtn: 'சந்தை நாணயத்தைப் பயன்படுத்து',
    fxFallbackNote: 'உள்ளமைக்கப்பட்ட மாதிரி FX விகிதங்கள் (நேரலை அல்ல)',
    fxStaleNote: '{date} அன்றைய பழைய FX விகிதம்',
    fxCachedNote: 'சேமிக்கப்பட்ட FX விகிதம் ({date})',
    fxLiveNote: 'நேரலை FX ({date})',
    budgetOriginNote: '{region} இல் {native} ஆகச் சேமிக்கப்பட்டது • {source} வழியாக மாற்றப்பட்டது',
    sampleCatalogUsdNote: 'பட்டியல் விலைகள் காட்சிக்காக மாற்றப்பட்ட மாதிரி USD மதிப்பீடுகள்.',
    sampleUsdFallbackBadge: 'USD மதிப்பீடு',
    catalogRegionalMixedNote: '{regional} பொருட்கள் {region} மாதிரி விலைகள்/பேக்குகளைப் பயன்படுத்துகின்றன; {fallback} மாற்றப்பட்ட மாதிரி USD மதிப்பீடுகளைப் பயன்படுத்துகின்றன.',
    catalogRegionalAllNote: 'அனைத்து {total} பொருட்களும் {region} மாதிரி விலைகள்/பேக்குகளைப் பயன்படுத்துகின்றன.',
    dashBasketLabel: 'செயலில் உள்ள கூடை',
    dashSpendLabel: 'மதிப்பிடப்பட்ட செலவு',
    dashDealsLabel: 'பட்டியல் & சலுகைகள்',
    dashRemindersLabel: 'மீள்நிரப்பு & திட்டம்',
    dashBrowseCatalog: 'பட்டியலைப் பார்',
    dashTapToPlan: '7-நாள் திட்டத்திற்கு தட்டவும்',
    movableBasketTitle: 'நகர்த்தக்கூடிய கூடை',
    resetPositionBtn: 'நிலையை மீட்டமை',
    openStudioBtn: 'ஸ்டுடியோ திற',
    receiptExportBtn: 'ரசீது / ஏற்றுமதி',
    movableBasketEmpty: 'உங்கள் கூடை காலியாக உள்ளது. குரல் அல்லது பட்டியலில் இருந்து சேர்க்கவும்.',
    notificationsTitle: 'அறிவிப்புகள்',
    markAllReadBtn: 'அனைத்தையும் படித்ததாகக் குறி',
    clearNotificationsBtn: 'அனைத்தையும் அழி',
    browserAlertsLabel: 'உலாவி எச்சரிக்கைகள்',
    notificationsEmpty: 'எல்லாம் புதுப்பிக்கப்பட்டது — இப்போது புதிய எச்சரிக்கைகள் இல்லை.',
    weeklyOffersTitle: 'வாராந்திர சலுகைகள்',
    matchedToBasketBadge: 'உங்கள் கூடையில்',
    matchedToRestockBadge: 'மீள்நிரப்பு பொருத்தம்',
    weeklySpotlightBadge: 'வாராந்திர சிறப்பு',
    notifTypeRestock: 'மீள்நிரப்பு',
    notifTypeOffer: 'வாராந்திர சலுகை',
    notifTypeBudget: 'பட்ஜெட்',
    pairRoleLabel: 'சாதனப் பங்கு',
    roleOwner: 'உரிமையாளர்',
    roleEditor: 'திருத்துநர்',
    roleViewer: 'பார்வையாளர் (படிக்க மட்டும்)',
    connectedDevicesTitle: 'இணைக்கப்பட்ட சாதனங்கள்',
    noConnectedDevices: 'இன்னும் இணைக்கப்பட்ட சாதனங்கள் இல்லை.',
    revokeAccessBtn: 'நீக்கு',
    readOnlyViewerNote: 'படிக்க மட்டும் பார்வையாளர்: மாற்றங்கள் செய்ய உரிமையாளரிடம் திருத்துநர் அனுமதி கேளுங்கள்.',
    recipeToCartTitle: 'சமையல்-டு-கார்ட்',
    recipeToCartSubtitle: 'சமையலைத் தேர்ந்தெடுத்து, பரிமாறல்களை மாற்றி, இல்லாத பொருட்களை மட்டும் கூடைக்கு சேர்க்கவும்.',
    recipeServingsLabel: 'பரிமாறல்கள்',
    recipeAddMissingBtn: 'இல்லாததை சேர்',
    recipeAddAllBtn: 'அனைத்தையும் சேர்',
    recipeInBasketBadge: 'கூடையில் உள்ளது',
    recipeAllInBasket: 'அனைத்து பொருட்களும் ஏற்கனவே கூடையில் உள்ளன',
    voiceFeedTitle: 'சமீபத்திய கட்டளைகள்',
    voiceFeedClearBtn: 'அழி',
    voiceFeedRerunBtn: 'மீண்டும் இயக்கு',
    recipesChipLabel: 'சமையல்',
  },
};

export function translate(key, lang = 'en-US') {
  const dict = TRANSLATIONS[lang] || TRANSLATIONS['en-US'];
  return dict[key] || TRANSLATIONS['en-US'][key] || key;
}

export function formatMessage(key, vars = {}, lang = 'en-US') {
  let template = translate(key, lang);
  for (const [k, v] of Object.entries(vars || {})) {
    template = template.replaceAll(`{${k}}`, String(v ?? ''));
  }
  return template;
}

const FX_CACHE_KEY = 'voice_shopping_fx_rates';

export function getTodayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function hasValidRateMap(rates) {
  if (!rates || typeof rates !== 'object' || Array.isArray(rates)) return false;
  return Object.keys(CURRENCIES).some((code) => {
    const next = Number(rates[code]);
    return Number.isFinite(next) && next > 0;
  });
}

export function getCurrentExchangeRates() {
  return {
    base: 'USD',
    rates: Object.fromEntries(Object.entries(CURRENCIES).map(([k, v]) => [k, v.rate])),
  };
}

export function resetExchangeRatesToBuiltin() {
  for (const [code, rate] of Object.entries(BUILTIN_EXCHANGE_RATES)) {
    if (CURRENCIES[code]) {
      CURRENCIES[code].rate = rate;
    }
  }
}

export function applyExchangeRates(rates = {}) {
  if (!hasValidRateMap(rates)) return false;
  for (const [code, cfg] of Object.entries(CURRENCIES)) {
    const next = Number(rates?.[code]);
    if (Number.isFinite(next) && next > 0) {
      cfg.rate = next;
    }
  }
  return true;
}

export function getFxAgeDays(dateStr, now = new Date()) {
  if (!dateStr || typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    return null;
  }
  const thenMs = Date.parse(`${dateStr.trim()}T00:00:00Z`);
  const todayMs = Date.parse(`${getTodayKey(now)}T00:00:00Z`);
  if (!Number.isFinite(thenMs) || !Number.isFinite(todayMs)) return null;
  return Math.max(0, Math.round((todayMs - thenMs) / 86400000));
}

export function evaluateFxFreshness(record, { now = new Date(), staleDays = FX_STALE_DAYS } = {}) {
  if (!record || typeof record !== 'object' || !hasValidRateMap(record.rates)) {
    return {
      status: 'built-in',
      isStale: false,
      isFallback: true,
      ageDays: null,
      source: 'built-in',
      date: getTodayKey(now),
    };
  }
  const source = record.source || 'built-in';
  const ageDays = getFxAgeDays(record.date, now);
  if (source !== 'open.er-api.com') {
    return {
      status: 'built-in',
      isStale: false,
      isFallback: true,
      ageDays,
      source,
      date: record.date || getTodayKey(now),
    };
  }
  if (ageDays === 0) {
    return {
      status: record.cached ? 'cached' : 'fresh',
      isStale: false,
      isFallback: false,
      ageDays: 0,
      source,
      date: record.date,
    };
  }
  if (ageDays !== null && ageDays <= staleDays) {
    return {
      status: 'cached',
      isStale: false,
      isFallback: false,
      ageDays,
      source,
      date: record.date,
    };
  }
  return {
    status: 'stale',
    isStale: true,
    isFallback: false,
    ageDays,
    source,
    date: record.date,
  };
}

export function loadCachedExchangeRates(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(FX_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !hasValidRateMap(parsed.rates)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function refreshDailyExchangeRates({
  runtimeMode = 'local',
  fetchFn = globalThis.fetch,
  storage = globalThis.localStorage,
  now = new Date(),
} = {}) {
  const today = getTodayKey(now);
  const cached = loadCachedExchangeRates(storage);
  if (cached?.rates) {
    applyExchangeRates(cached.rates);
  }
  if (cached?.date === today && cached?.source === 'open.er-api.com') {
    const record = { ...cached, cached: true };
    return { ...record, ...evaluateFxFreshness(record, { now }) };
  }
  if (runtimeMode !== 'cloud' || typeof fetchFn !== 'function') {
    const baseRecord = cached
      ? { ...cached, cached: true }
      : {
          date: today,
          base: 'USD',
          rates: { ...BUILTIN_EXCHANGE_RATES },
          source: 'built-in',
          cached: false,
        };
    return { ...baseRecord, ...evaluateFxFreshness(baseRecord, { now }) };
  }
  try {
    const response = await fetchFn('https://open.er-api.com/v6/latest/USD', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (payload?.result !== 'error' && hasValidRateMap(payload?.rates)) {
      applyExchangeRates(payload.rates);
      const record = {
        date: today,
        base: 'USD',
        rates: Object.fromEntries(Object.entries(CURRENCIES).map(([k, v]) => [k, v.rate])),
        source: 'open.er-api.com',
        cached: false,
      };
      try {
        storage?.setItem(FX_CACHE_KEY, JSON.stringify(record));
      } catch {
        // Ignore storage quota errors
      }
      return { ...record, ...evaluateFxFreshness(record, { now }) };
    }
  } catch {
    // Keep cached or built-in fallback rates when offline or malformed
  }
  const fallbackRecord = cached
    ? { ...cached, cached: true }
    : {
        date: today,
        base: 'USD',
        rates: { ...BUILTIN_EXCHANGE_RATES },
        source: 'built-in',
        cached: false,
      };
  return { ...fallbackRecord, ...evaluateFxFreshness(fallbackRecord, { now }) };
}

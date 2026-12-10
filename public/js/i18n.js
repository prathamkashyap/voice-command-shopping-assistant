export const CURRENCIES = {
  USD: { code: 'USD', symbol: '$', rate: 1, decimals: 2, label: 'USD ($)' },
  INR: { code: 'INR', symbol: '₹', rate: 84.5, decimals: 2, label: 'INR (₹)' },
  EUR: { code: 'EUR', symbol: '€', rate: 0.92, decimals: 2, label: 'EUR (€)' },
  GBP: { code: 'GBP', symbol: '£', rate: 0.79, decimals: 2, label: 'GBP (£)' },
  JPY: { code: 'JPY', symbol: '¥', rate: 152, decimals: 0, label: 'JPY (¥)' },
};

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

export function formatMoney(usdAmount, currencyCode = 'USD') {
  const cfg = CURRENCIES[currencyCode] || CURRENCIES.USD;
  const amount = (Number(usdAmount) || 0) * cfg.rate;
  return `${cfg.symbol}${amount.toFixed(cfg.decimals)}`;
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
  },
};

export function translate(key, lang = 'en-US') {
  const dict = TRANSLATIONS[lang] || TRANSLATIONS['en-US'];
  return dict[key] || TRANSLATIONS['en-US'][key] || key;
}

const FX_CACHE_KEY = 'voice_shopping_fx_rates';

export function getTodayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function applyExchangeRates(rates = {}) {
  for (const [code, cfg] of Object.entries(CURRENCIES)) {
    const next = Number(rates?.[code]);
    if (Number.isFinite(next) && next > 0) {
      cfg.rate = next;
    }
  }
}

export function loadCachedExchangeRates(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(FX_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.rates) return null;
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
    return { ...cached, cached: true };
  }
  if (runtimeMode !== 'cloud' || typeof fetchFn !== 'function') {
    return cached || {
      date: today,
      base: 'USD',
      rates: Object.fromEntries(Object.entries(CURRENCIES).map(([k, v]) => [k, v.rate])),
      source: 'built-in',
    };
  }
  try {
    const response = await fetchFn('https://open.er-api.com/v6/latest/USD', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (payload?.rates) {
      applyExchangeRates(payload.rates);
      const record = {
        date: today,
        base: 'USD',
        rates: Object.fromEntries(Object.entries(CURRENCIES).map(([k, v]) => [k, v.rate])),
        source: 'open.er-api.com',
      };
      try {
        storage?.setItem(FX_CACHE_KEY, JSON.stringify(record));
      } catch {
        // Ignore storage quota errors
      }
      return record;
    }
  } catch {
    // Keep cached or built-in fallback rates when offline
  }
  return cached || {
    date: today,
    base: 'USD',
    rates: Object.fromEntries(Object.entries(CURRENCIES).map(([k, v]) => [k, v.rate])),
    source: 'built-in',
  };
}

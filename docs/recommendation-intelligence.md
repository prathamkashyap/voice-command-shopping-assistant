# Recommendation Intelligence (M2 Stage 2)

This document describes the deterministic frequency, interval, recency, and confidence model implemented in `public/js/recommendation-engine.js`.

## 1. Eligible Purchase Data

All Stage 2 behavioral calculations strictly filter for verified, active purchase events:

- `verified === true`
- `source === 'verified'`
- `status === 'purchased'`
- `deleted !== true`
- `timestamp` is a positive finite number (`> 0`)

Legacy (`source: 'legacy'`), reverted (`status: 'reverted'`), tombstoned (`deleted: true`), and invalid-timestamp records are excluded from predictions and interval calculations.

## 2. Product Identity & Distinct Purchase Occasions

- **Catalog products:** keyed by `catalog:<productId>`.
- **Custom products (no `productId`):** keyed by `custom:<normalizedName>` (lowercased, trimmed, internal whitespace collapsed) so spacing/casing variants match without conflating distinct products such as `Local Honey` and `Raw Honey`.
- **Distinct purchase occasions:** events for the same product sharing a `basketId` (`basket:<basketId>`) collapse into a single purchase occasion, preventing duplicate check-off actions within one trip from inflating frequency. Events missing `basketId` fall back to `nobasket:<id || timestamp>`.

## 3. Frequency & Inter-Purchase Intervals

- Occasions for each product are sorted chronologically.
- Consecutive positive day differences `(t[i] - t[i-1]) / 86400000` form the interval series (zero/non-positive intervals are excluded).
- **`medianIntervalDays`** is the primary interval estimate because occasional long gaps distort `averageIntervalDays`.
- **`isInconsistent`** is flagged when `intervals.length >= 2` and the coefficient of variation (`stddev / mean`) is `>= 0.5`.

## 4. Confidence Thresholds

| Verified Purchase Occasions | Confidence | Behavior |
|---|---|---|
| `0` | `none` | No personalized prediction |
| `1` | `historical` | Historical mention only; no interval prediction (`medianIntervalDays: null`) |
| `2` | `low` | Preliminary interval estimate |
| `3` (consistent) | `medium` | Reliable interval estimate |
| `4+` (consistent) | `high` | Strong interval estimate |
| `3+` (`isInconsistent`) | `low` | Lowered confidence; avoids overdue/precise claims |

## 5. Deterministic Recency Scoring (`recencyScore`: `0–100`)

- For `1` occasion (`historical`), `recencyScore` decays gently with freshness over `windowDays` (`15–40`), staying below due/frequent items.
- For `2+` occasions with `medianIntervalDays > 0`:
  - `dueRatio = daysSinceLastPurchase / medianIntervalDays`
  - Urgency rises from `0.15` (`dueRatio = 0`) through `0.50` (`0.5`), `0.85` (`1.0`), up to `1.0` (`>= 1.5`).
  - Combined with `frequencyFactor = min(1, purchaseOccasions / 5)` and `confidenceWeight` (`high: 1.0`, `medium: 0.92`, `low: 0.72`).
  - `isDueSoon` is `true` when `!isInconsistent` and `0.85 <= dueRatio < 1.15`.
  - `isOverdue` is `true` when `!isInconsistent`, `confidence !== 'low'`, and `dueRatio >= 1.15`.

## 6. Explainability

- Every `getFrequentItems()` entry and `getSuggestions()` history item includes a factual, non-speculative `reason` string and structured `metadata`.
- Reasons distinguish observed history (`"Purchased Milk once recently — reorder?"`, `"You have purchased Milk 3 times in the last 30 days."`) from estimated replenishment patterns (`"You usually purchase Milk every 7 days — you may be due to restock."`), and never claim an item has run out.

## 7. Shopping-Trip Identification & Co-occurrence (M2 Stage 3)

Stage 3 adds deterministic, local-first product co-occurrence intelligence using the same verified purchase filter and product identity rules (`catalog:<productId>` / `custom:<normalizedName>`).

### Shopping-Trip Grouping (`getShoppingTrips`)

- **Explicit baskets:** Events sharing a non-empty `basketId` always group into one basket cluster.
- **Bounded cross-device merging:** Basket clusters sorted by start timestamp merge only when within `crossDeviceWindowMs` (default `30 minutes`) of the active trip's **fixed anchor timestamp**, preventing unlimited transitive chaining across distant trips. Original `basketIds` are preserved for traceability.
- **Unbasketed events:** Events missing `basketId` attach to a preceding basket trip (or group together) using `tripGapMs` (default `2 hours`, forward from the trip anchor only), without ever bridging two separate basket clusters.
- **Estimate caveat:** Inferred cross-device and time-window trips are conservative estimates, not confirmed checkout sessions.

### Association Metrics & Safeguards (`getCooccurrenceStats`, `getComplementaryItems`)

- **Denominator (`totalTrips`):** Includes **all** valid identified trips, including single-product trips, so metrics are not inflated.
- **Canonical unordered pairs:** Each trip deduplicates products and emits sorted pairs `(A, B)` with `A < B` to prevent self-pairing and double counting.
- **Metrics:**
  - `support = pairTrips(A, B) / totalTrips`
  - `confidence(A → B) = pairTrips(A, B) / tripCount(A)`
  - `baseline(B) = tripCount(B) / totalTrips`
  - `lift(A → B) = confidence(A → B) / baseline(B)`
- **Default reliability thresholds (all configurable):**
  - `minTotalTrips = 3`
  - `minPairTrips = 2`
  - `minConfidence = 0.35`
  - `minLift = 1.2`
- **Blending & UI:** `getSuggestions()` reserves up to 2 of its 4 slots for catalog-backed `complementary` recommendations when sufficient evidence exists, deduplicates across all recommendation types, excludes items already on the shopping list, and never fabricates prices for uncatalogued custom products.

## 8. Replenishment Prediction & Reminders (M2 Stage 4)

Stage 4 turns verified inter-purchase intervals into deterministic replenishment predictions and user-controlled reminders without modifying Firestore collections, sync outbox schemas, or intent parser schemas.

### Replenishment Prediction Model (`getReplenishmentPredictions`)

- **Data source:** Uses Stage 2 `getAllProductStats({ includeLegacy: false, now })` (verified, non-deleted, non-reverted purchases only; supports >30-day intervals such as 35–45+ days).
- **Estimated next date:** `estimatedNextPurchaseAt = lastPurchasedAt + medianIntervalDays * 86400000`.
- **Confidence & Suppression Rules:**
  - `0` occasions: no prediction.
  - `1` occasion: `insufficient_history`, excluded from proactive reminders.
  - `2` occasions: `low_confidence` (`preliminary`), excluded from proactive reminders.
  - `3+` occasions with `isInconsistent` (`CV >= 0.5`): `inconsistent` (`suppressed`), no unreliable overdue claims, excluded from proactive reminders.
  - `3+` consistent occasions: `medium` (3) or `high` (4+) confidence, classified as `overdue` (`daysUntilDue < 0`), `due_soon` (`0 <= daysUntilDue <= dueSoonDays`, default `3`), or `upcoming` (`daysUntilDue > dueSoonDays`).

### Reminder Lifecycle & Account-Scoped Persistence (`getReplenishmentReminders`)

- **Actions:** `dismissReminder()`, `snoozeReminder({ days })` (default `3`, validated `1–90`), `markReminderAdded()`, and `clearReminderState()`.
- **Lifecycle rules:**
  - Dismissing hides a reminder for the current purchase cycle (`lastPurchasedAtAtAction`).
  - Snoozing hides a reminder until `snoozeUntil`, after which it reappears if still eligible.
  - `markReminderAdded()` records `added` without creating a purchase event; while the item is on `shoppingList`, `excludeCurrentList` hides it, and if removed without a verified purchase it reappears if still eligible.
  - Any newer verified purchase (`lastPurchasedAt > lastPurchasedAtAtAction`) automatically clears stale reminder state.
- **Persistence choice:** Reminder state is persisted in `localStorage` under `voice_shopping_replenishment_reminders` when signed out and `voice_shopping_replenishment_reminders:<accountOwner>` when signed in, reloaded in `enterAccount()` and `leaveAccount()`. This keeps reminder state isolated per account across reloads without introducing IndexedDB v2 schema migrations or modifying `SyncOutbox` / Firestore sync; cross-device sync of reminder dismissals/snoozes is deferred to future work if needed.

### UI & Voice Integration

- **UI (`#replenishmentSection`):** Displays overdue and due-soon reminders separately from general suggestions with status badges, confidence tags, factual explanations, and explicit `Add to list`, `Snooze`, and `Dismiss` actions (never auto-modifying the shopping list).
- **Voice meta-commands (`App.handleMetaCommand`):** Supports asking what items are due soon / need replenishing, asking what items are overdue, and snoozing an active reminder (`"remind me to buy <item> later"` / `"snooze <item>"`).

## 9. Budget-Aware Shopping & Cost Intelligence (M2 Stage 5)

Stage 5 adds currency-safe budget tracking, transparent unpriced-item disclosure, user-approved cheaper swaps, and non-destructive budget-aware recommendations without modifying Firestore rules, collections, or sync schemas.

### Canonical USD Cap & Currency Conversion (`public/js/i18n.js`, `RecommendationEngine`)

- **Canonical storage:** Budget caps are stored under `voice_shopping_budget_cap` (signed-out) and `voice_shopping_budget_cap:<accountOwner>` (signed-in) as `{ capUsd, enteredAmount, enteredCurrency, updatedAt }`.
- **Conversion safety:** `convertToUsd()` and `convertFromUsd()` convert entered caps using `CURRENCIES` exchange rates and reject non-positive, non-finite, or unconvertible currency rates explicitly rather than silently falling back to `rate = 1`. Switching display currency converts the stored `capUsd` into the active currency so a `$50` cap becomes `₹4225.00` instead of `₹50`.
- **Account isolation:** `enterAccount()` and `leaveAccount()` reload the account-scoped cap, and legacy plain-number strings migrate as USD only when `accountOwner === null`.

### Transparent Budget Summary (`getBudgetSummary`)

- Distinguishes `estimatedTotalUsd` (all priced items), `completedEstimatedTotalUsd`, and `remainingListEstimatedTotalUsd` (uncompleted priced items) so completed items are never double-counted.
- Tracks `pricedItemCount`, `unpricedItemCount`, `unpricedItems`, and `unpricedItemNames` without counting unpriced items as `$0`.
- Classifies status as `no_cap`, `under_budget`, `near_limit` (within `nearLimitRatio = 0.15` of cap), or `over_budget`.

### Unit-Normalized Swaps & Budget-Aware Suggestions (`getBudgetSwaps`, `getSuggestions`)

- **`getBudgetSwaps()`:** Compares same-category catalog substitutes using `estimateItemPrice()` and `parseMeasure()` dimension compatibility (`mass` vs `mass`, `vol` vs `vol`), excludes items already on the list, deduplicates replacement products, and never auto-replaces items (`App.applyBudgetSwap()` requires explicit user action and supports Undo).
- **`getSuggestions()`:** Preserves 100% backward-compatible output when no cap is set. When a cap is active, orders candidates `fits` > `unpriced` > `exceeds` without silently dropping unaffordable items, attaches `budgetFit` / `budgetNote`, and surfaces `budget_swap` options when `near_limit` or `over_budget`.

### UI & Voice Integration

- **Studio & Budget Insights (`#budgetUnpricedNote`, `#budgetSwapsSection`, `#pageBudget`):** Displays remaining/completed totals, unpriced-item caveats, accurate unit-scaled category spend, and explicit `Swap` buttons with Undo toasts.
- **Voice meta-commands (`App.handleMetaCommand`):** Supports `"what's my total / budget"` (formatted in the active currency with unpriced caveats) and `"how can I save / budget swaps / cheaper alternatives"` (advisory only, never auto-mutating the list).

## 10. Natural-Language Product Comparisons (M2 Stage 6)

Stage 6 adds deterministic, grounded side-by-side product comparisons via voice or text commands without modifying `IntentSchema`, Cloud Functions, or Firestore collections/rules.

### Comparison Resolution & Grounding (`RecommendationEngine.compareProducts`)

- **Command routing:** `App.handleMetaCommand()` + `_parseComparisonCommand()` intercept comparison phrasings (`"compare X and Y"`, `"X vs Y"`, `"which is cheaper, X or Y"`, `"is X cheaper than Y"`, `"difference between X and Y"`, `"alternatives to X"`, `"compare X"`) before `HybridIntentParser.parse()` so `"or"` does not trigger parser ambiguity errors and unrelated `"add milk or bread"` commands remain untouched.
- **Ambiguity & unknown handling:** `_resolveProductForComparison()` distinguishes exact matches, ambiguous multi-candidate matches (`status: 'ambiguous'`), unknown items (`status: 'unknown'`), same-product pairs (`status: 'same_product'`), and single-product substitute comparisons (`mode: 'substitutes'`).
- **Dimension-safe unit normalization:** Uses `ProductCatalog.parseMeasure()` to compute normalized per-kg (`mass`), per-L (`vol`), or per-pc (`count`) prices only when both products share the same dimension and have finite positive prices (`> 0`). Incompatible dimensions or unparseable pack sizes (e.g., `100 bags`) fall back transparently to pack-price-only comparison.
- **Grounded attributes only:** Displays only catalog brand, category, pack size, organic status (only when `keywords` includes `'organic'`), active deals (`getDeal()`), verified purchase history (`purchaseOccasions` vs `totalPurchases`), and budget fit when a cap is active.

### UI & Explicit User Control (`#comparisonSection`)

- **`UI.renderComparison()` / `hideComparison()`:** Renders side-by-side cards with pack price, normalized unit price, factual savings percentage against the pricier item, and currency-reactive re-rendering when `setCurrency()` runs.
- **Explicit actions:** `Add to list` (`App.addComparisonProduct()`) prevents duplicates and never records a purchase event; `Close` (`#closeComparison`) dismisses the panel.

## 11. Multilingual & Hinglish Intelligence (M2 Stage 7)

Stage 7 extends UI localization, recommendation templates, and meta-command handling across English (`en-US`), Hindi (`hi-IN`), Telugu (`te-IN`), and Tamil (`ta-IN`), plus Hinglish/Hindi voice and text inputs, while preserving byte-for-byte parser parity between `public/js/command-parser.js` and `functions/command-parser.mjs`.

- **Localized recommendation & planner dictionary (`public/js/i18n.js`):** `TRANSLATIONS` and `formatMessage()` provide localized signal badges, recommendation reasons, budget fit notes, assistant briefings, and weekly plan labels across all four supported locales.
- **Hinglish & Devanagari meta-command normalization (`App.handleMetaCommand`):** Normalizes Devanagari digits (`०–९`) and danda (`।`) before matching English, Hinglish, and Hindi meta-commands for undo (`wapas karo`, `अंडू`), list clearing (`poori list saaf karo`), reading the list (`meri list padho`, `सूची दिखाओ`), budget checks (`budget batao`, `कुल कितना है`), cheaper swaps (`paise kaise bachaye`), replenishment status (`kya khatam ho raha hai`), comparison queries (`X aur Y mein kaunsa sasta hai`, `X ke vikalp`), contextual briefings, and weekly plan actions.

## 12. Context-Aware Shopping Assistant (M2 Stage 8)

Stage 8 synthesizes replenishment urgency, purchase frequency, co-occurrence, budget fit, seasonal produce, deals, and smart substitutes into a single ranked, explainable recommendation feed without cloud APIs or LLM dependencies.

### Multi-Signal Scoring & Candidate Pool (`RecommendationEngine._buildCandidatePool`, `getContextualRecommendations`)

- **Signal aggregation:** Collects candidate products across budget swaps (prioritized when `near_limit` or `over_budget`), active replenishment reminders, co-occurrence companions (`getComplementaryItems`), frequent items (`getFrequentItems`), seasonal items, catalog deals, and substitutes.
- **Safeguards:**
  - Respects snoozed and dismissed replenishment reminders so suppressed items do not resurface through co-occurrence or history signals.
  - Excludes items already on the shopping list (for `add` actions) and session-dismissed suggestions (`dismissSuggestion()`).
  - Never treats unpriced products as free: unpriced candidates receive `budgetFit: 'unpriced'` and an explicit caveat rather than `fits`.
- **Backward compatibility:** `getSuggestions()` retains its original signature and behavior; `getContextualRecommendations()` powers the multi-signal Studio feed.

### Grounded Explanations, Briefings & Actions

- **`explainRecommendation(query, { lang, currency })`:** Answers `"why did you recommend <item>?"` / `"<item> kyun suggest kiya?"` using the candidate's actual signal reasons and budget note, or clearly states when no strong signal exists.
- **`getAssistantBriefing({ lang, currency })`:** Combines current list item count, estimated total, budget headroom/overspend, and top picks into `#assistantBriefing` and responds to `"what should I buy?"` / `"kya lena chahiye?"`.
- **Explicit actions & session limitation:** Contextual cards display signal tags, reasons, and explicit `Add` / `Swap` / `Dismiss` buttons. `dismissSuggestion()` stores dismissals in an in-memory `Set` for the current session only (cleared on reload or `enterAccount()` / `leaveAccount()`).

## 13. Weekly Shopping Plan & Approval Workflow (M2 Stage 9)

Stage 9 adds deterministic 7-day shopping plan drafting, interactive editing, budget projection, and explicit user approval before modifying the shopping list.

### Non-Mutating Draft Generation (`RecommendationEngine.generateWeeklyPlan`)

- **Signal integration:** Combines overdue and due-soon replenishment predictions within `horizonDays = 7`, frequent staples (`purchasesInWindow >= 2`), co-occurrence companions anchored on the current list and selected staples, and contextual recommendations.
- **Safeguards & persistence:**
  - Respects snoozed/dismissed replenishment reminders, session-dismissed suggestions, and items already on the shopping list.
  - Estimates quantities from historical average quantity per purchase occasion (`>= 1`), preserving fractional quantities where present.
  - Captures a baseline snapshot of the list and budget cap (`_captureWeeklyPlanBaseline`) so subsequent list or budget edits flag `isStale: true` (`#weeklyPlanStaleNote`) and recalculate projected totals (`refreshWeeklyPlanDerivedTotals`).
  - Separates `planEstimatedTotalUsd`, `existingListEstimatedTotalUsd`, and `projectedListTotalUsd`, and discloses `unpricedItemCount` / `unpricedItemNames` instead of treating unpriced items as `$0`.
  - When a budget cap is active, pre-selects (`included: true`) candidates that fit within remaining headroom while keeping over-headroom items visible and unchecked for user review.
- **Session-only limitation:** `weeklyPlan` is stored in memory for the active session and resets on reload or account transitions.

### Editing, Swapping & Duplicate-Safe Approval (`updateWeeklyPlanItem`, `swapWeeklyPlanItem`, `approveWeeklyPlan`)

- **Interactive edits (`#weeklyPlanSection`):** Users can toggle item inclusion, edit quantities (`>= 1`), swap items for unit-compatible cheaper alternatives (`_getWeeklyPlanSwaps`), remove items, refresh, or dismiss the draft.
- **Explicit approval:** `approveWeeklyPlan()` adds only checked items, skips any item already added to the list in the meantime (`skippedItems`), preserves failed items in `remainingPlan` if any `shoppingList.add()` call fails, and calls `markReminderAdded()` for approved replenishment items.
- **Voice/text meta-commands:** Supports English, Hinglish, and Hindi commands to generate (`"weekly shopping plan"`, `"hafte ka plan"`), approve (`"approve weekly plan"`, `"weekly plan approve karo"`), and dismiss (`"dismiss weekly plan"`, `"weekly plan hatao"`) the draft.

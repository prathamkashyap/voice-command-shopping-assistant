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

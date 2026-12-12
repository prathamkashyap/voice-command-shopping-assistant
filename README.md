# Voice Command Shopping Assistant

A local-first, offline-capable voice shopping assistant PWA built with vanilla JavaScript (ES modules), the Web Speech API, IndexedDB, and Firebase ($0 Spark Plan).

Live Demo: https://voice-shopping-assistant-app.web.app

---

## Features

- **Voice & Text Studio:** Add, modify, remove, and search items using natural speech or typing, including mixed multi-item commands (e.g., `"add 2 bottles of milk and 3 apples"`).
- **Phonetic & Multilingual/Hinglish NLU:** Client-side acoustic corrections (`hotels → bottles`, `pockets → packets`), Hinglish/Hindi verbs and grocery vocabulary (`doodh`, `atta`, `chawal`, `jodo`, `hatao`), Devanagari numeral normalization, and `₹`/USD price filters (`"find apples under ₹50"`).
- **Hands-Free Voice Mode & iOS Fallback:** Continuous listening with silence timeout, TTS pause/resume coordination, and automatic soft-restart fallback on iOS Safari where WebKit restricts continuous `SpeechRecognition`.
- **Offline-First Sync & 8-Char Pairing:** Durable per-account IndexedDB outbox (`SyncOutbox`), idempotent Firestore `syncReceipts`, bounded retry backoff, and an 8-character Web Crypto cross-device pairing code (`PairingManager`) to share a list between phone and laptop without accounts. Use **Device list** (`?mode=local`) for purely local storage.
- **4-Page Cobalt Workspace:**
  - **Shopping Studio:** Voice/text input, quick demo grid, categorized list, inline quantity steppers, live budget cap tracker, replenishment reminders, contextual assistant briefing & recommendations, product comparison panel, and weekly shopping plan draft & approval workflow.
  - **Catalog & Deals:** Live basket summary bar, on-the-spot `− / qty / +` steppers, curated deals with `% OFF` badges, and organic/deals filters.
  - **Budget & Insights:** KPI cards, remaining/completed spend split, unpriced-item disclosures, cheaper comparable swaps, and unit-scaled category spend breakdown.
  - **AI & Architecture:** Interactive NLU command tester (phonetic/Hinglish normalization + live AST output) and pipeline overview.
- **Market Region, Display Currency, Language & FX Provenance:** Decoupled **Market Region** (`IN`, `US`, `GB`, `FR`, `DE`, `JP`), **Display Currency** (`USD`, `INR`, `EUR`, `GBP`, `JPY`) with a `Use market currency` override reset, and independent **Language** (`en-US`, `hi-IN`, `te-IN`, `ta-IN`). Daily `open.er-api.com` FX rates are cached with explicit freshness/provenance status (`fresh`, `cached`, `stale`, `built-in`) and never mislabel fallback or stale rates as live.
- **Budget v2 & Context-Aware Shopping Intelligence:**
  - **Zero-Drift Native Budget Caps:** Budget caps (`schemaVersion: 2`) store the user's native `amount`, `currency`, `region`, `fxSnapshot`, and `capUsd`, preserving exact native values across region switches, FX refreshes, and reloads (e.g., `₹5,000` in `IN` converts in `US` and restores `₹5,000` in `IN`), alongside transparent sample-USD catalog price disclosures.
  - **Purchase History & Co-occurrence:** Completion-based verified purchase tracking, median inter-purchase intervals, confidence scoring, and shopping-trip co-occurrence (`getComplementaryItems`).
  - **Replenishment Reminders:** Proactive overdue and due-soon reminders with explicit `Add to list`, `Snooze` (1–90 days), and `Dismiss` controls plus English/Hinglish voice meta-commands.
  - **Budget-Aware Swaps & Comparisons:** Canonical USD budget cap tracking across currencies, unit-normalized cheaper comparable swaps with Undo, and natural-language side-by-side product comparisons (`"compare X and Y"`, `"X vs Y"`).
  - **Contextual Assistant Briefing:** Multi-signal recommendations (`Restock`, `Bought together`, `Habit`, `Budget swap`, `In season`, `Deal`, `Alternative`), grounded multilingual explanations (`"why did you recommend milk?"`), and a concise shopping-list + budget briefing (`"what should I buy?"`).
  - **Weekly Shopping Plan & Approval Workflow:** Deterministic 7-day draft combining replenishment, frequent staples, co-occurrence, and contextual signals with quantity editing, item toggling, swaps, budget projection, and explicit approval (`Approve Selected`) before mutating the shopping list.
- **Accessible & Installable PWA:** Modal focus trapping and restoration, polite live-region announcements, keyboard shortcuts (`/`, `V`, `Esc`), network-first Service Worker shell updates with offline cache fallback, and text/Markdown/CSV export.

---

## Architecture

```text
Voice / Text Input (Web Speech API + Text Fallback)
        ↓
Hybrid Intent Parser (Phonetic/Hinglish Normalizer → Deterministic Rules → Optional Cloud LLM)
        ↓
ShoppingList + ProductCatalog (Unit-Aware Pricing & Auto-Department Inference)
        ↓
SyncManager + IndexedDB SyncOutbox ←→ Firestore (syncReceipts + LWW + 8-Char Pairing)
        ↓
Multi-Page UI + TTS + Recommendations + Daily FX Cache
```

See [APPROACH.md](APPROACH.md), [docs/sync-contract.md](docs/sync-contract.md), [docs/device-pairing.md](docs/device-pairing.md), and [docs/intent-contract.md](docs/intent-contract.md) for detailed contracts.

---

## Getting Started

### Prerequisites

- Node.js 20+ with npm (CI runs Node 20; also verified locally on Node 26)
- Java 21 or later for the Firebase Auth & Firestore emulators

### Running Locally

```bash
git clone https://github.com/prathamkashyap/voice-command-shopping-assistant.git
cd voice-command-shopping-assistant

npm ci
npm run dev
```

The static server starts in local-only mode at `http://localhost:3000` with zero Firebase login or API keys required.

### Running Tests

```bash
npm run lint
npm test
npm ci --prefix functions
npx playwright install chromium --only-shell
npm run test:local
```

When modifying files in `public/`, regenerate the Service Worker precache manifest before committing:

```bash
node scripts/update-precache.mjs
```

---

## Project Structure

```text
.
├── public/
│   ├── index.html                   # 4-page Cobalt workspace shell & modals
│   ├── manifest.json                # Web app manifest
│   ├── sw.js                        # Network-first shell SW with offline cache fallback
│   ├── precache-manifest.js         # Generated asset manifest (update-precache.mjs)
│   ├── css/styles.css               # Editorial Ink & Cobalt theme (zero gradients)
│   ├── js/
│   │   ├── app.js                   # App orchestrator, voice/TTS coordination & diagnostics
│   │   ├── ui.js                    # Multi-page DOM view, basket bar, focus trap & live regions
│   │   ├── shopping-list.js         # List state, undo stack, unit-aware totals & exports
│   │   ├── sync-manager.js          # Firestore realtime listener, receipts & retry backoff
│   │   ├── sync-outbox.js           # Durable IndexedDB outbox & account projection
│   │   ├── pairing-manager.js       # 8-char Web Crypto cross-device pairing lifecycle
│   │   ├── command-parser.js        # Phonetic/Hinglish normalizer & deterministic NLU
│   │   ├── hybrid-parser.js         # Local-first parser router
│   │   ├── llm-parser.js            # Mock LLM clause splitter & Cloud Function client
│   │   ├── intent-schema.js         # Canonical intent validation
│   │   ├── product-catalog.js       # Department inference, unit pricing, deals & substitutes
│   │   ├── recommendation-engine.js # Completion-based history & deduplicated suggestions
│   │   ├── voice-recognition.js     # State-hardened Web Speech wrapper + iOS fallback
│   │   ├── i18n.js                  # EN/HI/TE/TA translations & daily FX rate cache
│   │   ├── firebase-bootstrap.js    # Runtime mode & Firebase SDK initialization
│   │   ├── icons.js                 # Accessible inline SVG icons
│   │   └── error-tracker.js         # Privacy-aware client diagnostics
│   └── data/products.json           # Product catalog dataset
├── docs/                            # Sync, intent, and device-pairing contracts
├── test/                            # Node test suites (unit, asset, FX, pairing, emulator)
├── e2e/                             # Playwright CSP, offline & storage E2E tests
├── firestore.rules                  # Owner/member isolation & immutable receipt rules
├── firebase.json                    # Hosting headers, CSP & rewrites
└── package.json
```

---

## Known Limitations

- **Field-level conflict UI:** Firestore `syncReceipts` prevent duplicate replays and lost acknowledgments, while concurrent multi-device edits use item-level Last-Write-Wins (true field-level merge UI is future work).
- **Session-only assistant state:** Contextual suggestion dismissals (`dismissSuggestion()`) and weekly shopping plan drafts (`weeklyPlan`) are intentionally session-only and reset on page reload or account transitions.
- **Device-local reminder & budget-cap state:** Replenishment reminder snoozes/dismissals (`voice_shopping_replenishment_reminders:<uid>`) and budget caps (`voice_shopping_budget_cap:<uid>`) are stored per-account in `localStorage` rather than synced cross-device via Firestore.
- **iOS Safari continuous mode:** WebKit restricts continuous `SpeechRecognition`, so hands-free mode falls back to soft auto-restart between utterances.
- **Cloud Functions rate limiting & LLM gate:** Optional `parseIntent` is disabled by default (`ENABLE_CLOUD_LLM !== 'true'`, returning `503`) and requires a Firebase ID token (`Authorization: Bearer <token>`). The in-memory sliding-window rate limits in `functions/index.js` (`10/min` per caller, `20/min` per IP) are **instance-local**—they reset on cold starts and do not synchronize across concurrent instances. Configure GCP/provider billing caps before enabling Cloud LLM. `functions/package.json` currently pins `firebase-functions` `^6.0.0` (the emulator logs an outdated-package warning; upgrading is deferred for separate compatibility verification).
- **Catalog scope:** `public/data/products.json` is a compact curated dataset (`38` items) with sample USD base prices converted via daily FX rates.

---

## Deployment

Static hosting and Firestore rules run on the **$0 Firebase Spark Plan**:

```bash
firebase deploy --only hosting,firestore:rules
```

---

## Security

For supported versions and instructions on privately reporting security vulnerabilities, see [SECURITY.md](SECURITY.md).

---

## Contributing

Contributions are welcome! Please see [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, parser-parity rules, and required checks.

---

## License

This project is licensed under the [MIT License](LICENSE).

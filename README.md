# Voice Command Shopping Assistant

A local-first, offline-capable voice shopping assistant PWA built with vanilla JavaScript (ES modules), the Web Speech API, IndexedDB, and Firebase ($0 Spark Plan).

Live Demo: https://voice-shopping-assistant-app.web.app

---

## Features

- **Voice & Text Studio:** Add, modify, remove, and search items using natural speech or typing, including mixed multi-item commands (e.g., `"add 2 bottles of milk and 3 apples"`).
- **Phonetic & Hinglish NLU:** Client-side acoustic corrections (`hotels → bottles`, `pockets → packets`), Hinglish verbs/grocery vocabulary (`doodh`, `atta`, `chawal`, `jodo`, `hatao`), and `₹`/USD price filters (`"find apples under ₹50"`).
- **Hands-Free Voice Mode & iOS Fallback:** Continuous listening with silence timeout, TTS pause/resume coordination, and automatic soft-restart fallback on iOS Safari where WebKit restricts continuous `SpeechRecognition`.
- **Offline-First Sync & 8-Char Pairing:** Durable per-account IndexedDB outbox (`SyncOutbox`), idempotent Firestore `syncReceipts`, bounded retry backoff, and an 8-character Web Crypto cross-device pairing code (`PairingManager`) to share a list between phone and laptop without accounts. Use **Device list** (`?mode=local`) for purely local storage.
- **4-Page Cobalt Workspace:**
  - **Shopping Studio:** Voice/text input, quick demo grid, categorized list, inline quantity steppers, and live budget cap tracker.
  - **Catalog & Deals:** Live basket summary bar, on-the-spot `− / qty / +` steppers, curated deals with `% OFF` badges, and organic/deals filters.
  - **Budget & Insights:** KPI cards and category spend breakdown.
  - **AI & Architecture:** Interactive NLU command tester (phonetic/Hinglish normalization + live AST output) and pipeline overview.
- **Full EN/HI/TE/TA i18n & Live Daily FX Rates:** Instant UI translation across English, Hindi, Telugu, and Tamil, plus USD, INR (`₹`), EUR, GBP, and JPY conversion with daily `open.er-api.com` rate caching and unit-aware pricing (`g ↔ kg`, `ml ↔ L`, `pcs ↔ dozen`).
- **Smart Recommendations:** Completion-based purchase history (`"You buy this often"` / `"Bought recently — reorder?"`), Indian seasonal produce, and dietary-safe substitutes.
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
- **iOS Safari continuous mode:** WebKit restricts continuous `SpeechRecognition`, so hands-free mode falls back to soft auto-restart between utterances.
- **Cloud Functions rate limiting & LLM gate:** Optional `parseIntent` is disabled by default (`ENABLE_CLOUD_LLM !== 'true'`, returning `503`) and requires a Firebase ID token (`Authorization: Bearer <token>`). The in-memory sliding-window rate limits in `functions/index.js` (`10/min` per caller, `20/min` per IP) are **instance-local**—they reset on cold starts and do not synchronize across concurrent instances. Configure GCP/provider billing caps before enabling Cloud LLM.
- **Catalog scope:** `public/data/products.json` is a compact curated dataset (`38` items) with sample USD base prices converted via daily FX rates.

---

## Deployment

Static hosting and Firestore rules run on the **$0 Firebase Spark Plan**:

```bash
firebase deploy --only hosting,firestore:rules
```

---

## License

MIT

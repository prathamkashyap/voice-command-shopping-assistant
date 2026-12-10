# Technical Approach & System Design

This document outlines the architecture, local-first data flow, NLU pipeline, and Spark-plan design choices behind the **Voice Command Shopping Assistant**.

---

## 1. Core Architectural Pillars

```text
Voice / Text Input (Web Speech API + Text Fallback)
        ↓
Hybrid Intent Parser (Phonetic/Hinglish Normalizer → Deterministic Rules → Optional LLM)
        ↓
ShoppingList + ProductCatalog (Unit-Aware Pricing & Auto-Department Inference)
        ↓
SyncManager + IndexedDB SyncOutbox  ←→  Firestore (syncReceipts + LWW + 8-Char Pairing)
        ↓
4-Page Cobalt UI + TTS + Smart Recommendations + Daily FX Cache
```

### 1.1 Local-First Mutation & Sync Flow
- Mutations apply immediately in memory and persist atomically to `localStorage` (local mode) or `IndexedDB` (`SyncOutbox`) before any network call.
- `SyncManager` replays pending operation groups using idempotent `syncReceipts` (`users/{ownerId}/syncReceipts/{operationId}`), bounded exponential retry backoff, and soft deletes (`deleted: true`).
- `Device list` (`?mode=local`) stays completely isolated from cloud/paired accounts.
- See [docs/sync-contract.md](docs/sync-contract.md) for the verified invariants and future field-level revision roadmap.

### 1.2 Hybrid NLU & Voice Pipeline
- **Phonetic & Hinglish Normalizer (`command-parser.js`):** Corrects common speech-to-text mishearings (`hotels → bottles`, `pockets → packets`), maps Hinglish verbs (`jodo`, `hatao`, `dikhao`) and grocery staples (`doodh`, `atta`, `chawal`, `seb`), and parses `₹`/USD price filters.
- **Deterministic Rule Engine (<1ms, $0):** Handles single and multi-item commands, mixed actions, quantities, units, and search filters locally.
- **Optional LLM Fallback (`llm-parser.js`):** Invoked only when local rules cannot classify an input.
- **Hardened Voice Lifecycle (`voice-recognition.js`):** Explicit state machine (`idle`, `starting`, `listening`, `stopping`, `error`), silence timeout, TTS pause/resume coordination, and iOS Safari soft-restart fallback (`detectRestrictedContinuousVoice`).

### 1.3 Cross-Device 8-Character Pairing (Spark Plan)
- Implemented purely with Firebase Anonymous Auth and Firestore (`pairing-manager.js` + `firestore.rules`), requiring zero Cloud Functions.
- Host generates a 10-minute 8-character Base32 code (`^[2-9A-HJ-NP-Z]{8}$`) via `crypto.getRandomValues()` in `pairings/{code}`; guest claims it atomically via `runTransaction`, records membership in `users/{ownerId}/members/{guestUid}`, deletes the temporary code, and switches `SyncManager` to `users/{ownerId}/shoppingList`.
- See [docs/device-pairing.md](docs/device-pairing.md) for security rules and edge cases.

---

## 2. Technology Stack & Zero-Cost Rationale

| Layer | Technology | Rationale |
|---|---|---|
| **Frontend** | Vanilla JS (ES Modules) | Zero framework/bundler overhead, instant load, direct DOM control |
| **Design System** | CSS Variables (Editorial Ink & Cobalt) | Zero gradients, strict `style-src 'self'` CSP compliance, dark/light themes |
| **Voice I/O** | Web Speech API + SpeechSynthesis | Native browser recognition & spoken feedback at $0 cost |
| **Persistence & Sync** | IndexedDB (`SyncOutbox`) + Firestore | Durable offline queue, atomic receipts, and realtime updates on Spark tier |
| **Localization & FX** | `i18n.js` + `open.er-api.com` | EN/HI/TE/TA UI translation + daily cached exchange rates |
| **PWA** | Service Worker (`sw.js`) | Network-first shell updates when online with offline cache fallback |
| **Testing** | Node.js Test Runner + Playwright | Fast `node --test` unit/emulator suites + hosting-header E2E checks |

---

## 3. Key Modules Reference

| Module | File | Responsibility |
|---|---|---|
| **App Controller** | `public/js/app.js` | Coordinates voice/TTS, meta-commands, NLU routing, pairing, FX refresh, weekly plan, and diagnostics |
| **UI View** | `public/js/ui.js` | 4-page workspace, reminders, contextual briefings, comparisons, weekly plan, focus traps & live regions |
| **Shopping State** | `public/js/shopping-list.js` | List state, undo stack, unit-aware totals, and text/Markdown/CSV exports |
| **Sync & Outbox** | `public/js/sync-manager.js`, `sync-outbox.js` | Realtime listener, receipt transactions, retries, and IndexedDB persistence |
| **Pairing Manager** | `public/js/pairing-manager.js` | 8-char Web Crypto pairing code creation, atomic claim, revocation, and unpair |
| **NLU & Schema** | `command-parser.js`, `hybrid-parser.js`, `llm-parser.js`, `intent-schema.js` | Phonetic/Hinglish normalization, rule parsing, and canonical intent contract |
| **Catalog & Pricing** | `public/js/product-catalog.js` | Department inference, unit-aware pricing, curated deals, and dietary substitutes |
| **Recommendations** | `public/js/recommendation-engine.js` | Verified history, co-occurrence, replenishment, budget swaps, comparisons, contextual briefings & weekly plan |
| **Voice Wrapper** | `public/js/voice-recognition.js` | State-hardened speech recognition, silence timer, and iOS Safari fallback |
| **i18n & FX** | `public/js/i18n.js` | EN/HI/TE/TA dictionary, localized recommendation templates, and daily cached currency conversion |

---

## 4. Known Limitations & Future Roadmap

- **Field-level conflict UI:** Concurrent multi-device edits resolve via item-level Last-Write-Wins; true field-level merge UI remains future work.
- **Session-only assistant & planner state:** Contextual suggestion dismissals and weekly shopping plan drafts reset on reload or account switches.
- **Device-local reminder & budget-cap state:** Replenishment reminder states and budget caps are persisted per-account in `localStorage` rather than synced cross-device via Firestore.
- **iOS Safari continuous mode:** WebKit restricts `continuous = true`, so hands-free mode uses soft auto-restart between utterances.
- **Cloud Functions rate limiting & LLM gate:** Optional `parseIntent` is gated by `ENABLE_CLOUD_LLM === 'true'` and requires a Firebase ID token (`Authorization: Bearer <token>`). Sliding-window rate limits in `functions/index.js` (`rateBuckets`) are **instance-local** in memory—they reset on cold start and are not shared across concurrent instances. Use GCP/provider spending caps if Cloud LLM is enabled. `functions/package.json` pins `firebase-functions` `^6.0.0` (deferred for separate compatibility verification).
- **Catalog expansion:** `public/data/products.json` can be expanded with additional regional staples and unit variants.

# Contributing

Thank you for contributing to the **Voice Command Shopping Assistant**!

## Local Setup

1. Install root dependencies:
   ```bash
   npm ci
   ```
2. Install Cloud Functions dependencies (for local emulator tests):
   ```bash
   npm ci --prefix functions
   ```
3. Run the local app in device-only mode:
   ```bash
   npm run dev
   ```

## Required Checks Before Opening a PR

Run these checks from the repository root:

```bash
npm run lint
npm test
npm run test:local
git diff --check
```

### Important Invariants

- **Parser Parity:** Keep `public/js/command-parser.js` and `functions/command-parser.mjs` byte-for-byte identical:
  ```bash
  cp public/js/command-parser.js functions/command-parser.mjs
  diff -u public/js/command-parser.js functions/command-parser.mjs
  ```
- **Service Worker Precache Manifest:** Whenever you add, remove, or modify files under `public/`, regenerate `public/precache-manifest.js` before committing:
  ```bash
  node scripts/update-precache.mjs
  ```
- **Zero Paid APIs by Default:** Keep core voice parsing, recommendations, and shopping intelligence functional offline at `$0` cost on the Firebase Spark Plan.

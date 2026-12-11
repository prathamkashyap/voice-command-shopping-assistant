import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

function createStubElement(initial = {}) {
  const attrs = new Map();
  const classes = new Set();
  return {
    ...initial,
    value: initial.value ?? '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    dataset: initial.dataset || {},
    style: {},
    children: [],
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener: () => {},
    focus: () => {},
    querySelector: () => createStubElement(),
    querySelectorAll: () => [],
    appendChild: (child) => child,
    prepend: () => {},
  };
}

test('Stage 1 repository docs: LICENSE, CONTRIBUTING.md, and README links', async () => {
  const license = await readFile(new URL('../LICENSE', import.meta.url), 'utf8');
  const contributing = await readFile(new URL('../CONTRIBUTING.md', import.meta.url), 'utf8');
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');

  assert.match(license, /MIT License/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(contributing, /npm run lint/);
  assert.match(contributing, /npm test/);
  assert.match(contributing, /command-parser\.js/);
  assert.match(readme, /\[MIT License\]\(LICENSE\)/);
  assert.match(readme, /\[CONTRIBUTING\.md\]\(CONTRIBUTING\.md\)/);
});

test('Stage 1 UI HTML fixes: prompt chips, Connected Devices button, and 8-character pairing copy', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

  assert.match(html, /data-action="focus-search"/);
  assert.match(html, /Search Deals/);
  assert.match(html, /data-action="focus-modify"/);
  assert.match(html, /Modify Quantity/);
  assert.match(html, /id="deviceListLink"[^>]*>Connected Devices<\/button>/);
  assert.match(html, /8-Character Pairing/);
  assert.match(html, /8-character pairing codes/);

  assert.doesNotMatch(html, /find organic apples under \$5/i);
  assert.doesNotMatch(html, /Modify qty/);
  assert.doesNotMatch(html, /6-Digit/i);
  assert.doesNotMatch(html, /6-digit/i);
});

test('Stage 1 guided tour positioning: zero-rect fallback, out-of-viewport scroll, and listener cleanup', async () => {
  const storage = new Map();
  const windowListeners = new Map();
  let scrollIntoViewCalls = [];
  let targetRect = { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 };

  const elements = new Map([
    ['tourOverlay', createStubElement({ hidden: true })],
    ['tourSpotlight', createStubElement({ hidden: false })],
    ['tourPopover', createStubElement({
      getBoundingClientRect: () => ({ width: 320, height: 180 }),
    })],
    ['tourStepBadge', createStubElement()],
    ['tourTitle', createStubElement()],
    ['tourDesc', createStubElement()],
    ['tourPrevBtn', createStubElement()],
    ['tourNextBtn', createStubElement()],
  ]);

  const targetEl = createStubElement({
    getBoundingClientRect: () => targetRect,
    scrollIntoView: (opts) => scrollIntoViewCalls.push(opts),
  });

  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: false }),
    addEventListener: (type, fn) => windowListeners.set(type, fn),
    removeEventListener: (type, fn) => {
      if (windowListeners.get(type) === fn) windowListeners.delete(type);
    },
  };
  globalThis.requestAnimationFrame = () => 42;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.HTMLElement = class {};
  globalThis.document = {
    activeElement: null,
    body: { style: {} },
    documentElement: createStubElement(),
    getElementById: (id) => elements.get(id) || createStubElement(),
    querySelector: (sel) => (sel === '.voice-section' ? targetEl : null),
    querySelectorAll: () => [],
    createElement: () => createStubElement(),
  };

  const { UI } = await import('../public/js/ui.js');
  const ui = new UI({
    shoppingList: { totalItems: 0, completedCount: 0, getAll: () => [], getEstimatedTotal: () => 0 },
    productCatalog: { search: () => [] },
    recommendationEngine: { getSuggestions: () => [] },
    syncManager: { getPendingOperationCount: () => 0 },
  });

  // Zero-rect target must hide spotlight and center popover instead of pointing at (0, 0)
  ui.openTour();
  assert.equal(elements.get('tourOverlay').hidden, false);
  assert.equal(elements.get('tourSpotlight').hidden, true);
  assert.equal(elements.get('tourPopover').style.top, '310px');
  assert.equal(elements.get('tourPopover').style.left, '480px');
  assert.equal(windowListeners.has('resize'), true);
  assert.equal(windowListeners.has('scroll'), true);

  // Visible out-of-viewport target scrolls with block: 'nearest' and positions spotlight cleanly
  scrollIntoViewCalls = [];
  targetRect = { top: 900, left: 100, bottom: 1020, right: 500, width: 400, height: 120 };
  ui._positionTourStep();
  assert.equal(scrollIntoViewCalls.length, 1);
  assert.deepEqual(scrollIntoViewCalls[0], { behavior: 'auto', block: 'nearest', inline: 'nearest' });
  assert.equal(elements.get('tourSpotlight').hidden, false);

  // Closing tour removes listeners and hides overlay
  ui.closeTour();
  assert.equal(elements.get('tourOverlay').hidden, true);
  assert.equal(windowListeners.has('resize'), false);
  assert.equal(windowListeners.has('scroll'), false);
});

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
    dataset: {},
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
    querySelector: () => createStubElement(),
    querySelectorAll: () => [],
    appendChild: (child) => { return child; },
    prepend: () => {},
  };
}

test('UI constructor initializes cleanly and formats prices without throwing', async () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.document = {
    documentElement: createStubElement(),
    getElementById: () => createStubElement(),
    querySelectorAll: () => [],
    createElement: () => createStubElement(),
  };

  const { UI } = await import('../public/js/ui.js');
  const mockApp = {
    shoppingList: {
      totalItems: 0,
      completedCount: 0,
      hasDeviceList: false,
      getAll: () => [],
      getEstimatedTotal: () => 10,
    },
    productCatalog: { search: () => [] },
    recommendationEngine: { getSuggestions: () => [] },
    syncManager: { getPendingOperationCount: () => 0 },
  };

  const ui = new UI(mockApp);
  assert.equal(typeof ui.initLanguageAndCurrency, 'function');
  assert.equal(typeof ui.setPage, 'function');
  assert.equal(typeof ui.setCurrency, 'function');
  assert.equal(typeof ui.applyLanguage, 'function');
  assert.equal(ui.formatPrice(10), '$10.00');
  ui.setCurrency('INR');
  assert.equal(ui.formatPrice(10), '₹845.00');
  ui.render();
  ui.setSyncStatus('local-only');
});

test('UI assets comply with strict CSP and zero-gradient design rules', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/css/styles.css', import.meta.url), 'utf8');
  const svg = await readFile(new URL('../public/icons/icon.svg', import.meta.url), 'utf8');

  assert.equal(/\sstyle="/i.test(html), false, 'index.html must not contain inline style attributes');
  assert.equal(/<style[\s>]/i.test(html), false, 'index.html must not contain <style> tags');
  assert.equal(/(linear|radial|conic)-gradient/i.test(css), false, 'styles.css must not use CSS gradients');
  assert.equal(/(linearGradient|radialGradient)/i.test(svg), false, 'icon.svg must not use SVG gradients');
});

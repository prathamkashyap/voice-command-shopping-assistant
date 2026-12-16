import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { VoiceRecognition } from '../public/js/voice-recognition.js';
import { RecipeEngine, RECIPES } from '../public/js/recipe-engine.js';
import { ProductCatalog } from '../public/js/product-catalog.js';
import { ShoppingList } from '../public/js/shopping-list.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const productsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../public/data/products.json'), 'utf8')
);

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

function createCatalog() {
  const catalog = new ProductCatalog();
  catalog.products = productsData;
  return catalog;
}

function createShoppingList() {
  globalThis.localStorage = createMemoryStorage();
  const list = new ShoppingList();
  list.items = [];
  return list;
}

class MockSpeechRecognition {
  constructor() {
    this.continuous = false;
    this.interimResults = false;
    this.lang = 'en-US';
    this.maxAlternatives = 1;
    this.onstart = null;
    this.onend = null;
    this.onerror = null;
    this.onresult = null;
  }

  start() {
    this.onstart?.();
  }

  stop() {
    this.onend?.();
  }
}

test('VoiceRecognition sets maxAlternatives=3, emits confidence/alternatives, and exposes telemetry', () => {
  let receivedTranscript = null;
  let receivedMeta = null;

  const vr = new VoiceRecognition({
    SpeechRecognitionCtor: MockSpeechRecognition,
    onResult: (transcript, meta) => {
      receivedTranscript = transcript;
      receivedMeta = meta;
    }
  });

  assert.equal(vr.recognition.maxAlternatives, 3);
  vr.start();
  assert.equal(vr.isListening, true);

  const altResult = {
    isFinal: true,
    length: 2,
    0: { transcript: 'add 2 milk', confidence: 0.48 },
    1: { transcript: 'add two milk', confidence: 0.42 }
  };

  vr.recognition.onresult({
    resultIndex: 0,
    results: [altResult]
  });

  assert.equal(receivedTranscript, 'add 2 milk');
  assert.equal(receivedMeta.confidence, 0.48);
  assert.equal(receivedMeta.alternatives.length, 2);
  assert.equal(receivedMeta.alternatives[1].transcript, 'add two milk');

  const telemetry = vr.getTelemetry();
  assert.equal(telemetry.lastTranscript, 'add 2 milk');
  assert.equal(telemetry.lastConfidence, 0.48);
  assert.equal(telemetry.consecutiveNoSpeech, 0);
  vr.destroy();
});

test('VoiceRecognition auto-pauses continuous listening after maxSilentRestarts no-speech errors', () => {
  let autoPauseMessage = null;
  let errorCount = 0;

  const vr = new VoiceRecognition({
    SpeechRecognitionCtor: MockSpeechRecognition,
    maxSilentRestarts: 3,
    onAutoPause: (msg) => {
      autoPauseMessage = msg;
    },
    onError: () => {
      errorCount += 1;
    }
  });

  vr.setContinuous(true);
  vr.start();

  vr.recognition.onerror({ error: 'no-speech' });
  assert.equal(vr.continuousMode, true);
  assert.equal(autoPauseMessage, null);

  vr.recognition.onerror({ error: 'no-speech' });
  assert.equal(vr.continuousMode, true);
  assert.equal(autoPauseMessage, null);

  vr.recognition.onerror({ error: 'no-speech' });
  assert.equal(vr.continuousMode, false);
  assert.ok(autoPauseMessage.includes('Paused hands-free listening'));
  assert.equal(errorCount, 0);
  vr.destroy();
});

test('RecipeEngine orders recipes by region and finds recipes by keyword', () => {
  const catalog = createCatalog();
  const list = createShoppingList();
  const engine = new RecipeEngine(catalog, list);

  const inRecipes = engine.getRecipes({ regionCode: 'IN' });
  assert.equal(inRecipes.length, RECIPES.length);
  assert.equal(inRecipes[0].regions.includes('IN'), true);

  const found = engine.findRecipe('paneer curry');
  assert.equal(found?.id, 'paneer-butter-masala');
});

test('RecipeEngine scales servings, detects in-basket items, and adds only missing ingredients', () => {
  const catalog = createCatalog();
  const list = createShoppingList();
  list.add({
    id: 'existing-milk',
    name: 'Milk',
    category: 'Dairy',
    quantity: 1,
    unit: '1L',
    productId: 1,
    completed: false
  });

  const engine = new RecipeEngine(catalog, list);
  const plan = engine.buildRecipeCartPlan('masala-chai-toast', { servings: 4, regionCode: 'IN' });

  assert.equal(plan.servings, 4);
  assert.equal(plan.totalCount, 4);
  assert.equal(plan.inCartCount, 1);
  assert.equal(plan.missingCount, 3);

  const milkItem = plan.items.find((i) => i.key === 'milk');
  assert.equal(milkItem.inCart, true);
  assert.equal(milkItem.quantity, 2);

  const result = engine.addRecipeToCart('masala-chai-toast', {
    servings: 4,
    onlyMissing: true,
    regionCode: 'IN'
  });

  assert.equal(result.addedItems.length, 3);
  assert.equal(result.skippedInCart.length, 1);
  assert.equal(list.getAll().length, 4);
});

test('RecipeEngine respects selectedIngredientKeys when adding ingredients', () => {
  const catalog = createCatalog();
  const list = createShoppingList();
  const engine = new RecipeEngine(catalog, list);

  const result = engine.addRecipeToCart('fruit-almond-smoothie', {
    onlyMissing: false,
    selectedIngredientKeys: ['bananas', 'almond-milk'],
    regionCode: 'US'
  });

  assert.equal(result.addedItems.length, 2);
  assert.deepEqual(
    result.addedItems.map((i) => i.name).sort(),
    ['Almond Milk', 'Bananas']
  );
});

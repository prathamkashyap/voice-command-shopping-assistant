import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ??= { addEventListener: () => {} };
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { App } = await import('../public/js/app.js');

describe('Multilingual App Meta-Commands & Comparisons', () => {
  it('parses Hinglish and Hindi comparison commands into structured operand pairs/targets', () => {
    const parse = (text) => App.prototype._parseComparisonCommand.call({}, text);

    assert.deepEqual(
      parse('doodh aur badam milk mein kaunsa sasta hai'),
      ['doodh', 'badam milk']
    );
    assert.deepEqual(
      parse('kya tomatoes cherry tomatoes se sasta hai'),
      ['tomatoes', 'cherry tomatoes']
    );
    assert.deepEqual(
      parse('milk aur almond milk mein kya farq hai'),
      ['milk', 'almond milk']
    );
    assert.deepEqual(
      parse('compare doodh aur badam milk'),
      ['doodh', 'badam milk']
    );
    assert.deepEqual(
      parse('milk ke vikalp dikhao'),
      ['milk']
    );
    assert.equal(parse('2 doodh jodo'), null);
  });

  it('handles Hinglish and Hindi meta-commands without falling back to unrecognized intent', async () => {
    const spoken = [];
    const toasts = [];
    let undoCount = 0;

    const fakeApp = {
      _parseComparisonCommand: App.prototype._parseComparisonCommand,
      shoppingList: {
        totalItems: 2,
        completedCount: 1,
        getAll: () => [
          { id: '1', name: 'Milk', quantity: 1, unit: '1L', completed: false },
          { id: '2', name: 'Apples', quantity: 2, unit: '1kg', completed: true },
        ],
        getEstimatedTotal: () => 9.47,
        undo: () => { undoCount += 1; return { id: '1', name: 'Milk' }; },
        clearCompleted: () => {},
        clearAll: () => {},
      },
      productCatalog: {},
      recommendationEngine: {
        getBudgetSummary: () => ({
          estimatedTotalUsd: 9.47,
          rawBudgetCapUsd: 20,
          status: 'under_budget',
          headroomUsd: 10.53,
          unpricedItemCount: 0,
        }),
        getBudgetSwaps: () => [],
        getReplenishmentReminders: () => [],
      },
      ui: {
        currentCurrency: 'USD',
        formatPrice: (v) => `$${Number(v).toFixed(2)}`,
        showToast: (msg, type) => toasts.push({ msg, type }),
        render: () => {},
        renderShoppingList: () => {},
        renderComparison: () => {},
      },
      speak: (msg) => spoken.push(msg),
      updateSuggestions: () => {},
    };

    const handle = (text) => App.prototype.handleMetaCommand.call(fakeApp, text);

    assert.equal(await handle('total kitna hai'), true);
    assert.equal(await handle('कुल कितना है।'), true);
    assert.equal(await handle('budget batao'), true);
    assert.equal(await handle('paise kaise bachaye'), true);
    assert.equal(await handle('madad'), true);
    assert.equal(await handle('list padho'), true);
    assert.equal(await handle('kya khatam ho raha hai'), true);
    assert.equal(await handle('अंडू'), true);

    assert.equal(undoCount, 1);
    assert.ok(spoken.length >= 6);
    assert.ok(toasts.length >= 2);
  });
});

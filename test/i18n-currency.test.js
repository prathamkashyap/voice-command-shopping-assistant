import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CURRENCIES, formatMoney, translate } from '../public/js/i18n.js';

describe('i18n & Currency', () => {
  it('formats USD and INR cleanly', () => {
    assert.equal(formatMoney(10, 'USD'), '$10.00');
    assert.equal(formatMoney(10, 'INR'), '₹845.00');
    assert.equal(formatMoney(1, 'JPY'), '¥152');
    assert.ok(CURRENCIES.INR.symbol === '₹');
  });

  it('translates UI keys across EN, HI, TE, TA with fallback', () => {
    assert.equal(translate('shoppingListTitle', 'en-US'), 'Shopping List');
    assert.equal(translate('shoppingListTitle', 'hi-IN'), 'खरीदारी सूची');
    assert.equal(translate('shoppingListTitle', 'te-IN'), 'షాపింగ్ జాబితా');
    assert.equal(translate('shoppingListTitle', 'ta-IN'), 'ஷாப்பிங் பட்டியல்');
    assert.equal(translate('shoppingListTitle', 'xx-XX'), 'Shopping List');
  });
});

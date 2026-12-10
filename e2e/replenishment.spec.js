import { expect, test } from '@playwright/test';

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const CLOCK_KEY = '__test_now_ms';
const HISTORY_KEY = 'voice_shopping_history';
const REMINDERS_KEY = 'voice_shopping_replenishment_reminders';

test('replenishment reminder lifecycle supports add, removal, snooze expiry, dismiss, and purchase reset', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  const productName = 'Cold Brew Concentrate';
  const productKey = 'custom:cold brew concentrate';
  const seededHistory = [
    {
      id: 'seed-cb-1',
      itemId: 'item-cb-1',
      productId: null,
      name: productName,
      category: 'Beverages',
      quantity: 1,
      unit: 'bottle',
      timestamp: BASE_NOW - 24 * DAY_MS,
      basketId: 'seed-basket-1',
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false,
      updatedAt: BASE_NOW - 24 * DAY_MS
    },
    {
      id: 'seed-cb-2',
      itemId: 'item-cb-2',
      productId: null,
      name: productName,
      category: 'Beverages',
      quantity: 1,
      unit: 'bottle',
      timestamp: BASE_NOW - 17 * DAY_MS,
      basketId: 'seed-basket-2',
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false,
      updatedAt: BASE_NOW - 17 * DAY_MS
    },
    {
      id: 'seed-cb-3',
      itemId: 'item-cb-3',
      productId: null,
      name: productName,
      category: 'Beverages',
      quantity: 1,
      unit: 'bottle',
      timestamp: BASE_NOW - 10 * DAY_MS,
      basketId: 'seed-basket-3',
      status: 'purchased',
      source: 'verified',
      verified: true,
      deleted: false,
      updatedAt: BASE_NOW - 10 * DAY_MS
    }
  ];

  // Install deterministic clock backed by localStorage so reloads respect clock advances.
  await page.addInitScript(({ clockKey, defaultNow }) => {
    Date.now = () => {
      const stored = Number(localStorage.getItem(clockKey));
      return Number.isFinite(stored) && stored > 0 ? stored : defaultNow;
    };
    localStorage.setItem('voice_shopping_tts', 'false');
    if (!localStorage.getItem(clockKey)) {
      localStorage.setItem(clockKey, String(defaultNow));
    }
  }, { clockKey: CLOCK_KEY, defaultNow: BASE_NOW });

  await page.goto('/');

  // 1. Seed verified purchase history with a consistently purchased overdue product and reload.
  await page.evaluate(({ historyKey, remindersKey, clockKey, baseNow, history }) => {
    localStorage.setItem(clockKey, String(baseNow));
    localStorage.setItem(historyKey, JSON.stringify(history));
    localStorage.removeItem(remindersKey);
    localStorage.removeItem('voice_shopping_list');
  }, {
    historyKey: HISTORY_KEY,
    remindersKey: REMINDERS_KEY,
    clockKey: CLOCK_KEY,
    baseNow: BASE_NOW,
    history: seededHistory
  });
  await page.reload();

  // 2. Verify the replenishment reminder appears with expected metadata.
  const replenishmentSection = page.locator('#replenishmentSection');
  const reminderRow = page.locator(`#replenishmentList .replenishment-item[data-product-key="${productKey}"]`);
  await expect(replenishmentSection).toBeVisible();
  await expect(reminderRow).toBeVisible();
  await expect(reminderRow).toContainText(productName);
  await expect(reminderRow.locator('.replenishment-badge')).toHaveText('Overdue');
  await expect(reminderRow.locator('.replenishment-confidence')).toHaveText('Medium confidence');

  const getHistoryCount = () => page.evaluate(key => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw).length : 0;
  }, HISTORY_KEY);

  expect(await getHistoryCount()).toBe(3);

  // 3. Click "Add to list", verify product appears once, and verify duplicate-add prevention.
  await reminderRow.locator('.replenishment-add-btn').click();
  const listItems = page.locator('.list-item', { hasText: productName });
  await expect(listItems).toHaveCount(1);

  const duplicateAdded = await page.evaluate(() => {
    const reminder = window.app.recommendationEngine.getReplenishmentPredictions({ includeInsufficient: false })
      .find(item => item.name === 'Cold Brew Concentrate');
    return window.app.addReminderItem(reminder);
  });
  expect(duplicateAdded).toBe(false);
  await expect(listItems).toHaveCount(1);

  // Adding from reminder must never create purchase history.
  expect(await getHistoryCount()).toBe(3);

  // 4. Verify the reminder disappears while the product is on the list.
  await expect(replenishmentSection).toBeHidden();
  await expect(reminderRow).toHaveCount(0);

  // 5. Remove the product without completing it.
  await page.getByRole('button', { name: `Remove ${productName}`, exact: true }).click();
  await expect(listItems).toHaveCount(0);
  expect(await getHistoryCount()).toBe(3);

  // 6. Verify the reminder reappears after removal without purchase.
  await expect(replenishmentSection).toBeVisible();
  await expect(reminderRow).toBeVisible();

  // 7. Click "Snooze", verify it disappears and stays hidden across reload before expiry.
  await reminderRow.locator('.replenishment-snooze-btn').click();
  await expect(replenishmentSection).toBeHidden();
  expect(await getHistoryCount()).toBe(3);

  await page.evaluate(({ clockKey, time }) => {
    localStorage.setItem(clockKey, String(time));
  }, { clockKey: CLOCK_KEY, time: BASE_NOW + 2 * DAY_MS });
  await page.reload();
  await expect(replenishmentSection).toBeHidden();

  // 8. Advance the test clock beyond the 3-day snooze period and verify it reappears.
  await page.evaluate(({ clockKey, time }) => {
    localStorage.setItem(clockKey, String(time));
  }, { clockKey: CLOCK_KEY, time: BASE_NOW + 4 * DAY_MS });
  await page.reload();
  await expect(replenishmentSection).toBeVisible();
  await expect(reminderRow).toBeVisible();

  // 9. Click "Dismiss" and verify it stays hidden for the current purchase cycle.
  await reminderRow.locator('.replenishment-dismiss-btn').click();
  await expect(replenishmentSection).toBeHidden();
  expect(await getHistoryCount()).toBe(3);

  const cycleTime = BASE_NOW + 5 * DAY_MS;
  await page.evaluate(({ clockKey, time }) => {
    localStorage.setItem(clockKey, String(time));
  }, { clockKey: CLOCK_KEY, time: cycleTime });
  await page.reload();
  await expect(replenishmentSection).toBeHidden();

  // Verify existing shopping-list and recommendation behavior remains intact.
  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('add 2 apples');
  await command.press('Enter');
  await expect(page.locator('.list-item', { hasText: /apple/i })).toHaveCount(1);
  await expect(page.locator('#suggestionsSection')).toBeVisible();
  await expect(page.locator('#suggestionsList .suggestion-item').first()).toBeVisible();

  // 10. Record a newer verified purchase and verify the old dismissed reminder state resets on the next cycle.
  await command.fill(`add ${productName}`);
  await command.press('Enter');
  await expect(listItems).toHaveCount(1);

  await page.getByRole('checkbox', { name: new RegExp(`^Mark ${productName} as completed$`, 'i') }).check();
  expect(await getHistoryCount()).toBe(4);

  await page.getByRole('button', { name: 'Clear completed items' }).click();
  await expect(listItems).toHaveCount(0);

  // Advance beyond the 7-day cycle from the newer purchase (cycleTime + 8 days).
  await page.evaluate(({ clockKey, time }) => {
    localStorage.setItem(clockKey, String(time));
  }, { clockKey: CLOCK_KEY, time: cycleTime + 8 * DAY_MS });
  await page.reload();

  await expect(replenishmentSection).toBeVisible();
  await expect(reminderRow).toBeVisible();
  await expect(reminderRow.locator('.replenishment-badge')).toHaveText('Overdue');
  expect(errors).toEqual([]);
});

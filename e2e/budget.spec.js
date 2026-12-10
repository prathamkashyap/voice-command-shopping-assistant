import { expect, test } from '@playwright/test';

const BUDGET_CAP_KEY = 'voice_shopping_budget_cap';

test('budget-aware shopping preserves USD cap across currencies, discloses unpriced items, and applies user-approved swaps', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__budget_e2e_init')) {
      sessionStorage.setItem('__budget_e2e_init', '1');
      localStorage.setItem('voice_shopping_tts', 'false');
      localStorage.removeItem('voice_shopping_list');
      localStorage.removeItem('voice_shopping_budget_cap');
      localStorage.removeItem('voice_shopping_currency');
    }
  });

  await page.goto('/');

  // 1. Add priced items (Almond Milk $4.99, Organic Apples $4.99) and an unpriced custom item.
  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('add almond milk');
  await command.press('Enter');
  await command.fill('add organic apples');
  await command.press('Enter');
  await command.fill('add artisanal mystery jam');
  await command.press('Enter');

  await expect(page.locator('#budgetTotal')).toHaveText('$9.98');
  await expect(page.locator('#budgetUnpricedNote')).toBeVisible();
  await expect(page.locator('#budgetUnpricedNote')).toContainText('1 unpriced item');
  await expect(page.locator('#budgetUnpricedNote')).toContainText('artisanal mystery jam');

  // 2. Set a $50.00 USD cap, switch to INR, and verify canonical USD cap converts to ₹4225.00 (not ₹50).
  const capInput = page.locator('#budgetCapInput');
  await capInput.fill('50');
  await expect(page.locator('#budgetRemaining')).toContainText('$40.02 remaining');

  await page.locator('#currencySelect').selectOption('INR');
  await expect(capInput).toHaveValue('4225.00');
  await expect(page.locator('#budgetTotal')).toContainText('₹843.31');
  await expect(page.locator('#budgetRemaining')).toContainText('₹3381.69 remaining');

  // Switch back to USD and verify cap stays $50.00 across reload.
  await page.locator('#currencySelect').selectOption('USD');
  await page.reload();
  await expect(capInput).toHaveValue('50.00');
  const storedCap = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), BUDGET_CAP_KEY);
  expect(storedCap.capUsd).toBe(50);

  // 3. Lower cap to $8.00 -> over-budget alert & budget_swap suggestion appears without auto-mutating the list.
  await capInput.fill('8');
  await expect(page.locator('#budgetRemaining')).toHaveClass(/is-over/);
  await expect(page.locator('#budgetRemaining')).toContainText('Over by $1.98');
  await expect(page.locator('#suggestionsList .suggestion-item--budget_swap').first()).toBeVisible();

  // 4. Open Budget & Insights page, inspect category spend + swaps, click Swap, and verify Undo works.
  await page.locator('.page-nav-btn[data-page-target="budget"]').click();
  await expect(page.locator('#insightTotal')).toHaveText('$9.98');
  await expect(page.locator('#insightCap')).toHaveText('$8.00');
  await expect(page.locator('#insightCapStatus')).toContainText('Over budget by $1.98');
  await expect(page.locator('#insightUnpricedNote')).toContainText('1 unpriced');
  await expect(page.locator('#categoryBreakdownList .breakdown-row').first()).toBeVisible();

  const swapsList = page.locator('#budgetSwapsList');
  await expect(swapsList).toBeVisible();
  const firstSwapBtn = swapsList.locator('.budget-swap-btn').first();
  await firstSwapBtn.click();

  // Total drops below $8.00 after user-approved swap.
  await expect(page.locator('#insightTotal')).not.toHaveText('$9.98');
  await page.locator('.toast .toast-undo').click();
  await expect(page.locator('#insightTotal')).toHaveText('$9.98');

  expect(errors).toEqual([]);
});

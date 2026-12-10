import { expect, test } from '@playwright/test';

test('natural-language product comparisons show pack & unit prices, re-render across currencies, add without duplicates, and close cleanly', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__comparisons_e2e_init')) {
      sessionStorage.setItem('__comparisons_e2e_init', '1');
      localStorage.setItem('voice_shopping_tts', 'false');
      localStorage.removeItem('voice_shopping_list');
      localStorage.removeItem('voice_shopping_history');
      localStorage.removeItem('voice_shopping_budget_cap');
      localStorage.removeItem('voice_shopping_currency');
    }
  });

  await page.goto('/');

  // 1. Compare two items with different pack sizes in the same dimension (Tomatoes 1kg vs Cherry Tomatoes 250g)
  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('which is cheaper, tomatoes or cherry tomatoes');
  await command.press('Enter');

  const section = page.locator('#comparisonSection');
  await expect(section).toBeVisible();
  await expect(page.locator('#comparisonContent .comparison-summary')).toContainText('Tomatoes');
  await expect(page.locator('#comparisonContent .comparison-summary')).toContainText('/kg');
  await expect(page.locator('#comparisonContent .comparison-card')).toHaveCount(2);

  // 2. Switching currency re-renders the active comparison panel in INR
  await page.locator('#currencySelect').selectOption('INR');
  await expect(page.locator('#comparisonContent .comparison-pack-price').first()).toContainText('₹');
  await page.locator('#currencySelect').selectOption('USD');

  // 3. Explicit Add from comparison card adds item without recording a purchase event and disables duplicate add
  const firstCard = page.locator('#comparisonContent .comparison-card').first();
  await firstCard.locator('.comparison-add-btn').click();
  await expect(page.locator('#listCount')).toHaveText('1');
  await expect(firstCard.locator('.comparison-add-btn')).toBeDisabled();
  await expect(firstCard.locator('.comparison-add-btn')).toHaveText('On list');

  const history = await page.evaluate(() => JSON.parse(localStorage.getItem('voice_shopping_history') || '[]'));
  expect(history).toEqual([]);

  // 4. Close button hides the comparison panel
  await page.locator('#closeComparison').click();
  await expect(section).toBeHidden();

  expect(errors).toEqual([]);
});

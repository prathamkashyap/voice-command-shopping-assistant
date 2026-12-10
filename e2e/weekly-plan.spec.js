import { expect, test } from '@playwright/test';

test('weekly shopping plan generates non-mutating draft, supports editing, and adds items only after explicit approval', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__weekly_plan_e2e_init')) {
      sessionStorage.setItem('__weekly_plan_e2e_init', '1');
      localStorage.setItem('voice_shopping_tts', 'false');
      localStorage.removeItem('voice_shopping_list');
      localStorage.removeItem('voice_shopping_budget_cap');
      localStorage.removeItem('voice_shopping_currency');

      const now = Date.now();
      const day = 24 * 60 * 60 * 1000;
      localStorage.setItem('voice_shopping_history', JSON.stringify([
        { id: 'h1', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', timestamp: now - 20 * day, basketId: 'b1', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now - 20 * day },
        { id: 'h2', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', timestamp: now - 15 * day, basketId: 'b2', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now - 15 * day },
        { id: 'h3', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', timestamp: now - 10 * day, basketId: 'b3', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now - 10 * day },
        { id: 'h4', productId: 1, name: 'Milk', category: 'Dairy', quantity: 1, unit: '1L', timestamp: now - 7 * day, basketId: 'b4', status: 'purchased', source: 'verified', verified: true, deleted: false, updatedAt: now - 7 * day }
      ]));
    }
  });

  await page.goto('/');

  // 1. Open Weekly Plan draft via button without mutating shopping list
  await page.locator('#openWeeklyPlanBtn').click();
  const planSection = page.locator('#weeklyPlanSection');
  await expect(planSection).toBeVisible();
  await expect(page.locator('#listCount')).toHaveText('0');

  const milkRow = page.locator('#weeklyPlanList .weekly-plan-item').filter({ hasText: 'Milk' }).first();
  await expect(milkRow).toBeVisible();

  // 2. Edit quantity (fractional quantity supported) and verify summary updates live
  const initialSummary = await page.locator('#weeklyPlanSummary').textContent();
  const qtyInput = milkRow.locator('.weekly-plan-qty-input');
  await qtyInput.fill('2');
  await qtyInput.dispatchEvent('change');
  await expect(page.locator('#weeklyPlanSummary')).not.toHaveText(initialSummary || '');
  await expect(page.locator('#listCount')).toHaveText('0');

  // 3. Approve plan and verify items enter the list and draft closes
  await page.locator('#approveWeeklyPlanBtn').click();
  await expect(planSection).toBeHidden();
  const finalCount = Number(await page.locator('#listCount').textContent());
  expect(finalCount).toBeGreaterThan(0);

  // 4. Hinglish meta-command opens draft again and excludes items already on the list
  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('hafte ka plan dikhao');
  await command.press('Enter');
  await expect(planSection).toBeVisible();
  await expect(page.locator('#weeklyPlanList .weekly-plan-item').filter({ hasText: /^Milk/ })).toHaveCount(0);

  // 5. Dismiss draft hides the panel without mutating list
  await page.locator('#dismissWeeklyPlanBtn').click();
  await expect(planSection).toBeHidden();
  await expect(page.locator('#listCount')).toHaveText(String(finalCount));

  expect(errors).toEqual([]);
});

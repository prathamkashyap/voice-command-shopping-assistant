import { expect, test } from '@playwright/test';

test('context-aware assistant surfaces briefing, signal tags, contextual queries, and requires explicit Add/Dismiss', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__context_e2e_init')) {
      sessionStorage.setItem('__context_e2e_init', '1');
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

  // 1. Contextual briefing & Milk recommendation appear without mutating the list
  const suggestionsSection = page.locator('#suggestionsSection');
  await expect(suggestionsSection).toBeVisible();
  await expect(page.locator('#assistantBriefing')).toBeVisible();
  await expect(page.locator('#listCount')).toHaveText('0');

  const milkCard = page.locator('#suggestionsList .suggestion-item').filter({ has: page.locator('.suggestion-name', { hasText: /^Milk$/ }) }).first();
  await expect(milkCard).toBeVisible();
  await expect(milkCard.locator('.suggestion-signals')).toContainText('Restock');

  // 2. Contextual meta-command ("what should I buy?" and "why did you recommend milk?")
  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('what should I buy?');
  await command.press('Enter');
  await expect(page.locator('.toast-message').last()).toContainText('Top picks:');
  await expect(page.locator('#listCount')).toHaveText('0');

  await command.fill('why did you recommend milk?');
  await command.press('Enter');
  await expect(page.locator('.toast-message').last()).toContainText('Recommended Milk:');
  await expect(page.locator('#listCount')).toHaveText('0');

  // 3. Explicit Add adds Milk to list and removes it from add recommendations
  await milkCard.locator('.suggestion-action-btn').click();
  await expect(page.locator('#listCount')).toHaveText('1');
  await expect(page.locator('#suggestionsList .suggestion-item').filter({ has: page.locator('.suggestion-name', { hasText: /^Milk$/ }) })).toHaveCount(0);

  // 4. Dismiss removes a remaining suggestion without adding it to the list
  const otherCard = page.locator('#suggestionsList .suggestion-item').first();
  if (await otherCard.count() > 0) {
    const dismissedName = (await otherCard.locator('.suggestion-name').textContent())?.trim() || '';
    await otherCard.locator('.suggestion-dismiss-btn').click();
    await expect(page.locator('#listCount')).toHaveText('1');
    if (dismissedName) {
      const escaped = dismissedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await expect(page.locator('#suggestionsList .suggestion-item').filter({ has: page.locator('.suggestion-name', { hasText: new RegExp(`^${escaped}$`) }) })).toHaveCount(0);
    }
  }

  expect(errors).toEqual([]);
});

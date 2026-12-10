import { expect, test } from '@playwright/test';

test('supports Hinglish/Devanagari voice commands and localized Stage 4-6 UI across languages', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__multilingual_e2e_init')) {
      sessionStorage.setItem('__multilingual_e2e_init', '1');
      localStorage.setItem('voice_shopping_tts', 'false');
      localStorage.removeItem('voice_shopping_list');
      localStorage.removeItem('voice_shopping_history');
      localStorage.removeItem('voice_shopping_budget_cap');
      localStorage.removeItem('voice_shopping_currency');
      localStorage.removeItem('voice_shopping_lang');
    }
  });

  await page.goto('/');

  const command = page.getByRole('textbox', { name: 'Type command' });

  // 1. Hinglish multi-item command using contextual "aur" and Hinglish verb suffix
  await command.fill('2 kilo seb aur doodh daal do');
  await command.press('Enter');
  await expect(page.locator('#listCount')).toHaveText('2');

  // 2. Devanagari digit + Hindi item + verb command
  await command.fill('३ केला जोड़ो');
  await command.press('Enter');
  await expect(page.locator('#listCount')).toHaveText('3');

  // 3. Hinglish comparison command
  await command.fill('tomatoes aur cherry tomatoes mein kaunsa sasta hai');
  await command.press('Enter');
  const comparisonSection = page.locator('#comparisonSection');
  await expect(comparisonSection).toBeVisible();
  await expect(page.locator('#comparisonContent .comparison-card')).toHaveCount(2);

  // 4. Switch UI language to Hindi (hi-IN) and currency to INR
  await page.locator('#language').selectOption('hi-IN');
  await page.locator('#currencySelect').selectOption('INR');

  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(page.locator('#comparisonSection [data-i18n="comparisonTitle"]')).toHaveText('उत्पाद तुलना');
  await expect(page.locator('#comparisonContent .comparison-badge--value').first()).toHaveText('सबसे कम इकाई मूल्य');
  await expect(page.locator('#comparisonContent .comparison-pack-price').first()).toContainText('₹');
  await expect(page.locator('#budgetTotal')).toContainText('₹');

  // 5. Switch to Telugu (te-IN) and Tamil (ta-IN) cleanly
  await page.locator('#language').selectOption('te-IN');
  await expect(page.locator('#comparisonSection [data-i18n="comparisonTitle"]')).toHaveText('ఉత్పత్తుల పోలిక');

  await page.locator('#language').selectOption('ta-IN');
  await expect(page.locator('#comparisonSection [data-i18n="comparisonTitle"]')).toHaveText('தயாரிப்பு ஒப்பீடு');

  expect(errors).toEqual([]);
});

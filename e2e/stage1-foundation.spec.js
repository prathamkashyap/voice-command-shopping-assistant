import { expect, test } from '@playwright/test';

test('Connected Devices opens pairing modal and prompt chips trigger UI actions without stale commands', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__stage1_e2e_init')) {
      sessionStorage.setItem('__stage1_e2e_init', '1');
      localStorage.setItem('voice_shopping_tts', 'false');
      localStorage.removeItem('voice_shopping_list');
    }
  });

  await page.goto('/');

  // 1. Connected Devices opens #pairModal instead of navigating to ?mode=local
  const deviceLink = page.locator('#deviceListLink');
  await expect(deviceLink).toBeVisible();
  await expect(deviceLink).toHaveText('Connected Devices');
  await deviceLink.click();

  const pairModal = page.locator('#pairModal');
  await expect(pairModal).toHaveClass(/open/);
  await expect(pairModal).toHaveAttribute('aria-hidden', 'false');
  expect(page.url()).not.toContain('mode=local');

  await page.locator('#closePairModal').click();
  await expect(pairModal).not.toHaveClass(/open/);

  // 2. "Modify Quantity" focuses #textCommand without adding items
  await page.locator('.prompt-chip[data-action="focus-modify"]').click();
  await expect(page.locator('#textCommand')).toBeFocused();
  await expect(page.locator('#listCount')).toHaveText('0');

  // 3. "Search Deals" switches to Catalog page and focuses #catalogSearchInput
  await page.locator('.prompt-chip[data-action="focus-search"]').click();
  await expect(page.locator('section[data-page="catalog"]')).toBeVisible();
  await expect(page.locator('#catalogSearchInput')).toBeFocused();

  expect(errors).toEqual([]);
});

test('Guided tour opens with spotlight aligned to target element, steps through, and closes cleanly', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('/');
  await page.locator('#tourToggle').click();

  const overlay = page.locator('#tourOverlay');
  const spotlight = page.locator('#tourSpotlight');
  await expect(overlay).toBeVisible();
  await expect(spotlight).toBeVisible();

  const targetBox = await page.locator('.voice-section').boundingBox();
  const spotBox = await spotlight.boundingBox();
  expect(targetBox).not.toBeNull();
  expect(spotBox).not.toBeNull();
  expect(spotBox.width).toBeGreaterThan(100);
  expect(Math.abs(spotBox.x - (targetBox.x - 6))).toBeLessThanOrEqual(8);
  expect(Math.abs(spotBox.y - (targetBox.y - 6))).toBeLessThanOrEqual(8);

  await page.locator('#tourNextBtn').click();
  await expect(page.locator('#tourStepBadge')).toHaveText('Step 2 of 4');

  await page.locator('#tourCloseBtn').click();
  await expect(overlay).toBeHidden();

  expect(errors).toEqual([]);
});

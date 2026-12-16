import { expect, test } from '@playwright/test';

test('the deployed headers permit local shopping and export controls', async ({ context, page }) => {
  const externalRequests = [];
  const violations = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /content security policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  await page.exposeFunction('reportShoppingCspViolation', value => violations.push(value));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      globalThis.reportShoppingCspViolation(event.violatedDirective);
    });
    localStorage.setItem('voice_shopping_tts', 'false');
  });
  const origin = 'http://127.0.0.1:5055';
  await context.route(url => url.origin !== origin, async route => {
    externalRequests.push(route.request().url());
    await route.abort();
  });
  const response = await page.goto('/');
  expect(response.headers()['content-security-policy']).toMatch(/script-src 'self'/);
  await expect(page.locator('#syncStatus')).toContainText('Local only');
  await expect(page.locator('#ttsToggle')).toHaveAttribute('aria-pressed', 'false');
  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('add 2 apples and 3 bananas');
  await command.press('Enter');
  await expect(page.locator('.list-item')).toHaveCount(2);
  await page.getByRole('button', { name: 'Export list' }).click();
  await expect(page.locator('#exportModal')).toHaveClass(/open/);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async value => {
      globalThis.shoppingClipboard = value;
    };
  });
  await page.locator('#copyTextBtn').click();
  await expect(page.getByText('Copied to clipboard!', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => globalThis.shoppingClipboard)).toMatch(/apple/i);
  await expect(page.locator('#receiptPreview')).toBeVisible();
  await expect(page.locator('#receiptPreview')).toContainText('VOICE SHOPPING ASSISTANT');
  await expect(page.locator('#receiptPreview')).toContainText('Estimated Total');
  await page.locator('.export-tab-btn[data-export-tab="csv"]').click();
  await expect(page.locator('#exportTextPreview')).toBeVisible();
  await expect(page.locator('#exportTextPreview')).toHaveValue(/Estimated Price,Currency/);
  await page.locator('#closeExportModal').click();
  await expect(page.locator('#exportModal')).not.toHaveClass(/open/);
  expect(externalRequests).toEqual([]);
  expect(violations).toEqual([]);
  expect(errors).toEqual([]);
});

test('saved item punctuation remains literal visible and accessible text', async ({ page }) => {
  const name = 'Farmer\'s "reserve" & <special>';
  await page.addInitScript(value => {
    localStorage.setItem('voice_shopping_list', JSON.stringify([{
      id: 'reserve', name: value, quantity: 1, unit: 'jar', category: 'Other'
    }]));
  }, name);
  await page.goto('/');
  await expect(page.locator('.item-name')).toHaveText(name);
  const remove = page.getByRole('button', { name: `Remove ${name}`, exact: true });
  await expect(remove).toHaveAttribute('aria-label', `Remove ${name}`);
  await expect(page.getByRole('checkbox', { name: `Mark ${name} as completed`, exact: true })).toBeVisible();
  expect(await remove.evaluate(button => button.getAttributeNames().sort())).toEqual(['aria-label', 'class', 'title']);
});

test('the first installed shell reopens offline and retains the local list', async ({ context, page }) => {
  await page.addInitScript(() => localStorage.setItem('voice_shopping_tts', 'false'));
  await page.goto('/');
  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('add milk');
  await command.press('Enter');
  await expect(page.locator('.list-item')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.goto('/?action=add');
  await expect(command).toBeFocused();
  await expect(page.locator('.list-item')).toHaveCount(1);
  await command.fill('add bread');
  await command.press('Enter');
  await expect(page.locator('.list-item')).toHaveCount(2);
});

test('the IndexedDB outbox survives reload and keeps identities separate', async ({ page }) => {
  await page.goto('/');
  const sequences = await page.evaluate(async () => {
    const { SyncOutbox } = await import('/js/sync-outbox.js');
    const outbox = new SyncOutbox();
    const first = await outbox.append('shopper-one', [
      { id: 'a', items: [{ id: 'milk', quantity: 2 }], deletedItemIds: [] },
      { id: 'b', items: [], deletedItemIds: ['milk'] }
    ]);
    await outbox.append('shopper-two', [
      { id: 'c', items: [], deletedItemIds: ['bread'] }
    ]);
    return first.map(group => group.sequence);
  });
  await page.reload();
  const [shopperOne, shopperTwo, remaining] = await page.evaluate(async firstSequence => {
    const { SyncOutbox } = await import('/js/sync-outbox.js');
    const outbox = new SyncOutbox();
    const first = await outbox.list('shopper-one');
    const second = await outbox.list('shopper-two');
    await outbox.acknowledge(firstSequence);
    return [first, second, await outbox.list('shopper-one')];
  }, sequences[0]);
  expect(shopperOne.map(group => group.id)).toEqual(['a', 'b']);
  expect(shopperTwo.map(group => group.id)).toEqual(['c']);
  expect(remaining.map(group => group.id)).toEqual(['b']);
});

test('studio dashboard and movable basket stay synced and draggable across pages', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('voice_shopping_tts', 'false'));
  await page.goto('/');

  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('add 2 apples');
  await command.press('Enter');

  await expect(page.locator('#dashBasketValue')).toContainText('1 item');
  await expect(page.locator('#floatingBasketCount')).toHaveText('1');

  // Navigate to Catalog & Deals via dashboard tile
  await page.locator('#dashDealsBtn').click();
  await expect(page.locator('#pageCatalog')).toBeVisible();

  // Open movable basket on Catalog page and increment quantity
  await page.locator('#floatingBasketBtn').click();
  await expect(page.locator('#movableBasketPanel')).toBeVisible();
  await expect(page.locator('#movableBasketItems')).toContainText(/apple/i);
  await page.locator('#movableBasketItems .qty-btn.inc').first().click();
  await expect(page.locator('#movableBasketItems .item-qty').first()).toHaveText('3');

  // Drag movable basket header and verify position changes, then reset
  const header = page.locator('#movableBasketHeader');
  const beforeBox = await page.locator('#movableBasketPanel').boundingBox();
  const hBox = await header.boundingBox();
  await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(hBox.x + hBox.width / 2 - 120, hBox.y + hBox.height / 2 - 80, { steps: 6 });
  await page.mouse.up();
  const afterBox = await page.locator('#movableBasketPanel').boundingBox();
  expect(afterBox.x).not.toBe(beforeBox.x);

  await page.locator('#resetBasketPosBtn').click();
  const resetPos = await page.evaluate(() => localStorage.getItem('voice_shopping_basket_pos'));
  expect(resetPos).toBeNull();
});

test('notification center and weekly offers match basket items and persist read/dismiss state', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('voice_shopping_tts', 'false'));
  await page.goto('/');

  const command = page.getByRole('textbox', { name: 'Type command' });
  await command.fill('add milk');
  await command.press('Enter');
  await expect(page.locator('.list-item')).toHaveCount(1);

  // Unread notification badge appears
  await expect(page.locator('#notifBadge')).toBeVisible();

  // Open Notification Center modal
  await page.locator('#notificationsToggle').click();
  await expect(page.locator('#notificationsModal')).toHaveClass(/open/);
  await expect(page.locator('#notificationsList .notification-item').first()).toBeVisible();

  // Mark all read clears unread count
  await page.locator('#markAllReadBtn').click();
  await expect(page.locator('#notifBadge')).toBeHidden();

  await page.locator('#closeNotificationsModal').click();
  await expect(page.locator('#notificationsModal')).not.toHaveClass(/open/);

  // Weekly offers banner & basket match badge on Catalog & Deals
  await page.locator('#dashDealsBtn').click();
  await expect(page.locator('#pageCatalog')).toBeVisible();
  await expect(page.locator('#weeklyOffersBanner')).toBeVisible();
  await expect(page.locator('#weeklyOffersBanner')).toContainText('Weekly Offers');
  await expect(page.locator('.catalog-match-badge--on_list').first()).toBeVisible();
});

test('pairing modal displays role badge, editor/viewer selector, and closes cleanly', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('voice_shopping_tts', 'false'));
  await page.goto('/');

  await page.locator('#pairDeviceBtn').click();
  await expect(page.locator('#pairModal')).toHaveClass(/open/);
  await expect(page.locator('#pairRoleBadge')).toContainText('Owner');

  const roleSelect = page.locator('#pairRoleSelect');
  await expect(roleSelect).toBeVisible();
  await expect(roleSelect.locator('option')).toHaveCount(2);
  await expect(roleSelect.locator('option[value="editor"]')).toHaveCount(1);
  await expect(roleSelect.locator('option[value="viewer"]')).toHaveCount(1);

  await page.locator('#closePairModal').click();
  await expect(page.locator('#pairModal')).not.toHaveClass(/open/);
});

test('recent command feed records commands and Recipe-to-Cart adds missing ingredients', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('voice_shopping_tts', 'false'));
  await page.goto('/');

  // Run a text command and verify Recent Commands feed updates
  await page.locator('#textCommand').fill('add 1 milk');
  await page.locator('#sendCommand').click();
  await expect(page.locator('#voiceCommandFeed')).toBeVisible();
  await expect(page.locator('#voiceCommandFeed .voice-feed-command').first()).toContainText('add 1 milk');

  // Open Catalog & Deals via Recipes chip and verify Recipe-to-Cart section
  await page.locator('.prompt-chip[data-action="open-recipes"]').click();
  await expect(page.locator('#pageCatalog')).toBeVisible();
  await expect(page.locator('#recipeToCartSection')).toBeVisible();

  // Select Masala Chai & Butter Toast (Milk should already be marked In basket)
  await page.locator('.recipe-tab-btn[data-recipe-id="masala-chai-toast"]').click();
  await expect(page.locator('.recipe-in-cart-badge').first()).toBeVisible();

  // Add missing ingredients and verify shopping list grows
  await page.locator('#recipeAddMissingBtn').click();
  await page.locator('.page-nav-btn[data-page-target="studio"]').click();
  await expect(page.locator('#listCount')).toHaveText('4');
});

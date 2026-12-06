import { test, expect } from '@playwright/test';
import { mockAuthenticatedApp, captureItemWrites } from './helpers.js';
import { RECIPE_DETAIL, SHOPPING_LISTS, SHOPPING_LIST_DETAIL } from '../fixtures/data.js';

test.describe('Ingredients', () => {
  test.beforeEach(async ({ page }) => {
    await mockAuthenticatedApp(page);
    await page.goto('/');
    // Wait for meal plan to render
    await expect(page.locator('#mp-plan-content .mp-day')).toHaveCount(8);
  });

  test('opens ingredient modal from meal plan', async ({ page }) => {
    // Click on a recipe name to open ingredients
    await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);

    await expect(page.locator('#ingredient-modal')).toHaveClass(/visible/);
    await expect(page.locator('#ingredient-modal-title')).toHaveText(RECIPE_DETAIL.name);

    // Wait for ingredients to load ("Add item" row is .ingredient-add-row, not .ingredient-item)
    await expect(page.locator('.ingredient-item')).toHaveCount(
      RECIPE_DETAIL.recipeIngredient.length
    );
  });

  test('toggle ingredient checkbox', async ({ page }) => {
    await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);
    await expect(page.locator('.ingredient-item')).toHaveCount(
      RECIPE_DETAIL.recipeIngredient.length
    );

    // All non-title ingredients start checked — get initial count
    const btn = page.locator('#ingredient-add-btn');
    const initialText = await btn.textContent();
    const initialCount = parseInt(initialText.match(/\d+/)[0]);

    // Uncheck first ingredient
    const firstCb = page.locator('.ingredient-cb').first();
    await firstCb.uncheck();

    // Button count should decrease
    const updatedText = await btn.textContent();
    const updatedCount = parseInt(updatedText.match(/\d+/)[0]);
    expect(updatedCount).toBe(initialCount - 1);
  });

  test('add ingredients to shopping list', async ({ page }) => {
    const writes = await captureItemWrites(page);

    await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);
    await expect(page.locator('.ingredient-item')).toHaveCount(
      RECIPE_DETAIL.recipeIngredient.length
    );

    // Click "Add X items to Shopping List"
    await page.click('#ingredient-add-btn');

    // If multiple shopping lists, a picker shows — select the first one
    if (SHOPPING_LISTS.length > 1) {
      await expect(page.locator('#list-picker-modal')).toHaveClass(/visible/);
      await page.click('[data-action="pick-list"]:first-child');
    }

    // Optimistic toast appears immediately before API calls finish
    await expect(page.locator('.toast')).toContainText(/Added \d+ ingredient/);

    // Background writes still fire
    await expect.poll(() => writes.creates.length).toBeGreaterThan(0);
  });

  test('item writes wait for the recipe save and go out in bulk (regression: QueuePool 500s)', async ({ page }) => {
    let releasePatch;
    const patchGate = new Promise(r => { releasePatch = r; });
    await page.route(`**/api/recipes/${RECIPE_DETAIL.slug}`, async (route, request) => {
      if (request.method() !== 'PATCH') return route.fallback();
      await patchGate;
      route.fulfill({ json: RECIPE_DETAIL });
    });
    const writes = await captureItemWrites(page);

    await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);
    await expect(page.locator('.ingredient-item')).toHaveCount(RECIPE_DETAIL.recipeIngredient.length);
    await page.click('#ingredient-add-btn');
    await page.click(`[data-action="pick-list"][data-list-id="${SHOPPING_LIST_DETAIL.id}"]`);

    await page.waitForTimeout(300);
    expect(writes.requests).toBe(0);

    releasePatch();
    await expect.poll(() => writes.creates.length + Object.keys(writes.updates).length)
      .toBe(RECIPE_DETAIL.recipeIngredient.length);
    // One create-bulk plus one bulk update, not one request per ingredient
    expect(writes.requests).toBe(2);
  });

  test('non-buyable units default to quantity 1 in optimistic UI (issue #17)', async ({ page }) => {
    // Block refreshList API call so we can verify optimistic UI state
    let refreshBlocked = false;
    await page.route('**/api/households/shopping/lists/*', (route, request) => {
      if (request.method() === 'GET' && refreshBlocked) {
        // Hold the refresh call to freeze optimistic state
        return new Promise(() => {}); // Never resolve
      }
      route.fallback();
    });

    // Switch to shopping tab first
    await page.click('nav button:has-text("Shopping")');
    await expect(page.locator('#shopping-content')).toBeVisible();

    // Go back to meal plan
    await page.click('nav button:has-text("Meal Plan")');
    await expect(page.locator('#mp-plan-content .mp-day')).toHaveCount(8);

    // Open ingredient modal
    await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);
    await expect(page.locator('.ingredient-item')).toHaveCount(
      RECIPE_DETAIL.recipeIngredient.length
    );

    // Block refresh before adding ingredients
    refreshBlocked = true;

    // Click "Add X items to Shopping List"
    await page.click('#ingredient-add-btn');

    // If multiple shopping lists, a picker shows — select the first one
    if (SHOPPING_LISTS.length > 1) {
      await expect(page.locator('#list-picker-modal')).toHaveClass(/visible/);
      await page.click('[data-action="pick-list"]:first-child');
    }

    // Wait for optimistic items to appear
    await page.waitForTimeout(200);

    // Switch to shopping tab to see optimistic items
    await page.click('nav button:has-text("Shopping")');
    await page.waitForTimeout(100);

    // Find the Milk item (500g from fixture)
    // Optimistic UI should show quantity 1, NOT 500
    const milkItem = page.locator('.shop-item:has-text("Milk")').first();
    await expect(milkItem).toBeVisible();

    // Verify quantity is 1, not 500
    const qtyVal = milkItem.locator('.qty-val');
    const qtyText = await qtyVal.textContent();

    // Should be "1" (fixed) not "500" (bug)
    expect(qtyText).toBe('1');
    expect(qtyText).not.toBe('500');
  });

  test('re-adding a checked item unchecks it and resets quantity (regression: issue #19)', async ({ page }) => {
    const writes = await captureItemWrites(page);

    // Load the active list so its items (incl. checked Milk, item-3) are known
    await page.click('nav button:has-text("Shopping")');
    await expect(page.locator('#shopping-content .shop-item')).toHaveCount(SHOPPING_LIST_DETAIL.listItems.length);
    await page.click('nav button:has-text("Meal Plan")');

    await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);
    await expect(page.locator('.ingredient-item')).toHaveCount(RECIPE_DETAIL.recipeIngredient.length);
    await page.click('#ingredient-add-btn');
    if (SHOPPING_LISTS.length > 1) {
      await expect(page.locator('#list-picker-modal')).toHaveClass(/visible/);
      await page.click('[data-action="pick-list"]:first-child');
    }

    // Milk (500 gram, non-buyable) requests quantity 1: replaces, not adds to, the old count
    await expect.poll(() => writes.updates['item-3']).toBeTruthy();
    expect(writes.updates['item-3'].checked).toBe(false);
    expect(writes.updates['item-3'].quantity).toBe(1);
  });

  test('adding to a non-active list merges with that list\'s items (regression: issue #19)', async ({ page }) => {
    const otherList = SHOPPING_LISTS[1];
    const [chicken, , milk] = SHOPPING_LIST_DETAIL.listItems; // unchecked food-1, checked food-2
    await page.route(`**/api/households/shopping/lists/${otherList.id}`, (route) => {
      route.fulfill({ json: { id: otherList.id, name: otherList.name, listItems: [
        { ...chicken, id: 'other-chicken' },
        { ...milk, id: 'other-milk' },
      ] } });
    });
    const writes = await captureItemWrites(page);

    await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);
    await expect(page.locator('.ingredient-item')).toHaveCount(RECIPE_DETAIL.recipeIngredient.length);
    await page.click('#ingredient-add-btn');
    await page.click(`[data-action="pick-list"][data-list-id="${otherList.id}"]`);

    await expect.poll(() => Object.keys(writes.updates).sort()).toEqual(['other-chicken', 'other-milk']);
    expect(writes.updates['other-chicken'].quantity).toBe(chicken.quantity + 1);
    expect(writes.updates['other-milk']).toMatchObject({ checked: false, quantity: 1 });
    // Only the unmatched ingredients (olive oil, salt) are created, on the picked list
    await expect.poll(() => writes.creates.length).toBe(2);
    expect(writes.creates.every(b => b.shoppingListId === otherList.id)).toBe(true);
  });

  test.describe('while an add is still saving', () => {
    const otherList = SHOPPING_LISTS[1];
    const otherItem = { ...SHOPPING_LIST_DETAIL.listItems[0], id: 'other-1', food: { id: 'food-9', name: 'Balloons', label: null } };
    let releasePosts;
    let otherListGets;

    test.beforeEach(async ({ page }) => {
      otherListGets = 0;
      const gate = new Promise(r => { releasePosts = r; });
      await page.route(`**/api/households/shopping/lists/${otherList.id}`, (route) => {
        otherListGets++;
        route.fulfill({ json: { id: otherList.id, name: otherList.name, listItems: [otherItem] } });
      });
      // Hold item POSTs open to simulate a slow server
      await page.route('**/api/households/shopping/items**', async (route, request) => {
        if (request.method() !== 'POST') return route.fallback();
        await gate;
        route.fulfill({ json: { id: `new-${Date.now()}` } });
      });
      await page.click('nav button:has-text("Shopping")');
      await expect(page.locator('#shopping-content .shop-item')).toHaveCount(SHOPPING_LIST_DETAIL.listItems.length);
      await page.click('nav button:has-text("Meal Plan")');
      await page.click(`[data-action="open-ingredients"][data-slug="${RECIPE_DETAIL.slug}"]`);
      await expect(page.locator('.ingredient-item')).toHaveCount(RECIPE_DETAIL.recipeIngredient.length);
      await page.click('#ingredient-add-btn');
    });

    test('switching to another list still loads it (regression: issue #19 follow-up)', async ({ page }) => {
      await page.click(`[data-action="pick-list"][data-list-id="${SHOPPING_LIST_DETAIL.id}"]`);
      await page.click('nav button:has-text("Shopping")');
      await page.selectOption('#list-selector', otherList.id);

      await expect(page.locator('#shopping-content .shop-item')).toHaveCount(1);
      await expect(page.locator('.item-text', { hasText: 'Balloons' })).toBeVisible();
      releasePosts();
    });

    test('switching to the target list refreshes it once the add finishes (regression: issue #19 follow-up)', async ({ page }) => {
      await page.click(`[data-action="pick-list"][data-list-id="${otherList.id}"]`);
      await page.click('nav button:has-text("Shopping")');
      await page.selectOption('#list-selector', otherList.id);
      await expect(page.locator('.item-text', { hasText: 'Balloons' })).toBeVisible();
      const getsBeforeRelease = otherListGets;

      releasePosts();
      await expect.poll(() => otherListGets).toBeGreaterThan(getsBeforeRelease);
    });
  });
});

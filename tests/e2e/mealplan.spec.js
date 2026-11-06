import { test, expect } from '@playwright/test';
import { mockAuthenticatedApp } from './helpers.js';
import { MEAL_PLAN_ENTRIES, RECIPE_SEARCH, RECIPE_DETAIL } from '../fixtures/data.js';

test.describe('Meal Plan', () => {
  test.beforeEach(async ({ page }) => {
    await mockAuthenticatedApp(page);
    await page.goto('/');
    // Wait for meal plan to render
    await expect(page.locator('#mp-plan-content .mp-day')).toHaveCount(8);
  });

  test('displays meal plan entries grouped by day', async ({ page }) => {
    // Today should have 2 entries (dinner + lunch from fixtures)
    const todayEntries = MEAL_PLAN_ENTRIES.filter(e => e.date === new Date().toISOString().slice(0, 10));
    expect(todayEntries).toHaveLength(2);

    // Check entries are rendered
    await expect(page.locator('.mp-entry-name', { hasText: 'Grilled Chicken' })).toBeVisible();
    await expect(page.locator('.mp-entry-name', { hasText: 'Caesar Salad' })).toBeVisible();
    await expect(page.locator('.mp-entry-name', { hasText: 'Pancakes' })).toBeVisible();
  });

  test('add recipe via search', async ({ page }) => {
    // Open add panel
    await page.click('#mp-fab');
    await expect(page.locator('#mp-add-modal')).toHaveClass(/visible/);

    // Type in search
    await page.fill('#mp-input', 'chicken');

    // Wait for search results
    await expect(page.locator('#mp-search-results')).toBeVisible();
    await expect(page.locator('#mp-search-results .item')).toHaveCount(RECIPE_SEARCH.items.length);

    // Select first result
    await page.click('#mp-search-results .item:first-child');

    // Input should be populated with the recipe name
    await expect(page.locator('#mp-input')).toHaveValue('Grilled Chicken');
  });

  test('submitting an existing recipe name without selecting it reuses the recipe (regression: #20)', async ({ page }) => {
    const recipePosts = [];
    let mealPlanBody = null;
    await page.route('**/api/recipes', (route, request) => {
      if (request.method() === 'POST') recipePosts.push(request.postDataJSON());
      route.fulfill({ json: 'new-recipe' });
    });
    await page.route('**/api/households/mealplans', (route, request) => {
      if (request.method() === 'POST') {
        mealPlanBody = request.postDataJSON();
        return route.fulfill({ json: { id: 999 } });
      }
      route.fallback();
    });

    await page.click('#mp-fab');
    await page.fill('#mp-input', 'grilled chicken');
    await expect(page.locator('#mp-search-results')).toBeVisible();
    await page.click('#mp-submit');

    await expect.poll(() => mealPlanBody).not.toBeNull();
    expect(recipePosts).toEqual([]);
    expect(mealPlanBody.recipeId).toBe(RECIPE_DETAIL.id);
  });

  test('editing the input after selecting a result discards the stale selection', async ({ page }) => {
    const recipePosts = [];
    await page.route('**/api/recipes?*', (route, request) => {
      const q = new URL(request.url()).searchParams.get('search');
      route.fulfill({ json: q === 'chicken' ? RECIPE_SEARCH : { items: [] } });
    });
    await page.route('**/api/recipes', (route, request) => {
      if (request.method() === 'POST') recipePosts.push(request.postDataJSON());
      route.fulfill({ json: RECIPE_DETAIL.slug });
    });

    await page.click('#mp-fab');
    await page.fill('#mp-input', 'chicken');
    await page.click('#mp-search-results .item:first-child');
    await expect(page.locator('#mp-input')).toHaveValue('Grilled Chicken');
    await page.fill('#mp-input', 'Tacos');
    await page.click('#mp-submit');

    await expect.poll(() => recipePosts.length).toBe(1);
    expect(recipePosts[0].name).toBe('Tacos');
  });

  test('scroll containers have constrained height within viewport (regression: #app must be flex container)', async ({ page }) => {
    const layout = await page.evaluate(() => {
      const scroll = document.querySelector('.mp-plan-scroll');
      return {
        scrollClientHeight: scroll.clientHeight,
        viewportHeight: window.innerHeight,
      };
    });
    // Scroll container must be shorter than viewport (constrained by flex layout)
    expect(layout.scrollClientHeight).toBeLessThan(layout.viewportHeight);
    expect(layout.scrollClientHeight).toBeGreaterThan(0);
  });

  test('touch scrolling works on scroll containers (regression: touch-action:pan-y required)', async ({ page, context }) => {
    const scroll = page.locator('.mp-plan-scroll');
    const box = await scroll.boundingBox();
    const cx = box.x + box.width / 2;
    const startY = box.y + box.height * 0.75;
    const endY = box.y + box.height * 0.25;

    const client = await context.newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: cx, y: startY }],
    });
    for (let i = 1; i <= 10; i++) {
      await new Promise(r => setTimeout(r, 30));
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: cx, y: startY + (endY - startY) * (i / 10) }],
      });
    }
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchEnd', touchPoints: [],
    });
    await page.waitForTimeout(300);

    const scrollTop = await scroll.evaluate(el => el.scrollTop);
    expect(scrollTop).toBeGreaterThan(0);
  });

  test('delete meal plan entry', async ({ page }) => {
    let deleteUrl = null;
    await page.route('**/api/households/mealplans/*', (route, request) => {
      if (request.method() === 'DELETE') {
        deleteUrl = request.url();
        return route.fulfill({ status: 200, json: {} });
      }
      route.fallback();
    });

    // Click delete on first entry
    const deleteBtn = page.locator(`[data-action="delete-entry"][data-entry-id="${MEAL_PLAN_ENTRIES[0].id}"]`);
    await deleteBtn.click();

    // Verify DELETE was called with correct entry ID
    expect(deleteUrl).toContain(`/mealplans/${MEAL_PLAN_ENTRIES[0].id}`);
  });
});

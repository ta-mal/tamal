import { expect, test } from '@playwright/test';

/**
 * #1207: an engine without CSS `:has()` gets a Spanish "update the tablet" screen, not a broken
 * layout; a capable engine starts the app as before. The old engine is faked by wrapping
 * `CSS.supports` before the page's own code runs.
 */
test.describe('start-up check of the browser engine (#1207)', () => {
  test('an engine without :has() shows how to update it', async ({ page }) => {
    await page.addInitScript(() => {
      const real = CSS.supports.bind(CSS);
      CSS.supports = (...args: [string] | [string, string]) =>
        args[0].includes(':has(') ? false : real(...(args as [string]));
    });
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Hay que actualizar esta tablet' }),
    ).toBeVisible();
    await expect(page.getByText('Android System WebView')).toBeVisible();
    await expect(page.getByRole('button')).toHaveCount(0);
  });

  test('a capable engine starts the app', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Hay que actualizar esta tablet' })).toHaveCount(
      0,
    );
    await expect(page.locator('#root')).not.toBeEmpty();
  });
});

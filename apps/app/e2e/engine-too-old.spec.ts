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

  test('an old iPad gets the Settings steps, not the Android ones (#1209)', async ({ browser }) => {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (iPad; CPU OS 15_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1',
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const real = CSS.supports.bind(CSS);
      CSS.supports = (...args: [string] | [string, string]) =>
        args[0].includes(':has(') ? false : real(...(args as [string]));
    });
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Hay que actualizar esta tablet' }),
    ).toBeVisible();
    await expect(page.getByText('Actualización de software')).toBeVisible();
    await expect(page.getByText('iPadOS 16')).toBeVisible();
    await expect(page.getByText('Android System WebView')).toHaveCount(0);
    await expect(page.getByText('Google Play')).toHaveCount(0);
    await context.close();
  });

  test('a capable engine starts the app', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Hay que actualizar esta tablet' })).toHaveCount(
      0,
    );
    await expect(page.locator('#root')).not.toBeEmpty();
  });
});

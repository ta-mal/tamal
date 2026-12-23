import { expect, test } from '@playwright/test';
import { enter, pairByLink, typePin } from './helpers';

test.describe('the wrong-PIN wait (#627)', () => {
  test('a second tab that read the count before the wait cannot go around it', async ({
    page,
    context,
  }) => {
    await pairByLink(page);
    // Tab B opens the lock screen and picks Ana while she still has all her tries.
    const other = await context.newPage();
    await other.goto('/');
    await other.getByRole('button', { name: /^Ana / }).click();
    await expect(other.getByText('Hola, Ana. Escribe tu PIN.')).toBeVisible();

    // Tab A burns Ana's five tries.
    await enter(page, 'Ana', '0000', { lands: false });
    for (let i = 0; i < 4; i += 1) await typePin(page, '0000');
    await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();

    // Tab B, with its old count, types Ana's right PIN: it is not tested, the wait shows.
    await typePin(other, '3333');
    await expect(other.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
    await expect(other.getByRole('heading', { name: 'Hola, Ana' })).toHaveCount(0);
  });

  test('moving the date forward does not end the wait', async ({ page }) => {
    await pairByLink(page);
    await enter(page, 'Ana', '0000', { lands: false });
    for (let i = 0; i < 4; i += 1) await typePin(page, '0000');
    await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
    // Only the date moves, as when someone sets the tablet's clock: the page's steady counter
    // does not. (Playwright's own clock would reset that counter too, so it is not used.)
    await page.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 3_600_000;
    });
    // The screen looks at the clock twice a second: give it time to notice the new date.
    await page.waitForTimeout(1500);
    await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
  });
});

import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { enter, pairByLink } from './helpers';

/**
 * The POS floor (#164), against the mock API: tables by area with their state, read from the
 * database on the tablet, and a table's order card. The demo has open order B-0017 on table 4.
 */

async function openFloor(page: Page): Promise<void> {
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
}

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });

test.describe('the floor on the tablet (#164)', () => {
  test('shows the areas, their tables and the state of each', async ({ page }) => {
    await openFloor(page);
    const areas = page.getByRole('group', { name: 'Áreas' });
    await expect(areas.getByRole('button', { name: /^Salón/ })).toBeVisible();
    await expect(areas.getByRole('button', { name: /^Terraza/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Salón', level: 3 })).toBeVisible();
    await expect(table(page, 'T1')).toContainText('Libre');
    await expect(table(page, '4')).not.toContainText('Libre');
    await expect(table(page, '4')).toContainText('$600.00');
  });

  test('filters by area', async ({ page }) => {
    await openFloor(page);
    await page
      .getByRole('group', { name: 'Áreas' })
      .getByRole('button', { name: /^Terraza/ })
      .click();
    await expect(table(page, 'T1')).toBeVisible();
    await expect(table(page, '4')).toHaveCount(0);
  });

  test('opens the order card of a taken table, and a free table straight on its menu (#1134)', async ({
    page,
  }) => {
    await openFloor(page);
    await table(page, '4').click();
    const sheet = page.getByRole('dialog', { name: 'Mesa 4' });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('B-0017');
    await expect(sheet).toContainText('Por cobrar');
    await sheet.getByRole('button', { name: 'Cerrar' }).click();
    await expect(sheet).toBeHidden();

    await table(page, 'T1').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Mesa T1' })).toBeVisible();
    await expect(page.getByRole('group', { name: '¿Cuántas personas?' })).toBeVisible();
  });

  test('is the same with no network after a restart', async ({ page }) => {
    await openFloor(page);
    await expect(table(page, '4')).toContainText('$600.00');
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Ana', '3333');
    await expect(table(page, '4')).toContainText('$600.00');
    await expect(table(page, 'T1')).toContainText('Libre');
    await table(page, '4').click();
    await expect(page.getByRole('dialog', { name: 'Mesa 4' })).toContainText('B-0017');
  });

  test('has nothing for a screen-reader audit to flag, with its card open', async ({ page }) => {
    // No animation: contrast is measured on the final colours, not halfway through the sheet's
    // 220 ms fade-in (the faded text read 4.21:1; at rest it is 5.1:1).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openFloor(page);
    await table(page, '4').click();
    await expect(page.getByRole('dialog', { name: 'Mesa 4' })).toBeVisible();
    const found = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(found.violations).toEqual([]);
  });
});

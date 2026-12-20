import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink } from './helpers';

/**
 * #1144 slice 3 on a phone: a table with a payment strip above the menu (a part of the bill paid)
 * keeps the menu most of the screen, the bar's Cobrar in view and nothing to scroll to, and the
 * payments strip is one compact row. `TAMAL_SHOTS=<folder>` also takes pictures.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

/** A table of its own with one $35.00 dish, in the cashier's hands (Beto). */
async function seat(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Agua');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu(page)
    .getByRole('button', { name: new RegExp(name) })
    .click();
  await expect(page.getByTestId('order-total')).toHaveText('$35.00');
}

for (const size of [
  { width: 390, height: 844 },
  { width: 390, height: 667 },
  { width: 360, height: 640 },
]) {
  const tag = `${String(size.width)}x${String(size.height)}`;
  test(`a part paid: the menu keeps the screen, Cobrar is in view and nothing scrolls at ${tag}`, async ({
    page,
  }) => {
    await seat(page, size);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Monto a cobrar').fill('10');
    await pay.getByLabel('Recibido').fill('10');
    await pay.getByRole('button', { name: 'Cobrar $10.00' }).click();
    await expect(page.getByTestId('pay-left')).toBeVisible();
    await page.getByRole('button', { name: 'Listo' }).click();
    const strip = page.getByRole('region', { name: 'Cobros de la cuenta' });
    await expect(strip).toBeVisible();
    await shot(page, '10-paid-part');

    // The ticket is a bar over the menu, so a short phone keeps the foot in view without the
    // panel scrolling, and the strip above the menu is one row.
    const scrolled = await page.evaluate(() => {
      const panel = document.querySelector('.panel');
      return (panel?.scrollHeight ?? 0) - (panel?.clientHeight ?? 0);
    });
    expect(scrolled).toBeLessThanOrEqual(1);
    await expect(page.getByRole('button', { name: /^Cobrar/ })).toBeInViewport({ ratio: 1 });
    const box = await strip.boundingBox();
    expect(box?.height ?? 999).toBeLessThanOrEqual(64);
    const menuBox = await menu(page).boundingBox();
    expect(menuBox?.height ?? 0).toBeGreaterThanOrEqual(size.height >= 800 ? 280 : 160);
    // The category tabs show whole above the dishes, not a sliver.
    const tabs = await menu(page).locator('.pos-cats .pos-chip').first().boundingBox();
    expect(tabs?.height ?? 0).toBeGreaterThanOrEqual(40);
  });
}

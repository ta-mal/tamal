import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * D11 (design 5.3): while a kitchen or bar ticket is at the printer the Enviar button names the
 * station, "Imprimiendo en Cocina…", then "Imprimiendo en Barra…". The printer answers after a
 * second and a half, so each frame lasts. Checked on a phone and on two tablets.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

async function setUp(page: Page): Promise<{ label: string; names: string[] }> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ ok: true });
          }, 1500);
        }),
    };
  });
  const label = await giveOwnTable(page);
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const bar = list.find((s) => s.name === 'Barra');
  if (category === undefined || kitchen === undefined || bar === undefined) {
    throw new Error('The demo has no Cocina and Barra stations.');
  }
  const stamp = Math.random().toString(36).slice(2, 7);
  const names = [`Taco${stamp}`, `Agua${stamp}`];
  for (const [name, station] of [
    [names[0], kitchen.id],
    [names[1], bar.id],
  ] as const) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: category.id, price: 3500, station_id: station },
    });
    expect(made.ok()).toBe(true);
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return { label, names };
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;
  test(`Enviar names the station whose ticket is at the printer at ${tag}`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize(size);
    const { names } = await setUp(page);
    for (const name of names) {
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    }
    const send = ticket(page).getByRole('button', { name: /^Enviar/ });
    await expect(send).toContainText(`(${String(names.length)})`, { timeout: 30_000 });
    await send.click();
    const printing = ticket(page).getByRole('button', { name: /^Imprimiendo en / });
    await expect(printing).toHaveText('Imprimiendo en Cocina…', { timeout: 30_000 });
    await expect(printing).toBeDisabled();
    await expect(printing).toHaveText('Imprimiendo en Barra…', { timeout: 30_000 });
  });
}

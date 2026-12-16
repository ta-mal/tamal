import { expect, type Page } from '@playwright/test';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  pairByLink,
  typePin,
} from './helpers';
import { test } from './scoped';

/**
 * The tablet takes the staff list again every 5 minutes. A manager's PIN half typed in the void
 * sheet must survive that (#727): the same list is not a new list. The clock is the page's own
 * (`page.clock`), so no test waits 5 minutes. Own table and own dish, sales kept on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });

async function makeDish(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
  const name = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return name;
}

test('a staff refresh while a manager types the void PIN keeps the digits typed', async ({
  page,
}) => {
  const tableLabel = await giveOwnTable(page);
  const name = await makeDish(page);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await page.clock.install();
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${tableLabel}$`) }),
    })
    .click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu.getByRole('button', { name: new RegExp(name) }).click();
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  // Under the 3 minutes of idle lock; every tap below starts that count again.
  await page.clock.fastForward('02:30');
  await ticket(page)
    .getByRole('button', { name: `Anular ${name}` })
    .click();
  await sheet(page).getByRole('radio', { name: 'Se acabó' }).click();
  await sheet(page).getByRole('radio', { name: 'No, no se preparó' }).click();
  await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '111');
  await expect(sheet(page).getByRole('img', { name: '3 de 4 dígitos' })).toBeVisible();

  // The 5 minutes of the staff refresh come due here.
  const refreshed = page.waitForResponse((r) => r.url().includes('/v1/pos/snapshot') && r.ok());
  await page.clock.fastForward('02:45');
  await refreshed;
  // The page handles the answer on its own turn: let it, then look.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
  await expect(sheet(page).getByRole('img', { name: '3 de 4 dígitos' })).toBeVisible();

  await typePin(page, '1');
  await expect(sheet(page)).toHaveCount(0);
  await expect(ticket(page).locator('.is-voided')).toContainText(name);
});

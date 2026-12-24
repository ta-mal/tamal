import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish, typePin } from './helpers';
import { voidedRows } from './ticket-helpers';

/**
 * #1302: voiding one dish of a line of two. The sheet says "2 × name" and asks how many, the
 * first chip (1) is chosen, and the other dish stays on the check with the right total. Each test
 * makes its own dish and its own table and keeps what it sells on its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });

async function makeDish(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
  const name = unique('Gringa');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 8500, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return name;
}

/** Two of one dish on a table of this test's own, sent, as Ana the waiter. */
async function sentTwo(page: Page): Promise<string> {
  const table = await giveOwnTable(page);
  const name = await makeDish(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
  // After Enviar the tablet either stays on the order or goes to Mesas with a way back.
  const back = page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' });
  await back.or(ticket(page).getByText('Todo enviado')).first().waitFor();
  if (await back.isVisible()) await back.click();
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  return name;
}

async function answer(page: Page): Promise<void> {
  await sheet(page).getByRole('radio', { name: 'Se acabó' }).click();
  await sheet(page).getByRole('radio', { name: 'No, no se preparó' }).click();
}

for (const size of [
  { name: 'tablet', width: 1024, height: 768 },
  { name: 'wide tablet', width: 1280, height: 800 },
]) {
  test.describe(`voiding one of a line of two, ${size.name} (#1302)`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test('the sheet names 2 ×, 1 is chosen: one dish is voided and the other stays owed', async ({
      page,
    }) => {
      const name = await sentTwo(page);
      await ticket(page)
        .getByRole('button', { name: `Anular ${name}` })
        .click();
      await expect(sheet(page)).toHaveAttribute('aria-labelledby', /.+/);
      await expect(page.getByRole('dialog', { name: `Anular 2 × ${name}` })).toBeVisible();
      await expect(sheet(page).getByRole('radio', { name: '1', exact: true })).toBeChecked();
      await expect(sheet(page).getByRole('radio', { name: 'Todos (2)' })).not.toBeChecked();
      await answer(page);
      await typePin(page, '1111');
      await expect(sheet(page)).toHaveCount(0);
      // One voided, crossed out as "1 ×", and one still on the check: $85.00 owed, not $0.
      const voided = await voidedRows(page);
      await expect(voided).toHaveCount(1);
      await expect(voided).toContainText('1');
      await expect(voided).toContainText('$85.00');
      await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: `Anular ${name}` })).toBeVisible();
      await expect(ticket(page)).toContainText('$85.00');
      await expect(ticket(page)).not.toContainText('$170.00');
    });

    test('"Todos (2)" voids both, as before', async ({ page }) => {
      const name = await sentTwo(page);
      await ticket(page)
        .getByRole('button', { name: `Anular ${name}` })
        .click();
      await sheet(page).getByRole('radio', { name: 'Todos (2)' }).click();
      await answer(page);
      await typePin(page, '1111');
      await expect(sheet(page)).toHaveCount(0);
      await expect(await voidedRows(page)).toContainText('$170.00');
      await expect(ticket(page).getByRole('button', { name: `Anular ${name}` })).toHaveCount(0);
    });
  });
}

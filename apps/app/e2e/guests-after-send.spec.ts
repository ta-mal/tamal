import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-2172 (proposed, recommended default, waiter loop r135): after the first Enviar the chips
 * fold into the title ("Mesa 2 · 4 pers."), and the count could never be changed. Now the title
 * reopens the count as a sheet (2 taps), and a table with no count shows a dashed "+ Personas".
 * Against the shared mock: each test has its own table, dish and device.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** A tablet on its own table with one dish sent; `guests` is tapped before the send, or not. */
async function sentTable(page: Page, guests: number | null, reopen = true): Promise<string> {
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await tile(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  if (guests !== null) {
    await page.getByRole('button', { name: `${guests} personas` }).click();
    await expect(page.getByRole('button', { name: `${guests} personas` })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  // Enviar goes back to Mesas: the table says it is in the kitchen; open it again.
  await expect(tile(page, label)).toContainText('En cocina');
  if (reopen) {
    await tile(page, label).click();
    await orderOpened(page);
  }
  return label;
}

test('after the first Enviar, the title reopens the count: 4 becomes 6 in 2 taps (TM-2172)', async ({
  page,
}) => {
  const label = await sentTable(page, 4);
  const title = page.getByRole('heading', { name: `Mesa ${label} · 4 pers.` });
  await expect(title).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Personas' })).toHaveCount(0);
  await title.getByRole('button').click();
  const sheet = page.getByRole('dialog', { name: 'Personas', exact: true });
  await expect(sheet.getByRole('button', { name: '4 personas' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await sheet.getByRole('button', { name: '6 personas' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `Mesa ${label} · 6 pers.` })).toBeVisible();
});

test('a table with no count shows a dashed "+ Personas" that sets it (TM-2172)', async ({
  page,
}) => {
  const label = await sentTable(page, null);
  await expect(page.getByRole('heading', { name: `Mesa ${label}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: '+ Personas' }).click();
  await page
    .getByRole('dialog', { name: 'Personas', exact: true })
    .getByRole('button', { name: '3 personas' })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label} · 3 pers.` })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Personas' })).toHaveCount(0);
});

test('the table\'s actions on Mesas offer "Personas" (TM-2172)', async ({ page }) => {
  const label = await sentTable(page, 2, false);
  await expect(tile(page, label)).toContainText('2 pers.');
  await page.getByRole('button', { name: `Acciones de Mesa ${label}` }).click();
  await page.getByRole('button', { name: 'Personas', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Personas', exact: true })
    .getByRole('button', { name: '5 personas' })
    .click();
  await expect(tile(page, label)).toContainText('5 pers.');
});

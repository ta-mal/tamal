import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * A table of a test's own (#775). The mock is shared and never reset: an order that reaches it
 * stays there. Here one tablet lets its sale reach the mock, and a second tablet, with its own
 * table, still opens an order of its own, while the first tablet's table is on no one else's floor.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
}

async function sellOn(page: Page, label: string, dish: string): Promise<void> {
  await table(page, label).click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await menu.getByRole('button', { name: new RegExp(dish) }).click();
  await expect(page.getByTestId('order-total')).toHaveText('$35.00');
}

test('an order that reaches the mock takes only its own tablet’s table', async ({
  page,
  browser,
  baseURL,
}) => {
  const dish = unique('Gordita');
  await makeDish(page, dish);

  // Tablet A lets its sale reach the mock, where it stays for the rest of the run.
  const first = await giveOwnTable(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await sellOn(page, first, dish);
  const sold: { id: string | null } = { id: null };
  // TODO: #787 this poll reads only the first 200 open orders of the mock (same in order, void)
  await expect
    .poll(
      async () => {
        const list = await page.request.get('/v1/orders?status=open&limit=200', {
          headers: OWNER,
        });
        const { items } = (await list.json()) as { items: { id: string }[] };
        const lines = await Promise.all(
          items.map(async ({ id }) => {
            const body = (await (
              await page.request.get(`/v1/orders/${id}`, { headers: OWNER })
            ).json()) as {
              lines?: { name: string }[];
            };
            return (body.lines ?? []).some((l) => l.name === dish) ? id : null;
          }),
        );
        sold.id = lines.find((id) => id !== null) ?? null;
        return sold.id !== null;
      },
      { timeout: 30_000, intervals: [1000] },
    )
    .toBe(true);

  // Tablet B has a table of its own, free. It downloads A's order, which sits on a table B's
  // floor does not have, so it shows under "Sin mesa" and takes none of B's tables.
  const context = await browser.newContext({
    locale: 'es-MX',
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  try {
    const other = await context.newPage();
    const second = await giveOwnTable(other);
    expect(second).not.toBe(first);
    await keepSalesOnTablet(other);
    await pairByLink(other);
    await enter(other, 'Ana', '3333');
    await expect(table(other, second)).toContainText('Libre');
    await expect(table(other, first)).toHaveCount(0);
    await expect(
      other.getByRole('region', { name: 'Sin mesa' }).locator(`[data-order-id="${sold.id ?? ''}"]`),
    ).toHaveCount(1);
    await sellOn(other, second, dish);
  } finally {
    await context.close();
  }
});

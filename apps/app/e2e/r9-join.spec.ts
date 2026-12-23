import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';
import { shot } from './r7-helpers';
import { payPart, split } from './ticket-helpers';

/**
 * #1432 items 4 and 5: the join sheet lists the account with what is left to collect (not its
 * whole total) and, with one other open account, has it chosen already: "Mover o unir", "Unir
 * cuentas", "Unir con Mesa X" are 3 taps, as moving is. After the join the paid and due rows keep
 * a gap above "Enviar". Each test has tables and dishes of its own (the mock is shared).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZES = [
  { name: 'tablet-1280x800', width: 1280, height: 800 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
] as const;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  return name;
}

async function sell(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(ticket(page).locator('.pos-tline')).not.toHaveCount(0);
}

for (const size of SIZES) {
  test(`${size.name}: the join lists what is left, has the only account chosen, and keeps a gap (#1432)`, async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize(size);
    const [paidTable, otherTable] = [await giveOwnTable(page), await giveOwnTable(page)];
    const dish = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    // A cashier: the first account is split in two and one part is paid.
    await enter(page, 'Beto', '2222');
    await sell(page, paidTable, dish);
    await split(page, 2);
    await payPart(page);
    const done = page.getByRole('dialog').getByRole('button', { name: 'Listo' });
    if (await done.isVisible()) await done.click();
    await leaveOrder(page);
    await sell(page, otherTable, dish);

    await page.getByRole('button', { name: 'Mover o unir' }).click(); // tap 1
    const sheet = page.getByRole('dialog', { name: /^Mesa / });
    await sheet.getByRole('button', { name: 'Unir cuentas' }).click(); // tap 2
    // The list says what is left to collect ($20.00 of the $40.00), not the whole bill. The mock
    // is shared, so other tests' open accounts may be listed: the one alone is chosen already
    // (unit test), here the chip is picked when it is not.
    const chip = sheet.locator('[data-order-id]', { hasText: paidTable });
    await expect(chip).toHaveCount(1);
    await expect(chip).toContainText('$20.00');
    await expect(chip).not.toContainText('$40.00');
    const confirm = sheet.getByRole('button', { name: `Unir con Mesa ${paidTable}` });
    if (!(await confirm.isVisible())) await chip.click();
    await expect(confirm).toBeEnabled();
    await shot(page, 'r9-join-sheet');
    await confirm.click(); // tap 3
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${paidTable}` })).toBeVisible();

    // What was paid and what is due keep a gap above "Enviar".
    const paid = page.getByTestId('order-paid');
    await expect(paid).toBeVisible();
    const send = ticket(page).getByRole('button', { name: /^Enviar/ });
    await expect(send).toBeVisible();
    await shot(page, 'r9-join-after');
    const [p, s] = await Promise.all([
      page.locator('.pos-ticket-totals .pos-paid-lines').boundingBox(),
      send.boundingBox(),
    ]);
    expect(
      (s?.y ?? 0) - ((p?.y ?? 0) + (p?.height ?? 0)),
      'the due row does not touch Enviar',
    ).toBeGreaterThanOrEqual(4);
  });
}

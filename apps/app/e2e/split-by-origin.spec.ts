import { expect, type Page, test } from './base';
import {
  closeSheet,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { shot } from './ticket-helpers';

/**
 * #1621 (waiter loop r14): two tables join for a birthday and one leaves early. After the join
 * each dish says which table it came from ("De Mesa 4"), and Dividir cuenta's "Por mesa de
 * origen" splits the bill by table in 2 taps (Dividir cuenta, Por mesa de origen): the checks
 * read "Mesa 4" and "Mesa 5", each with its own dishes. Each test has tables and dishes of its
 * own (the mock is shared) and takes its dishes off the menu at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `Gringa ${Math.random().toString(36).slice(2, 7)}`;
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

async function sell(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(ticket(page).locator('.pos-tline', { hasText: dish })).toHaveCount(1);
}

/** The open table joins Mesa `stays` (its dishes are not sent yet: no manager's PIN). */
async function joinInto(page: Page, stays: string): Promise<void> {
  await page.getByRole('button', { name: 'Mover o unir' }).click();
  const join = page.getByRole('dialog', { name: /^Mesa / });
  await join.getByRole('button', { name: 'Unir cuentas' }).click();
  const chip = join.locator('[data-order-id]', { hasText: stays });
  await expect(chip).toHaveCount(1);
  const confirm = join.getByRole('button', { name: `Unir con Mesa ${stays}` });
  if (!(await confirm.isVisible())) await chip.click();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(join).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `Mesa ${stays}` })).toBeVisible();
}

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});

test('after a join each dish says its table, and Por mesa de origen splits by table in 2 taps (#1621)', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const [stays, leaves] = [await giveOwnTable(page), await giveOwnTable(page)];
  const [ours, theirs] = [await makeDish(page, 6500), await makeDish(page, 4000)];
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await sell(page, stays, ours);
  await leaveOrder(page);
  await sell(page, leaves, theirs);
  await joinInto(page, stays);

  // Each dish says which table it came from.
  const row = (dish: string) => ticket(page).locator('.pos-tline', { hasText: dish });
  await expect(row(ours).getByTestId('line-origin')).toHaveText(`De Mesa ${stays}`);
  await expect(row(theirs).getByTestId('line-origin')).toHaveText(`De Mesa ${leaves}`);
  await shot(page, 'origin-joined');

  // Dividir cuenta (tap 1), Por mesa de origen (tap 2): split, the sheet closes by itself.
  const divide = page.getByRole('button', { name: 'Dividir cuenta' });
  await expect(divide).toBeEnabled();
  await divide.click(); // tap 1
  const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
  const byOrigin = sheet.getByRole('button', { name: /^Por mesa de origen/ });
  await expect(byOrigin).toContainText(`Mesa ${stays} · Mesa ${leaves}`);
  await expect(byOrigin).toHaveAttribute('aria-pressed', 'false');
  await shot(page, 'origin-split-sheet');
  await byOrigin.click(); // tap 2
  await expect(sheet).toHaveCount(0);

  // The checks are named by table, each with its own dishes' total.
  const strip = page.locator('.pos-checks');
  await expect(strip).toContainText(`Mesa ${stays}`);
  await expect(strip).toContainText(`Mesa ${leaves}`);
  await expect(strip).toContainText('$65.00');
  await expect(strip).toContainText('$40.00');
  // Cobrar names the table whose check it opens on.
  await expect(page.locator('.pos-pay-part')).toHaveText(`Mesa ${stays}`);
  await shot(page, 'origin-split-done');

  // Opened again, the split shows each dish under its table and the chip lit.
  await page.getByRole('button', { name: 'Cambiar división' }).click();
  await expect(sheet.getByTestId('split-origin')).toHaveText([
    `De Mesa ${stays}`,
    `De Mesa ${leaves}`,
  ]);
  await expect(byOrigin).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'origin-split-rows');
  await closeSheet(sheet);
});

test('a dish asked for after the join is shared by both tables in equal parts, still 2 taps (#1625)', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const [stays, leaves] = [await giveOwnTable(page), await giveOwnTable(page)];
  const [ours, theirs, after] = [
    await makeDish(page, 6500),
    await makeDish(page, 4000),
    await makeDish(page, 1001),
  ];
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await sell(page, stays, ours);
  await leaveOrder(page);
  await sell(page, leaves, theirs);
  await joinInto(page, stays);

  // A botana ($10.01) asked for after the join reads "Compartido".
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(after);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(after) }));
  const row = ticket(page).locator('.pos-tline', { hasText: after });
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('line-origin')).toHaveText('Compartido');

  // Dividir cuenta (tap 1), Por mesa de origen (tap 2): the chip says the botana is shared.
  const divide = page.getByRole('button', { name: 'Dividir cuenta' });
  await expect(divide).toBeEnabled();
  await divide.click(); // tap 1
  const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
  const byOrigin = sheet.getByRole('button', { name: /^Por mesa de origen/ });
  await expect(byOrigin).toContainText(
    `Mesa ${stays} · Mesa ${leaves} · lo compartido se divide entre las mesas`,
  );
  await expect(byOrigin).toHaveAttribute('aria-pressed', 'false');
  await shot(page, 'origin-shared-sheet');
  await byOrigin.click(); // tap 2
  await expect(sheet).toHaveCount(0);

  // Each table pays its own dishes and half the botana: $65.00 + $5.01, $40.00 + $5.00.
  const strip = page.locator('.pos-checks');
  await expect(strip).toContainText(`Mesa ${stays}`);
  await expect(strip).toContainText(`Mesa ${leaves}`);
  await expect(strip).toContainText('$70.01');
  await expect(strip).toContainText('$45.00');
  await expect(page.locator('.pos-pay-part')).toHaveText(`Mesa ${stays}`);
  await shot(page, 'origin-shared-done');

  // Opened again: the botana reads "½ en cada cuenta" and the chip is lit.
  await page.getByRole('button', { name: 'Cambiar división' }).click();
  await expect(byOrigin).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.locator('.pos-split-shared')).toHaveText(['½ en cada cuenta']);
  await closeSheet(sheet);
});

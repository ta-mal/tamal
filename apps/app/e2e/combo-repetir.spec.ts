import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1905 (waiter loop r70; proposed, recommended default): "Paquete 2 tacos + agua", the guest
 * says "dos de pastor y una horchata". In "elige 2" a second tap on Pastor takes it twice (its
 * mark reads "2", the other tacos wait, a "−" takes one off): the dish, Pastor, Pastor,
 * Horchata = 4 taps, the last required choice adds it. Pastor's $5.00 extra is charged twice
 * ($99.00 + 2 x $5.00 = $109.00) and Cocina reads "2 Pastor". Against the shared mock: its own
 * table, its sales kept on the tablet, and the dish and groups it made archived after. The
 * rules are pinned by `modifiers.repeat.test.ts`, `kitchenRepeat.test.ts` and the shared vector
 * `modifiers_repeated` (vectors/totals.json).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const madeItems: string[] = [];
const madeGroups: string[] = [];

async function post(page: Page, path: string, data: unknown): Promise<string> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return ((await answer.json()) as { id: string }).id;
}

/** The combo of round 70: Tacos del paquete (elige 2) and Agua del paquete (elige 1), $99.00. */
async function makeCombo(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu is missing.');
  const group = async (label: string, count: number, options: [string, number][]) => {
    const id = await post(page, '/menu/modifier-groups', {
      name: unique(label),
      min_select: count,
      max_select: count,
      options: options.map(([option, delta]) => ({ name: option, price_delta: delta })),
    });
    madeGroups.push(id);
    return id;
  };
  const tacos = await group('Tacos del paquete', 2, [
    ['Pastor', 500],
    ['Bistec', 0],
    ['Suadero', 0],
  ]);
  const agua = await group('Agua del paquete', 1, [
    ['Horchata', 0],
    ['Jamaica', 0],
  ]);
  madeItems.push(
    await post(page, '/menu/items', {
      name,
      category_id: first.id,
      price: 9900,
      modifier_group_ids: [tacos, agua],
    }),
  );
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

test.describe('the same option twice in a combo’s "elige 2" (#1905)', () => {
  test.afterEach(async ({ page }) => {
    for (const id of madeItems.splice(0)) {
      await page.request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
    for (const id of madeGroups.splice(0)) {
      await page.request
        .patch(`/v1/menu/modifier-groups/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('Pastor twice and a Horchata in 4 taps, $109.00, and Cocina reads "2 Pastor"', async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const combo = unique('Paquete 2 tacos');
    await makeCombo(page, combo);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    await tile(page, label).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(combo);
    const pedido = page.getByRole('region', { name: 'Pedido', exact: true });
    let taps = 0;
    await tapDish(menu(page).getByRole('button', { name: new RegExp(combo) }));
    taps += 1;
    const sheet = page.getByRole('dialog', { name: combo });
    await expect(sheet).toBeVisible();
    const pastor = sheet.getByRole('checkbox', { name: /Pastor/ });
    await pastor.click();
    taps += 1;
    await expect(pastor).toBeChecked();
    await pastor.click();
    taps += 1;
    // Taken twice: the mark reads 2, the group is full, and the "−" is there to take one off.
    await expect(pastor).toBeChecked();
    await expect(
      sheet.locator('.pos-opt', { hasText: 'Pastor' }).locator('.pos-opt-count'),
    ).toHaveText('2');
    await expect(sheet.getByRole('checkbox', { name: /Bistec/ })).toBeDisabled();
    const oneLess = sheet.getByRole('button', { name: 'Uno menos de Pastor' });
    await expect(oneLess).toBeVisible();
    // A check, not the waiter's path: "−" takes one Pastor off, a tap puts it back.
    await oneLess.click();
    await expect(sheet.locator('.pos-opt-count')).toHaveCount(0);
    await expect(sheet.getByRole('checkbox', { name: /Bistec/ })).toBeEnabled();
    await pastor.click();
    await expect(sheet.locator('.pos-opt-count')).toHaveText('2');
    // The last required choice adds the dish.
    await sheet.getByRole('radio', { name: /Horchata/ }).click();
    taps += 1;
    await expect(sheet).toBeHidden();
    expect(taps).toBe(4);
    // What the two Pastor add to the combo, not one's price.
    await expect(pedido).toContainText('2 × Pastor +$10.00');
    await expect(pedido).toContainText('Horchata');
    await expect(pedido).toContainText('$109.00');

    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const ticket = page.getByTestId('cocina-ticket').filter({ hasText: combo });
    await expect(ticket).toHaveCount(1);
    await expect(ticket.locator('.cocina-mod', { hasText: 'Pastor' })).toHaveText('+ 2 Pastor');
    await expect(ticket.locator('.cocina-mod', { hasText: 'Horchata' })).toHaveText('+ Horchata');
  });
});

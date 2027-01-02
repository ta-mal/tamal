import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';
import { listOrderIds } from './server-orders';

/**
 * The order screen (#165), against the mock API: a free table's order is opened by its first
 * dish, dishes with options ask for them, the ticket's total is the order's, and everything is
 * saved on the tablet. The mock is shared by every browser's tests, so the dishes made here
 * have names no other run uses, each test pairs a tablet with its own empty database, and
 * what a test sells stays on its tablet (`keepSalesOnTablet`) but in the one test that checks
 * the push; every test sells on a table of its own (`giveOwnTable`, #775).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Dishes {
  water: string;
  taco: string;
  soldOut: string;
}

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

/** A plain dish ($35.00), a taco that asks for a tortilla ($40.00, harina +$5.00), a sold-out one. */
async function makeDishes(page: Page): Promise<Dishes> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const names = { water: unique('Agua'), taco: unique('Taco'), soldOut: unique('Pozole') };
  const group = await post(page, '/menu/modifier-groups', {
    name: unique('Tortilla'),
    min_select: 1,
    max_select: 1,
    options: [
      { name: 'Maíz', price_delta: 0 },
      { name: 'Harina', price_delta: 500 },
    ],
  });
  const dish = (name: string, price: number, groups: string[] = []) =>
    post(page, '/menu/items', {
      name,
      category_id: first.id,
      price,
      modifier_group_ids: groups,
    });
  await dish(names.water, 3500);
  await dish(names.taco, 4000, [group.id]);
  const out = await dish(names.soldOut, 9000);
  const patched = await page.request.patch(`/v1/menu/items/${out.id}`, {
    headers: OWNER,
    data: { is_available: false },
  });
  expect(patched.ok()).toBe(true);
  return names;
}

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const total = (page: Page) => page.getByTestId('order-total');

/**
 * The tablet on the floor, then the order screen of a table of its own (`giveOwnTable`, #775).
 * `push` lets what it sells reach the shared mock, where it takes that table for the rest of
 * the run: no other test has it.
 */
async function startOrder(page: Page, push = false): Promise<Dishes & { label: string }> {
  const label = await giveOwnTable(page);
  const dishes = await makeDishes(page);
  if (!push) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await table(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return { ...dishes, label };
}

/** A dish's button, found by the search so it does not matter which category it is in. */
async function dish(page: Page, name: string): Promise<Locator> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  const button = menu(page).getByRole('button', { name: new RegExp(name) });
  await expect(button).toBeVisible();
  return button;
}

interface ServerLine {
  name: string;
  qty: string;
  superseded_by?: string | null;
  void?: unknown;
}

/** The quantity of `name` in each of the server's open orders that has it (back office read). */
async function serverQuantities(page: Page, name: string): Promise<number[]> {
  const found: number[] = [];
  for (const id of await listOrderIds(page.request, OWNER, 'status=open')) {
    const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
    const { lines } = (await answer.json()) as { lines?: ServerLine[] };
    const live = (lines ?? []).filter(
      (line) => line.name === name && line.superseded_by == null && line.void == null,
    );
    if (live.length > 0) found.push(live.reduce((sum, line) => sum + Number(line.qty), 0));
  }
  return found;
}

test.describe('orders with no table (#164)', () => {
  for (const [button, title] of [
    ['Para llevar', 'Para llevar'],
    ['Venta rápida', 'Venta rápida'],
  ] as const) {
    test(`${button}: opens with the first dish, shows under "Sin mesa" and takes no table`, async ({
      page,
    }) => {
      const { water } = await makeDishes(page).then(async (dishes) => {
        await keepSalesOnTablet(page);
        await pairByLink(page);
        await enter(page, 'Ana', '3333');
        return dishes;
      });
      await expect(table(page, 'T1')).toBeVisible();
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: button })
        .click();
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      await expect(ticket(page)).toContainText('El pedido está vacío');
      await tapDish(await dish(page, water));
      await expect(total(page)).toHaveText('$35.00');
      // This order's own folio: other tests' orders on the floor do not matter.
      const folio = (await page.locator('.pos-folio').first().textContent()) ?? '';
      expect(folio).not.toBe('');
      await leaveOrder(page);
      const mine = page
        .getByRole('region', { name: 'Sin mesa' })
        .locator('[data-order-id]', { has: page.locator('.pos-folio', { hasText: folio }) });
      await expect(mine).toHaveCount(1);
      await expect(mine).toContainText(title);
      await expect(mine).toContainText('$35.00');
    });
  }
});

test.describe('the order screen (#165)', () => {
  test('a table opened and left stays free until the first dish', async ({ page }) => {
    const { label } = await startOrder(page);
    await expect(ticket(page)).toContainText('El pedido está vacío');
    await expect(total(page)).toHaveText('$0.00');
    await leaveOrder(page);
    await expect(table(page, label)).toContainText('Libre');
  });

  test('with no network, a table opened with its guests shows as occupied with them (#164)', async ({
    page,
  }) => {
    const label = await giveOwnTable(page);
    const { water } = await makeDishes(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await table(page, label).click();
    // No sheet, no keyboard: the table opens on the menu and one chip says how many (#1134).
    await expect(page.getByRole('group', { name: '¿Cuántas personas?' })).toBeVisible();
    await page.getByRole('button', { name: '4 personas' }).click();
    await tapDish(await dish(page, water));
    await expect(total(page)).toHaveText('$35.00');
    await leaveOrder(page);
    await expect(table(page, label)).not.toContainText('Libre');
    await expect(table(page, label)).toContainText('4 pers.');
  });

  test('the guests tapped later are saved on the order, and "+" counts past 6 (#1134)', async ({
    page,
  }) => {
    const { water, label } = await startOrder(page);
    await tapDish(await dish(page, water));
    await page.getByRole('button', { name: '2 personas' }).click();
    // TM-2287: "+" opens the pad; a number from 7 is typed, not counted up.
    await page.getByRole('button', { name: 'Más personas' }).click();
    await page.getByRole('button', { name: '8', exact: true }).click();
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Más personas' })).toHaveText('8+');
    await leaveOrder(page);
    await expect(table(page, label)).toContainText('8 pers.');
  });

  test('the first dish already offers a seat for each guest tapped (#819)', async ({ page }) => {
    const label = await giveOwnTable(page);
    const { water } = await makeDishes(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await table(page, label).click();
    await page.getByRole('button', { name: '6 personas' }).click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    // A face tap adds the dish (#1174); the seats are on the line's own sheet.
    await tapDish(await dish(page, water));
    await ticket(page)
      .getByRole('button', { name: `Cambiar ${water}` })
      .click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Asiento 6' })).toBeVisible();
  });

  test('a table opened with no guests said is occupied without them (#164)', async ({ page }) => {
    const { water, label } = await startOrder(page);
    await tapDish(await dish(page, water));
    await leaveOrder(page);
    await expect(table(page, label)).not.toContainText('Libre');
    await expect(table(page, label)).not.toContainText('pers.');
  });

  test('tapping a plain dish adds one each time, and the total is the order’s', async ({
    page,
  }) => {
    const { water, label } = await startOrder(page);
    const button = await dish(page, water);
    await tapDish(button);
    await tapDish(button);
    await expect(ticket(page).getByRole('list').getByRole('listitem')).toHaveCount(1);
    await expect(ticket(page)).toContainText(`2 ×`);
    await expect(ticket(page)).toContainText(water);
    await expect(total(page)).toHaveText('$70.00');
    await expect(button).toContainText('2');

    await leaveOrder(page);
    await expect(table(page, label)).not.toContainText('Libre');
    await table(page, label).click();
    await expect(ticket(page)).toContainText(water);
    await expect(total(page)).toHaveText('$70.00');
  });

  test('the menu stays put when the first dish creates the order (#895)', async ({ page }) => {
    // The first tap makes the order and the screen reads it back, and "Dividir cuenta" appears
    // with the first dish. The menu used to be built again and pushed down at that moment, so a
    // second tap right after the first landed on a button that had moved or was gone.
    const { water } = await startOrder(page);
    const button = await dish(page, water);
    const before = await button.boundingBox();
    await button.evaluate((node) => {
      node.setAttribute('data-same-node', 'yes');
    });
    await tapDish(button);
    await expect(ticket(page).getByRole('list').getByRole('listitem')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Dividir cuenta' })).toBeVisible();
    await expect(button).toHaveAttribute('data-same-node', 'yes');
    expect((await button.boundingBox())?.y).toBe(before?.y);
    await expect(menu(page).getByRole('searchbox', { name: 'Buscar en el menú' })).toHaveValue(
      water,
    );
  });

  test('what the tablet sold reaches the server, once (#143)', async ({ page }) => {
    // This order stays on the server, on a table no other test or run has (#775).
    const { water } = await startOrder(page, true);
    const button = await dish(page, water);
    await tapDish(button);
    await tapDish(button);
    await expect(total(page)).toHaveText('$70.00');
    // The sync engine pushes at its next cycle (every 5 s): one order on the server, 2 waters.
    await expect
      .poll(() => serverQuantities(page, water), { timeout: 30_000, intervals: [1000] })
      .toEqual([2]);
  });

  test('a dish with options asks for them, with the extra price, and a note', async ({ page }) => {
    const { taco } = await startOrder(page);
    await tapDish(await dish(page, taco));
    const sheet = page.getByRole('dialog', { name: taco });
    const add = sheet.getByRole('button', { name: /^Elige/ });
    await expect(add).toBeVisible();
    // Not a dead button: it says what is missing and sends the person there.
    await add.click({ force: true });
    await expect(sheet).toBeVisible();

    // The face sheet (#1174) has only the required group: no note, no count. The last required
    // choice adds the dish (#1135), with no "Agregar" after it.
    await expect(sheet.getByRole('button', { name: 'Sin cebolla' })).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: 'Más' })).toHaveCount(0);
    // `click`, not `check`: the sheet closes on this tap, and `check` waits for it to stay.
    await sheet.getByLabel(/^Harina/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Harina');
    await expect(total(page)).toHaveText('$45.00');

    // The note and the count are on the line's own sheet.
    await ticket(page)
      .getByRole('button', { name: `Cambiar ${taco}` })
      .click();
    const edit = page.getByRole('dialog', { name: taco });
    await edit.getByRole('button', { name: 'Sin cebolla' }).click();
    await edit.getByRole('button', { name: 'Más' }).click();
    await edit.getByRole('button', { name: /^Guardar/ }).click();
    await expect(ticket(page)).toContainText('2 ×');
    await expect(ticket(page)).toContainText('Sin cebolla');
    await expect(total(page)).toHaveText('$90.00');
  });

  test('the required option adds the dish: 2 taps, and a fixed price is never "Aprox." (#1135)', async ({
    page,
  }) => {
    const { taco } = await startOrder(page);
    await tapDish(await dish(page, taco));
    const sheet = page.getByRole('dialog', { name: taco });
    await sheet.getByLabel(/^Maíz/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Maíz');
    await expect(total(page)).toHaveText('$40.00');

    // Changing the line is the full sheet, with a button that names the exact amount.
    await ticket(page)
      .getByRole('button', { name: `Cambiar ${taco}` })
      .click();
    const edit = page.getByRole('dialog', { name: taco });
    const save = edit.getByRole('button', { name: /^Guardar/ });
    await expect(save).toContainText('$40.00');
    await expect(save).not.toContainText('Aprox.');
    // Picking another option there changes it; the person still taps "Guardar".
    await edit.getByLabel(/^Harina/).check();
    await expect(edit).toBeVisible();
  });

  test('changes a line that was not sent: more, fewer, change, take off', async ({ page }) => {
    const { taco } = await startOrder(page);
    await tapDish(await dish(page, taco));
    await page.getByRole('dialog', { name: taco }).getByLabel(/^Maíz/).click();
    await expect(total(page)).toHaveText('$40.00');

    const more = ticket(page).getByRole('button', { name: `Agregar uno de ${taco}` });
    await more.click();
    await more.click();
    await expect(total(page)).toHaveText('$120.00');
    await ticket(page)
      .getByRole('button', { name: `Quitar uno de ${taco}` })
      .click();
    await expect(total(page)).toHaveText('$80.00');
    // The row keeps its place, and the keyboard its focus, while it is changed.
    await expect(more).toBeVisible();

    await ticket(page)
      .getByRole('button', { name: `Cambiar ${taco}` })
      .click();
    const sheet = page.getByRole('dialog', { name: taco });
    await expect(sheet.getByLabel(/^Maíz/)).toBeChecked();
    await sheet.getByLabel(/^Harina/).check();
    await sheet.getByRole('button', { name: /^Guardar/ }).click();
    await expect(total(page)).toHaveText('$90.00');
    await expect(ticket(page).getByRole('listitem').filter({ hasText: taco })).toHaveCount(1);

    await ticket(page)
      .getByRole('button', { name: `Quitar ${taco}` })
      .click();
    await expect(ticket(page)).toContainText('El pedido está vacío');
    await expect(total(page)).toHaveText('$0.00');
  });

  test('says a sold-out dish is sold out and adds nothing', async ({ page }) => {
    const { soldOut } = await startOrder(page);
    // A sold-out dish is aria-disabled, not disabled: the tap is still heard and answered.
    await (await dish(page, soldOut)).click({ force: true });
    await expect(page.getByRole('alert')).toContainText(`${soldOut} está agotado.`);
    await expect(ticket(page)).toContainText('El pedido está vacío');
  });

  test('is the same with no network after a restart', async ({ page }) => {
    const { water, label } = await startOrder(page);
    await tapDish(await dish(page, water));
    await expect(total(page)).toHaveText('$35.00');
    // TM-1563: the sale waits on the tablet (its push fails), so the chip says so, not "Al día".
    await expect(page.getByText('No se pudo sincronizar', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Ana', '3333');
    await table(page, label).click();
    await expect(ticket(page)).toContainText(water);
    await expect(total(page)).toHaveText('$35.00');
    // A dish added with no network is saved all the same, with nothing to wait for.
    await tapDish(await dish(page, water));
    await expect(total(page)).toHaveText('$70.00');
  });

  test('keeps its controls reachable on a portrait tablet and has nothing for an audit', async ({
    page,
  }) => {
    const { taco } = await startOrder(page);
    await page.setViewportSize({ width: 768, height: 1024 });
    await tapDish(await dish(page, taco));
    await page.getByRole('dialog', { name: taco }).getByLabel(/^Maíz/).click();
    await expect(total(page)).toHaveText('$40.00');
    const steps = ticket(page).locator('.pos-step');
    for (const step of await steps.all()) {
      const box = await step.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    const found = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(found.violations).toEqual([]);
  });
});

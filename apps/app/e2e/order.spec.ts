import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * The order screen (#165), against the mock API: a free table's order is opened by its first
 * dish, dishes with options ask for them, the ticket's total is the order's, and everything is
 * saved on the tablet. The mock is shared by every browser's tests, so the dishes made here
 * have names no other run uses, each test pairs a tablet with its own empty database, and
 * what a test sells stays on its tablet (`keepSalesOnTablet`) but in the one test that checks
 * the push, which sells on a table of its own per browser.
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
 * The tablet on the floor, then the order screen of a free table. `push` lets what it sells
 * reach the shared mock, where it takes `label` for the rest of the run.
 */
async function startOrder(page: Page, label: string, push = false): Promise<Dishes> {
  const dishes = await makeDishes(page);
  if (!push) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await table(page, label).click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return dishes;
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
  const list = await page.request.get('/v1/orders?status=open&limit=200', { headers: OWNER });
  const { items } = (await list.json()) as { items: { id: string }[] };
  const found: number[] = [];
  for (const { id } of items) {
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
      const free = await page.locator('.pos-table', { hasText: 'Libre' }).count();
      expect(free).toBeGreaterThan(0);
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: button })
        .click();
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      await expect(ticket(page)).toContainText('El pedido está vacío');
      await (await dish(page, water)).click();
      await expect(total(page)).toHaveText('$35.00');
      await page.getByRole('button', { name: 'Volver a las mesas' }).click();
      const elsewhere = page.getByRole('region', { name: 'Sin mesa' });
      await expect(elsewhere).toContainText(title);
      await expect(elsewhere).toContainText('$35.00');
      await expect(page.locator('.pos-table', { hasText: 'Libre' })).toHaveCount(free);
    });
  }

  test('leaving before the first dish saves nothing', async ({ page }) => {
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    const before = await page.locator('.pos-card-list > li').count();
    await page.getByRole('button', { name: 'Venta rápida' }).click();
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    await expect(page.locator('.pos-card-list > li')).toHaveCount(before);
  });
});

test.describe('the order screen (#165)', () => {
  test('a table opened and left stays free until the first dish', async ({ page }) => {
    await startOrder(page, 'T1');
    await expect(ticket(page)).toContainText('El pedido está vacío');
    await expect(total(page)).toHaveText('$0.00');
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    await expect(table(page, 'T1')).toContainText('Libre');
  });

  test('tapping a plain dish adds one each time, and the total is the order’s', async ({
    page,
  }) => {
    const { water } = await startOrder(page, 'T1');
    const button = await dish(page, water);
    await button.click();
    await button.click();
    await expect(ticket(page).getByRole('list').getByRole('listitem')).toHaveCount(1);
    await expect(ticket(page)).toContainText(`2 ×`);
    await expect(ticket(page)).toContainText(water);
    await expect(total(page)).toHaveText('$70.00');
    await expect(button).toContainText('2');

    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    await expect(table(page, 'T1')).not.toContainText('Libre');
    await table(page, 'T1').click();
    await page.getByRole('button', { name: 'Seguir pedido' }).click();
    await expect(ticket(page)).toContainText(water);
    await expect(total(page)).toHaveText('$70.00');
  });

  test('what the tablet sold reaches the server, once (#143)', async ({ page }, info) => {
    // A table no other test uses, one per browser: this order stays on the server, so a second
    // run against the same mock (`TAMAL_E2E_BASE_URL`) finds it taken. CI starts a fresh mock.
    const { water } = await startOrder(page, info.project.name === 'firefox' ? 'T3' : 'T2', true);
    const button = await dish(page, water);
    await button.click();
    await button.click();
    await expect(total(page)).toHaveText('$70.00');
    // The sync engine pushes at its next cycle (every 5 s): one order on the server, 2 waters.
    await expect
      .poll(() => serverQuantities(page, water), { timeout: 30_000, intervals: [1000] })
      .toEqual([2]);
  });

  test('a dish with options asks for them, with the extra price, and a note', async ({ page }) => {
    const { taco } = await startOrder(page, 'T1');
    await (await dish(page, taco)).click();
    const sheet = page.getByRole('dialog', { name: taco });
    const add = sheet.getByRole('button', { name: /^Elige/ });
    await expect(add).toBeVisible();
    // Not a dead button: it says what is missing and sends the person there.
    await add.click({ force: true });
    await expect(sheet).toBeVisible();

    await sheet.getByLabel(/^Harina/).check();
    await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
    await sheet.getByRole('button', { name: 'Más' }).click();
    await expect(sheet.getByRole('button', { name: /^Agregar/ })).toContainText('$90.00');
    await sheet.getByRole('button', { name: /^Agregar/ }).click();
    await expect(sheet).toBeHidden();

    await expect(ticket(page)).toContainText('2 ×');
    await expect(ticket(page)).toContainText('Harina');
    await expect(ticket(page)).toContainText('Sin cebolla');
    await expect(total(page)).toHaveText('$90.00');
  });

  test('changes a line that was not sent: more, fewer, change, take off', async ({ page }) => {
    const { taco } = await startOrder(page, 'T1');
    await (await dish(page, taco)).click();
    await page.getByRole('dialog', { name: taco }).getByLabel(/^Maíz/).check();
    await page.getByRole('button', { name: /^Agregar/ }).click();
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
    const { soldOut } = await startOrder(page, 'T1');
    // A sold-out dish is aria-disabled, not disabled: the tap is still heard and answered.
    await (await dish(page, soldOut)).click({ force: true });
    await expect(page.getByRole('alert')).toContainText(`${soldOut} está agotado.`);
    await expect(ticket(page)).toContainText('El pedido está vacío');
  });

  test('is the same with no network after a restart', async ({ page }) => {
    const { water } = await startOrder(page, 'T1');
    await (await dish(page, water)).click();
    await expect(total(page)).toHaveText('$35.00');
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Ana', '3333');
    await table(page, 'T1').click();
    await page.getByRole('button', { name: 'Seguir pedido' }).click();
    await expect(ticket(page)).toContainText(water);
    await expect(total(page)).toHaveText('$35.00');
    // A dish added with no network is saved all the same, with nothing to wait for.
    await (await dish(page, water)).click();
    await expect(total(page)).toHaveText('$70.00');
  });

  test('keeps its controls reachable on a portrait tablet and has nothing for an audit', async ({
    page,
  }) => {
    const { taco } = await startOrder(page, 'T1');
    await page.setViewportSize({ width: 768, height: 1024 });
    await (await dish(page, taco)).click();
    await page.getByRole('dialog', { name: taco }).getByLabel(/^Maíz/).check();
    await page.getByRole('button', { name: /^Agregar/ }).click();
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

import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1242 (design 08 sections 3 and 5.7): a table's actions straight from Mesas, against the mock.
 * Bill 2 taps, move 3, hand over 3 (Toast: 4, 4, 3). Every test sells on tables of its own
 * (`giveOwnTable`) and keeps what it sells on its own tablet (`keepSalesOnTablet`): the mock is
 * shared and never reset.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

// The dishes a test makes are archived when it ends, by the menu reporter (#1172).
async function makeDish(page: Page, withStation = false): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no categories.');
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (station) => station.name === 'Cocina',
  );
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: {
      name,
      category_id: category.id,
      price: 4000,
      ...(withStation && kitchen !== undefined ? { station_id: kitchen.id } : {}),
    },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const more = (page: Page, label: string) =>
  page.getByRole('button', { name: `Acciones de Mesa ${label}` });
const actions = (page: Page, label: string) => page.getByRole('dialog', { name: `Mesa ${label}` });

/** Counts every tap a test makes on the way to a result. */
function tapper() {
  let taps = 0;
  return {
    tap: async (target: Locator) => {
      taps += 1;
      await target.click();
    },
    count: () => taps,
  };
}

/** The test's own tables, in the order "Mis mesas" lists them (Ana also holds the demo's table 4). */
async function ownOrder(mine: Locator, own: readonly string[]): Promise<string[]> {
  const shown = (await mine.locator('.pos-table-label').allTextContents()).map((text) =>
    text.replace(/^Mesa\s+/, ''),
  );
  return shown.filter((label) => own.includes(label));
}

/** A tablet with three tables of its own and a dish to sell; Ana is in. */
async function tablet(page: Page, size?: { width: number; height: number }) {
  const labels = [await giveOwnTable(page), await giveOwnTable(page), await giveOwnTable(page)];
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  if (size !== undefined) await page.setViewportSize(size);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  return { labels: labels as [string, string, string], dish };
}

async function sell(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$40.00');
  await leaveOrder(page);
  // On the phone the floor moves while the sync chip settles after the sale (#1581).
  await keptSalesSettled(page);
}

for (const [name, size] of [
  ['tablet', undefined],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`table actions from Mesas on the ${name} (#1242)`, () => {
    test('the bill is 2 taps: the bill is on the screen with the unsent dish marked', async ({
      page,
    }) => {
      const { labels, dish } = await tablet(page, size);
      await sell(page, labels[0], dish);
      const { tap, count } = tapper();
      await tap(more(page, labels[0]));
      await tap(actions(page, labels[0]).getByRole('button', { name: 'Imprimir cuenta' }));
      const bill = page.getByRole('dialog', { name: 'Cuenta', exact: true });
      await expect(bill.getByTestId('bill-total')).toHaveText('$40.00');
      await expect(bill.getByTestId('bill-row-unsent')).toBeVisible();
      expect(count()).toBe(2);
      // Dishes nobody sent: no paper until the waiter asks for it (#1214).
      await expect(bill).toContainText('la cuenta no se imprimió');
      await expect(bill.getByRole('button', { name: 'Imprimir así' })).toBeVisible();
    });

    test('move is 3 taps, the order is on the new table, and Deshacer returns it', async ({
      page,
    }) => {
      const { labels, dish } = await tablet(page, size);
      const [first, second] = labels;
      await sell(page, first, dish);
      const { tap, count } = tapper();
      await tap(more(page, first));
      await tap(actions(page, first).getByRole('button', { name: 'Cambiar de mesa' }));
      await expect(page.getByTestId('pick-bar')).toContainText(
        `Toca la mesa nueva para Mesa ${first}`,
      );
      await tap(tile(page, second));
      expect(count()).toBe(3);
      const toast = page.getByTestId('floor-toast');
      await expect(toast).toContainText(`Mesa ${first} pasó a Mesa ${second}.`);
      await expect(tile(page, first)).toContainText('Libre');
      await expect(tile(page, second)).toContainText('$40.00');
      await toast.getByRole('button', { name: 'Deshacer' }).click();
      await expect(tile(page, first)).toContainText('$40.00');
      await expect(tile(page, second)).toContainText('Libre');
    });

    test('hand over is 3 taps; the table is dimmed with initials, Todas shows it, Deshacer returns it', async ({
      page,
    }) => {
      const { labels, dish } = await tablet(page, size);
      const [first, second] = labels;
      await sell(page, first, dish);
      await sell(page, second, dish);
      // Mis mesas first, oldest first.
      const mine = page.getByRole('region', { name: 'Mis mesas' });
      await expect.poll(() => ownOrder(mine, labels)).toEqual([first, second]);
      const { tap, count } = tapper();
      await tap(more(page, second));
      await tap(actions(page, second).getByRole('button', { name: 'Cambiar mesero' }));
      await tap(actions(page, second).getByRole('button', { name: 'Beto', exact: true }));
      expect(count()).toBe(3);
      const toast = page.getByTestId('floor-toast');
      await expect(toast).toContainText(`Mesa ${second} ahora la atiende Beto.`);
      // Beto's table: out of Mis mesas, dimmed with his initials.
      await expect.poll(() => ownOrder(mine, labels)).toEqual([first]);
      await expect(tile(page, second)).toHaveClass(/is-dimmed/);
      await expect(tile(page, second).locator('.pos-table-initials')).toContainText('BE');
      await page
        .getByRole('group', { name: 'Mostrar' })
        .getByRole('button', { name: 'Todas' })
        .click();
      await expect(tile(page, second)).not.toHaveClass(/is-dimmed/);
      await toast.getByRole('button', { name: 'Deshacer' }).click();
      await page
        .getByRole('group', { name: 'Mostrar' })
        .getByRole('button', { name: 'Mis mesas' })
        .click();
      await expect.poll(() => ownOrder(mine, labels)).toEqual([first, second]);
    });
  });
}

test.describe('table actions from Mesas: the other ways in (#1242)', () => {
  test('a long press opens the same actions as the "⋯" and does not open the order', async ({
    page,
  }) => {
    const { labels, dish } = await tablet(page);
    await sell(page, labels[0], dish);
    await tile(page, labels[0]).hover();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await expect(
      actions(page, labels[0]).getByRole('button', { name: 'Cambiar mesero' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Volver a las mesas' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(actions(page, labels[0])).toHaveCount(0);
    // A short tap still opens the order in one tap (#1166).
    await tile(page, labels[0]).click();
    await expect(page.getByRole('button', { name: 'Volver a las mesas' }).first()).toBeVisible();
  });

  test('while moving, a taken table does nothing, and Cancelar leaves everything as it was', async ({
    page,
  }) => {
    const { labels, dish } = await tablet(page);
    const [first, second] = labels;
    await sell(page, first, dish);
    await sell(page, second, dish);
    await more(page, first).click();
    await actions(page, first).getByRole('button', { name: 'Cambiar de mesa' }).click();
    // A taken table is aria-disabled: force the click, it must still do nothing.
    await tile(page, second).click({ force: true });
    await expect(page.getByTestId('pick-bar')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Volver a las mesas' })).toHaveCount(0);
    await page.getByTestId('pick-bar').getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByTestId('pick-bar')).toHaveCount(0);
    await expect(tile(page, first)).toContainText('$40.00');
    await expect(tile(page, second)).toContainText('$40.00');
  });

  test('a bill still printing never speaks for the next bill that is opened', async ({ page }) => {
    const labels = [await giveOwnTable(page), await giveOwnTable(page)] as [string, string];
    const dish = await makeDish(page, true);
    // The kitchen's ticket is fast; the bill's paper waits until the test lets it out.
    await page.addInitScript(() => {
      const w = window as unknown as {
        tamalPrinter: unknown;
        slowBill?: boolean;
        letBillOut?: () => void;
      };
      const gate = new Promise<void>((resolve) => {
        w.letBillOut = resolve;
      });
      w.tamalPrinter = {
        print: async () => {
          if (w.slowBill === true) await gate;
          return { ok: true };
        },
      };
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    // Table A's dish goes to the kitchen; table B's stays unsent.
    await sell(page, labels[0], dish);
    await tile(page, labels[0]).click();
    await page
      .getByRole('region', { name: 'Pedido', exact: true })
      .getByRole('button', { name: 'Enviar (1)' })
      .click();
    await expect(page.getByTestId('sent-toast')).toBeVisible();
    await sell(page, labels[1], dish);

    await page.evaluate(() => {
      (window as unknown as { slowBill: boolean }).slowBill = true;
    });
    await more(page, labels[0]).click();
    await actions(page, labels[0]).getByRole('button', { name: 'Imprimir cuenta' }).click();
    const bill = page.getByRole('dialog', { name: 'Cuenta', exact: true });
    await expect(bill).toBeVisible();
    await bill.getByRole('button', { name: 'Listo' }).click();
    await more(page, labels[1]).click();
    await actions(page, labels[1]).getByRole('button', { name: 'Imprimir cuenta' }).click();
    await expect(bill).toContainText('la cuenta no se imprimió');
    await page.evaluate(() => {
      (window as unknown as { letBillOut: () => void }).letBillOut();
    });
    // The button is enabled again once the slow print has ended: only then is the check fair.
    await expect(bill.getByRole('button', { name: 'Imprimir así' })).toBeEnabled();
    await expect(bill).not.toContainText('Cuenta impresa');
  });

  test('the same bill opened again is not answered by the print of the one closed', async ({
    page,
  }) => {
    const [label] = [await giveOwnTable(page)] as [string];
    const dish = await makeDish(page);
    await page.addInitScript(() => {
      const w = window as unknown as {
        tamalPrinter: unknown;
        letBillOut?: () => void;
      };
      const gate = new Promise<void>((resolve) => {
        w.letBillOut = resolve;
      });
      w.tamalPrinter = { print: async () => (await gate, { ok: true }) };
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await sell(page, label, dish);
    const bill = page.getByRole('dialog', { name: 'Cuenta', exact: true });
    const open = async () => {
      await more(page, label).click();
      await actions(page, label).getByRole('button', { name: 'Imprimir cuenta' }).click();
      await expect(bill).toContainText('la cuenta no se imprimió');
    };
    // "Imprimir así" starts a print that waits; the sheet is closed and the same bill opened again.
    await open();
    await bill.getByRole('button', { name: 'Imprimir así' }).click();
    await bill.getByRole('button', { name: 'Listo' }).click();
    await open();
    await page.evaluate(() => {
      (window as unknown as { letBillOut: () => void }).letBillOut();
    });
    await expect(bill.getByRole('button', { name: 'Imprimir así' })).toBeEnabled();
    await expect(bill).not.toContainText('Cuenta impresa');
  });

  test("the start view follows who holds a table, and the waiter's own choice is kept", async ({
    page,
  }) => {
    const labels = [await giveOwnTable(page)];
    const dish = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    // Beto holds no table yet: he sees them all, not a floor of greyed tables.
    await enter(page, 'Beto', '2222');
    const view = page.getByRole('group', { name: 'Mostrar' });
    await expect(view.getByRole('button', { name: 'Todas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Once he holds one, Mis mesas is the start view.
    await sell(page, labels[0] ?? '', dish);
    await expect(view.getByRole('button', { name: 'Mis mesas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // His own choice stays after an order (the floor is mounted again).
    await view.getByRole('button', { name: 'Todas' }).click();
    await tile(page, labels[0] ?? '').click();
    await leaveOrder(page);
    await expect(view.getByRole('button', { name: 'Todas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  test('Dividir opens the order on the split sheet; Unir opens the join', async ({ page }) => {
    const { labels, dish } = await tablet(page);
    const [first, second] = labels;
    await sell(page, first, dish);
    await sell(page, second, dish);
    await more(page, first).click();
    await actions(page, first).getByRole('button', { name: 'Dividir', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Dividir cuenta' })).toBeVisible();
    await page
      .getByRole('dialog', { name: 'Dividir cuenta' })
      .getByRole('button', { name: 'Cerrar' })
      .click();
    await leaveOrder(page);
    await more(page, second).click();
    await actions(page, second).getByRole('button', { name: 'Unir', exact: true }).click();
    const join = page.getByRole('dialog', { name: new RegExp(`Mesa ${second}`) });
    await join.getByRole('button', { name: new RegExp(`Mesa ${first}`) }).click();
    await join.getByRole('button', { name: `Unir con Mesa ${first}` }).click();
    await expect(join).toHaveCount(0);
    // TM-2197: the floor says it too, and a join has no Deshacer.
    await expect(page.getByTestId('floor-toast')).toHaveText(
      `Mesa ${second} pasó a Mesa ${first}. Unir no se puede deshacer.`,
    );
    await expect(tile(page, second)).toContainText(`Unida a Mesa ${first}`);
    await expect(tile(page, first)).toContainText('$80.00');
  });
});

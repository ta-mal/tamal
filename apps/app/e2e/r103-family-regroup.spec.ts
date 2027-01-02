import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';
import { withLocationLock } from './locationLock';

/**
 * TM-2018 (waiter loop r103): a family lunch for 8, one dish per seat. The grandparents (seats 1
 * and 2) pay their check first. Then a flan "al centro" (the seat strip's "Mesa" chip) is shared by
 * the checks not paid, never put whole on one; "Cambiar división" still works for what is not
 * paid: the six seats left regroup into four family checks and the flan is shared by the four,
 * $45.01 as $11.26, $11.25, $11.25, $11.25, while Cuenta 1 stays paid as it was. The mock's
 * location is shared, so the test holds the location lock while seats are on; its table, its
 * dishes and its tablet are its own, the table is paid and closed at the end, and its dishes leave
 * the menu.
 */

// A tap whose target never comes fails in 20 s instead of waiting out the test.
test.use({ actionTimeout: 20_000 });

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];
const SEATS = 8;
const DISH = 8500;
const FLAN = 4501;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const strip = (page: Page) => page.getByRole('group', { name: 'Asiento', exact: true });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const split = (page: Page) => page.getByRole('dialog', { name: 'Dividir cuenta' });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const money = (centavos: number): string => `$${(centavos / 100).toFixed(2)}`;

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setSeats(page: Page, url: string, on: boolean) {
  const done = await page.request.patch(url, { headers: OWNER, data: { seats_enabled: on } });
  expect(done.ok()).toBe(true);
}

async function makeDish(page: Page, name: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const own = `${name} ${Math.random().toString(36).slice(2, 7)}`;
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: own, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return own;
}

/** Taps a dish and waits for the order to show it, so the next tap lands on a settled screen. */
async function add(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(menu(page).getByText('1 en el pedido')).toBeAttached();
}

/** Back on the table's order after a cobro (the pay sheet may wait for "Listo"). */
async function backToTable(page: Page, label: string): Promise<void> {
  const done = page.getByRole('button', { name: 'Listo' });
  await expect(done.or(page.getByTestId('pay-left')).or(tile(page, label)).first()).toBeVisible();
  if (await done.isVisible()) await done.click();
  await expect(pay(page)).toHaveCount(0);
  await tile(page, label)
    .or(page.getByRole('heading', { name: `Mesa ${label}` }))
    .first()
    .waitFor();
  if (await tile(page, label).isVisible()) await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
}

/** "Cambiar división" (on a tablet it sits in the order's header), within a bounded wait. */
async function changeSplit(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Cambiar división' }).first();
  await expect(button).toBeVisible();
  await button.click();
  await expect(split(page)).toBeVisible();
}

/** The "Cuenta N" chip of a dish row in the split sheet. */
const chip = (page: Page, dish: string, seq: number): Locator =>
  split(page)
    .getByRole('radiogroup', { name: `Cuenta de ${dish}` })
    .getByRole('radio', { name: `Cuenta ${String(seq)}`, exact: true });

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});

test('after the grandparents paid, the rest regroup by family and share the flan to the centavo (TM-2018)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1180, height: 820 });
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      const label = await giveOwnTable(page);
      const dishes: string[] = [];
      for (let seat = 1; seat <= SEATS; seat += 1) {
        dishes.push(await makeDish(page, `Gringa${String(seat)}`, DISH));
      }
      const flan = await makeDish(page, 'Flan', FLAN);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await tile(page, label).click();
      // Chips 1 to 6, then "+" opens the pad (TM-2287): 8 typed.
      const more = page.getByRole('button', { name: 'Más personas' }).first();
      await more.click();
      await page.getByRole('button', { name: '8', exact: true }).click();
      await page.getByRole('button', { name: 'OK', exact: true }).click();
      await expect(more).toHaveText('8+');
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

      // One dish for each seat, sent.
      for (const [index, dish] of dishes.entries()) {
        await strip(page)
          .getByRole('button', { name: `Asiento ${String(index + 1)}` })
          .click();
        await add(page, dish);
      }
      await expect(ticket(page).locator('.pos-tline')).toHaveCount(SEATS, { timeout: 30_000 });
      await expect(page.getByTestId('order-total')).toHaveText(money(SEATS * DISH));
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(ticket(page)).toContainText('Todo enviado');
      // "Mesa" tapped before any split keeps nothing for later (checked once the bill is split).
      const table = strip(page).getByRole('button', { name: 'Toda la mesa, sin asiento' });
      await table.click();
      await expect(table).toHaveAttribute('aria-pressed', 'true');

      // Por asiento, then seats 1 and 2 on one check: Cambiar división, "1" on seat 2, Dividir.
      // Check 2 is left with no dish and drops by itself (no "Una parte menos").
      await page.getByRole('button', { name: 'Dividir cuenta' }).click();
      await split(page)
        .getByRole('button', { name: /^Por asiento/ })
        .click();
      await expect(split(page)).toBeHidden();
      await changeSplit(page);
      await chip(page, dishes[1] ?? '', 1).click();
      await expect(chip(page, dishes[1] ?? '', 1)).toHaveAttribute('aria-checked', 'true');
      await expect(split(page)).not.toContainText('no tiene ningún platillo');
      await split(page).getByRole('button', { name: 'Dividir', exact: true }).click();
      await expect(split(page)).toBeHidden();
      await expect(checks(page)).toContainText(`Cuenta 1 de ${String(SEATS - 1)}`);
      // Before any cobro "Al centro" is offered but not lit: the lit check stays the default.
      await expect(checks(page).getByRole('button', { name: /^Al centro/ })).toHaveAttribute(
        'aria-pressed',
        'false',
      );

      // The grandparents pay Cuenta 1, cash, exact.
      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      await pay(page)
        .getByRole('group', { name: 'Cuenta' })
        .getByRole('button', { name: /^Cuenta 1\b/ })
        .click();
      await expect(pay(page).getByLabel('Monto a cobrar')).toHaveValue(
        ((2 * DISH) / 100).toFixed(2),
      );
      await pay(page).getByRole('radio', { name: 'Efectivo' }).check();
      await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
      await expect(page.getByTestId('pay-left')).toHaveText(
        `Falta cobrar ${money((SEATS - 2) * DISH)}`,
      );
      await backToTable(page, label);

      // A flan for the whole table ("Mesa"): shared by the six checks not paid, never on one.
      await strip(page).getByRole('button', { name: 'Toda la mesa, sin asiento' }).click();
      await expect(checks(page).getByRole('button', { name: /^Al centro/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await add(page, flan);
      await expect(page.getByText(`Entre 6 cuentas · 1 × ${flan}`)).toBeVisible();
      await expect(page.getByTestId('order-total')).toHaveText(money(SEATS * DISH + FLAN));

      // Cambiar división after the cobro: four families, the flan shared by them.
      await changeSplit(page);
      await expect(split(page)).toContainText('Lo ya cobrado se queda como está');
      await expect(split(page).getByText('Cuenta 1 · ya cobrada')).toHaveCount(2);
      // Families: seats 3 and 4 on Cuenta 2, 5 and 6 on Cuenta 3, 7 on Cuenta 4, 8 on Cuenta 5.
      const families: [number, number][] = [
        [4, 2],
        [5, 3],
        [6, 3],
        [7, 4],
        [8, 5],
      ];
      for (const [seat, seq] of families) {
        const dish = dishes[seat - 1] ?? '';
        await chip(page, dish, seq).click();
        await expect(chip(page, dish, seq)).toHaveAttribute('aria-checked', 'true');
      }
      const flanChecks = split(page).getByRole('group', { name: `Cuentas que comparten ${flan}` });
      for (const seq of [6, 7]) {
        const off = flanChecks.getByRole('button', { name: `Cuenta ${String(seq)}`, exact: true });
        await off.click();
        await expect(off).toHaveAttribute('aria-pressed', 'false');
      }
      for (const seq of [2, 3, 4, 5]) {
        await expect(
          flanChecks.getByRole('button', { name: `Cuenta ${String(seq)}`, exact: true }),
        ).toHaveAttribute('aria-pressed', 'true');
      }
      const owed = [2 * DISH, 2 * DISH + 1126, 2 * DISH + 1125, DISH + 1125, DISH + 1125];
      const preview = split(page).getByRole('list', { name: 'Cuentas' });
      await expect(preview.getByRole('listitem')).toHaveCount(5);
      for (const [index, amount] of owed.entries()) {
        await expect(preview.getByRole('listitem').nth(index)).toContainText(money(amount));
      }
      await split(page).getByRole('button', { name: 'Dividir', exact: true }).click();
      await expect(split(page)).toBeHidden();

      // The strip: Cuenta 1 paid as it was; each family owes its dishes and its part of the flan.
      for (const [index, amount] of owed.entries()) {
        const row = checks(page)
          .getByRole('listitem')
          .filter({ hasText: `Cuenta ${String(index + 1)} de 5` });
        await expect(row).toContainText(money(amount));
        if (index === 0) await expect(row).toContainText('Pagada');
      }
      expect(owed.reduce((sum, part) => sum + part, 0)).toBe(SEATS * DISH + FLAN);

      // Each family pays its check; the table closes.
      const left = owed.slice(1);
      let received = 0;
      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      for (const [index, part] of left.entries()) {
        if (index < left.length - 1) {
          await pay(page)
            .getByRole('group', { name: 'Cuenta' })
            .getByRole('button', { name: new RegExp(`^Cuenta ${String(index + 2)}\\b`) })
            .click();
        }
        await expect(pay(page).getByLabel('Monto a cobrar')).toHaveValue((part / 100).toFixed(2));
        await pay(page).getByRole('radio', { name: 'Efectivo' }).check();
        await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
        received += part;
        if (index < left.length - 1) {
          const total = left.reduce((sum, x) => sum + x, 0);
          await expect(page.getByTestId('pay-left')).toHaveText(
            `Falta cobrar ${money(total - received)}`,
          );
          await page.getByRole('button', { name: 'Cobrar el resto' }).click();
        }
      }
      await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
      const done = page.getByRole('button', { name: 'Listo' });
      await expect(done.or(tile(page, label))).toBeVisible({ timeout: 10_000 });
      if (await done.isVisible()) await done.click();
      await expect(tile(page, label)).toContainText('Libre');
    } finally {
      await setSeats(page, url, false);
    }
  });
});

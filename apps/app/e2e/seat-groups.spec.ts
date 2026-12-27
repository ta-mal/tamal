import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';
import { withLocationLock } from './locationLock';

/**
 * TM-1695 (waiter loop r26): a table of 6 splits by seat, seats 1 and 2 leave and pay their own
 * checks, and the four seats left ask for one bill split equally. In Cobrar the "Cuenta" row ends
 * with "Juntar asientos" (every unpaid check already picked) and "Dividir entre 4 · $X c/u": from
 * the order that is 3 taps (Cobrar, Juntar asientos, Dividir entre 4). The grouped checks keep
 * their names ("Asiento 3" to "Asiento 6"), each owes an equal part and the first takes the
 * leftover centavo. The mock's location is shared, so the test holds the location lock while
 * seats are on; its table, its dishes and its tablet are its own, and the dishes leave the menu
 * at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];

// Seats 3 to 6 owe $190.01 together: not divisible by 4, so the first takes the extra centavo.
const PRICES = [5000, 6000, 4501, 6000, 5500, 3000];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const strip = (page: Page) => page.getByRole('group', { name: 'Asiento', exact: true });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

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

async function makeDish(page: Page, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `Asado ${Math.random().toString(36).slice(2, 7)}`;
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

/** Taps a dish and waits for the order to show it, so the next tap lands on a settled screen. */
async function add(page: Page, dish: string, count: number): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(menu(page).getByText(`${String(count)} en el pedido`)).toBeAttached();
  await expect(page.getByText(`1 × ${dish} en el pedido`).first()).toBeVisible();
}

const money = (centavos: number): string => `$${(centavos / 100).toFixed(2)}`;

/** Pays what the sheet shows as the check to charge, in `method`; waits for the money to land. */
async function charge(page: Page, method: 'Efectivo' | 'Tarjeta'): Promise<void> {
  const sheet = pay(page);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('radio', { name: method })).toBeEnabled();
  await sheet.getByRole('radio', { name: method }).check();
  const button =
    method === 'Efectivo'
      ? sheet.getByRole('button', { name: 'Exacto', exact: true })
      : sheet.getByRole('button', { name: /^Cobrar \$/ });
  await expect(button).toBeEnabled();
  await button.click();
}

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});

test('after seats 1 and 2 paid, Juntar asientos shares the other four equally in 3 taps (TM-1695)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1180, height: 820 });
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      const label = await giveOwnTable(page);
      const dishes: string[] = [];
      for (const price of PRICES) dishes.push(await makeDish(page, price));
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await tile(page, label).click();
      await page.getByRole('button', { name: '6 personas' }).click();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

      // One dish for each seat, 1 to 6.
      for (const [index, dish] of dishes.entries()) {
        await strip(page)
          .getByRole('button', { name: `Asiento ${String(index + 1)}` })
          .click();
        await add(page, dish, 1);
      }
      await expect(ticket(page).locator('.pos-tline')).toHaveCount(6, { timeout: 30_000 });
      await expect(page.getByTestId('order-total')).toHaveText('$300.01');
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(ticket(page)).toContainText('Todo enviado');
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

      // Dividir cuenta, Por asiento: six checks, one per seat.
      const divide = page.getByRole('button', { name: 'Dividir cuenta' });
      await expect(divide).toBeEnabled();
      await divide.click();
      const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await sheet.getByRole('button', { name: /^Por asiento/ }).click();
      await expect(sheet).toBeHidden();
      const checks = page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem');
      await expect(checks).toHaveCount(6);

      // Seats 1 and 2 pay their own checks, in cash, exact.
      const paid = [PRICES[0], PRICES[1]];
      for (const [index, price] of paid.entries()) {
        await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
        const chips = pay(page).getByRole('group', { name: 'Cuenta' });
        await chips
          .getByRole('button', { name: new RegExp(`^Asiento ${String(index + 1)}`) })
          .click();
        await expect(pay(page).getByLabel('Monto a cobrar')).toHaveValue(
          ((price ?? 0) / 100).toFixed(2),
        );
        await charge(page, 'Efectivo');
        await expect(
          page.getByTestId('closed-notice').or(page.getByTestId('pay-left')),
        ).toBeVisible();
        if (await page.getByRole('button', { name: 'Listo' }).isVisible()) {
          await page.getByRole('button', { name: 'Listo' }).click();
        }
        await expect(page.getByRole('dialog', { name: 'Cobrar' })).toHaveCount(0);
        await tile(page, label)
          .or(page.getByRole('heading', { name: `Mesa ${label}` }))
          .first()
          .waitFor();
        if (await tile(page, label).isVisible()) await tile(page, label).click();
        await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
      }

      // Taps from the order screen: Cobrar, Juntar asientos, Dividir entre 4.
      let taps = 0;
      const tap = async (target: Locator): Promise<void> => {
        taps += 1;
        await target.click();
      };
      const cobrar = page.getByRole('button', { name: /^Cobrar/ });
      await expect(cobrar).toBeEnabled();
      await tap(cobrar);
      const sheetPay = pay(page);
      await expect(sheetPay).toBeVisible();
      const row = sheetPay.getByRole('group', { name: 'Cuenta' });
      // Seats 1 and 2 are paid: only Asiento 3 to 6 are offered.
      await expect(row.getByRole('button', { name: /^Asiento [12]\b/ })).toHaveCount(0);
      const join = row.getByRole('button', { name: 'Juntar asientos' });
      await expect(join).toBeVisible();
      await tap(join);
      for (const seat of [3, 4, 5, 6]) {
        await expect(
          row.getByRole('button', { name: new RegExp(`^Asiento ${String(seat)}`) }),
        ).toHaveAttribute('aria-pressed', 'true');
      }
      const total = PRICES.slice(2).reduce((sum, price) => sum + price, 0);
      const share = Math.floor(total / 4);
      const confirm = sheetPay.getByRole('button', { name: /^Dividir entre 4/ });
      await expect(confirm).toContainText('c/u');
      await expect(sheetPay.getByRole('button', { name: 'Cancelar' })).toBeVisible();
      await tap(confirm);
      expect(taps).toBe(3);

      // The four chips each show their equal part: the first (Asiento 3) has the leftover centavo.
      const parts = [share + (total - share * 4), share, share, share];
      for (const [index, part] of parts.entries()) {
        const chip = row.getByRole('button', {
          name: new RegExp(`^Asiento ${String(index + 3)}`),
        });
        await expect(chip).toContainText(money(part));
      }
      await expect(row.getByRole('button', { name: /^Asiento [12]\b/ })).toHaveCount(0);
      // Already joined: the chip is not offered again.
      await expect(row.getByRole('button', { name: 'Juntar asientos' })).toHaveCount(0);

      // Mixed methods: the first grouped check by card, the other three in cash.
      const owed = [...parts];
      let received = 0;
      for (const [index, part] of owed.entries()) {
        const name = `Asiento ${String(index + 3)}`;
        const target = pay(page).getByRole('group', { name: 'Cuenta' });
        // The "Cuenta" row is there while two or more checks are left to charge.
        if (index < owed.length - 1) {
          await target.getByRole('button', { name: new RegExp(`^${name}`) }).click();
        }
        await expect(pay(page).getByLabel('Monto a cobrar')).toHaveValue((part / 100).toFixed(2));
        await charge(page, index === 0 ? 'Tarjeta' : 'Efectivo');
        received += part;
        if (index < owed.length - 1) {
          // The sheet says what is left and goes on to the next check on "Cobrar el resto".
          await expect(page.getByTestId('pay-left')).toHaveText(
            `Falta cobrar ${money(total - received)}`,
          );
          await page.getByRole('button', { name: 'Cobrar el resto' }).click();
        }
      }
      expect(received).toBe(total);
      await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
      // The sheet may wait for "Listo" (a card payment can still be undone on it).
      const done = page.getByRole('button', { name: 'Listo' });
      await expect(done.or(tile(page, label))).toBeVisible({ timeout: 10_000 });
      if (await done.isVisible()) await done.click();
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
      await expect(tile(page, label)).toContainText('Libre');
    } finally {
      await setSeats(page, url, false);
    }
  });
});

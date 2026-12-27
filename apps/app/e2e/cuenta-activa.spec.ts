import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';
import { withLocationLock } from './locationLock';

/**
 * TM-1737 (waiter loop r34) "cuenta-activa": a table split por platillo into the left side
 * (Cuenta 1: seats 1 and 2) and the right side (Cuenta 2: seat 3). The waiter taps Cuenta 2 on
 * the Cuentas strip and the next dishes go there (2 taps for the first, 1 for the next), a seat
 * chip picks its seat's check, "Pasar a Cuenta 2" moves a dish in 2 taps, and once Cuenta 1 has a
 * cobro its dishes stay. The mock's location is shared, so the test holds the location lock while
 * seats are on; its table, its dishes and its tablet are its own, and the dishes leave the menu
 * at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];
const BEER = 4500;
const GRINGA = 8500;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const seats = (page: Page) => page.getByRole('group', { name: 'Asiento', exact: true });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });
const notice = (page: Page) => page.getByTestId('added-toast').locator('.pos-toast-text');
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

async function makeDish(page: Page, word: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `${word} ${Math.random().toString(36).slice(2, 7)}`;
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

/** Shows `dish` on the menu (a search, not a tap the waiter makes) and returns its face. */
async function face(page: Page, dish: string): Promise<Locator> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  const button = menu(page).getByRole('button', { name: new RegExp(dish) });
  await expect(button).toBeVisible();
  return button;
}

/** The two checks' amounts on the strip, in order. */
async function expectChecks(page: Page, one: number, two: number): Promise<void> {
  await expect(checks(page).getByRole('listitem')).toHaveText([
    new RegExp(`Cuenta 1 de 2 · \\${money(one)}`),
    new RegExp(`Cuenta 2 de 2 · \\${money(two)}`),
  ]);
  await expect(page.getByTestId('order-total')).toHaveText(money(one + two));
}

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});

test('after a split by dish the tapped check takes the dishes, a seat picks its check, Pasar a moves in 2 taps (TM-1737)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1180, height: 820 });
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      const label = await giveOwnTable(page);
      const beer = await makeDish(page, 'Corona', BEER);
      const gringa = await makeDish(page, 'Gringa', GRINGA);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await tile(page, label).click();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

      // Seats 1 and 2 a beer each (the left side), seat 3 a Gringa (the right side).
      const order: [number, string, number][] = [
        [1, beer, 1],
        [2, beer, 2],
        [3, gringa, 3],
      ];
      for (const [seat, dish, lines] of order) {
        await seats(page)
          .getByRole('button', { name: `Asiento ${String(seat)}` })
          .click();
        await tapDish(await face(page, dish));
        await expect(ticket(page).locator('.pos-tline')).toHaveCount(lines);
        await expect(page.getByText(`1 × ${dish} en el pedido`).first()).toBeVisible();
      }

      // Dividir cuenta, Por platillo, the Gringa on Cuenta 2, Dividir.
      const divide = page.getByRole('button', { name: 'Dividir cuenta' });
      await expect(divide).toBeEnabled();
      await divide.click();
      const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await sheet.getByRole('radio', { name: 'Por platillo' }).click();
      await sheet
        .getByRole('radiogroup', { name: new RegExp(`Cuenta de .*${gringa}`) })
        .getByRole('radio', { name: 'Cuenta 2' })
        .click();
      await sheet.getByRole('button', { name: 'Dividir', exact: true }).click();
      await expect(sheet).toBeHidden();
      await expectChecks(page, 2 * BEER, GRINGA);
      const one = checks(page).getByRole('button', { name: /^Cuenta 1 de 2/ });
      const two = checks(page).getByRole('button', { name: /^Cuenta 2 de 2/ });
      // Cuenta 1 is current until another is tapped: nothing changes for who ignores it.
      await expect(one).toHaveAttribute('aria-pressed', 'true');
      await expect(two).toHaveAttribute('aria-pressed', 'false');

      let taps = 0;
      const tap = async (target: Locator): Promise<void> => {
        await expect(target).toBeEnabled();
        taps += 1;
        await target.click();
      };

      // Ordering for the right side: Cuenta 2, then the dish. 2 taps.
      await tap(two);
      await expect(two).toHaveAttribute('aria-pressed', 'true');
      await expect(one).toHaveAttribute('aria-pressed', 'false');
      const gringaFace = await face(page, gringa);
      await tap(gringaFace);
      // The notice leads with the check (one row; a long dish name is what gets cut).
      await expect(notice(page)).toContainText(`Cuenta 2 · 1 × ${gringa}`);
      await expectChecks(page, 2 * BEER, 2 * GRINGA);
      expect(taps).toBe(2);

      // The next dish for the right side: 1 tap, still Cuenta 2.
      taps = 0;
      const beerFace = await face(page, beer);
      await tap(beerFace);
      await expect(notice(page)).toContainText(`Cuenta 2 · 1 × ${beer}`);
      await expectChecks(page, 2 * BEER, 2 * GRINGA + BEER);
      expect(taps).toBe(1);
      // Each line names its check.
      const lines = ticket(page).locator('.pos-tline');
      await expect(lines.filter({ hasText: 'Asiento 1' }).getByTestId('line-check')).toHaveText(
        'Cuenta 1',
      );
      await expect(
        lines.filter({ hasText: beer }).filter({ hasText: 'Asiento 3' }).getByTestId('line-check'),
      ).toHaveText('Cuenta 2');

      // A seat chip picks its seat's check: seat 1 sits on Cuenta 1.
      await seats(page).getByRole('button', { name: 'Asiento 1' }).click();
      await expect(one).toHaveAttribute('aria-pressed', 'true');
      await tapDish(await face(page, gringa));
      await expect(notice(page)).toContainText(`Cuenta 1 · 1 × ${gringa}`);
      await expectChecks(page, 2 * BEER + GRINGA, 2 * GRINGA + BEER);

      // A dish already added: tap its line, then "Pasar a Cuenta 2". 2 taps.
      taps = 0;
      const seatOneGringa = lines.filter({ hasText: gringa }).filter({ hasText: 'Asiento 1' });
      await expect(seatOneGringa).toHaveCount(1);
      await tap(seatOneGringa.locator('.pos-tline-main'));
      await expect(seatOneGringa).toHaveClass(/is-selected/);
      await tap(seatOneGringa.getByRole('button', { name: 'Pasar a Cuenta 2' }));
      await expectChecks(page, 2 * BEER, 3 * GRINGA + BEER);
      await expect(seatOneGringa.getByTestId('line-check')).toHaveText('Cuenta 2');
      expect(taps).toBe(2);

      // Cuenta 1 pays its $90.00 in cash.
      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay
        .getByRole('group', { name: 'Cuenta' })
        .getByRole('button', { name: /^Cuenta 1/ })
        .click();
      await expect(pay.getByLabel('Monto a cobrar')).toHaveValue(((2 * BEER) / 100).toFixed(2));
      await expect(pay.getByRole('radio', { name: 'Efectivo' })).toBeEnabled();
      await pay.getByRole('radio', { name: 'Efectivo' }).check();
      await pay.getByRole('button', { name: 'Exacto', exact: true }).click();
      await expect(
        page.getByTestId('closed-notice').or(page.getByTestId('pay-left')),
      ).toBeVisible();
      if (await page.getByRole('button', { name: 'Listo' }).isVisible()) {
        await page.getByRole('button', { name: 'Listo' }).click();
      }
      await expect(pay).toHaveCount(0);

      // Its dishes stay: Cuenta 1 is no longer one to order for, and its beer does not move.
      await expect(checks(page).getByRole('button', { name: /^Cuenta 1 de 2/ })).toHaveCount(0);
      await expect(two).toHaveAttribute('aria-pressed', 'true');
      const seatOneBeer = lines.filter({ hasText: beer }).filter({ hasText: 'Asiento 1' });
      await seatOneBeer.locator('.pos-tline-main').click();
      await expect(seatOneBeer).toHaveClass(/is-selected/);
      await seatOneBeer.getByRole('button', { name: 'Pasar a Cuenta 2' }).click();
      await expect(ticket(page).locator('.pos-ticket-error')).toContainText(
        'Ese platillo está en una cuenta que ya tiene un cobro, así que se queda ahí.',
      );
      await expect(seatOneBeer.getByTestId('line-check')).toHaveText('Cuenta 1');
      await expect(page.getByTestId('order-total')).toHaveText(money(2 * BEER + 3 * GRINGA + BEER));
    } finally {
      await setSeats(page, url, false);
    }
  });
});

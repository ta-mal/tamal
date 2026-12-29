import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { withLocationLock } from './locationLock';

/**
 * #2019 (waiter loop r104, proposed, recommended default "devolver-por-cuenta"): a table of 4
 * seats, one drink each, split into two family checks before paying (seats 1 and 2 on Cuenta 1,
 * seats 3 and 4 on Cuenta 2), each paid by card. Refunding seat 3's Coca-Cola names its seat and
 * check, preselects Cuenta 2's card (never the last card), and asks before Cuenta 1's card. "Por
 * platillo" names each dish's seat. Seats are a setting of the shared mock location, so the test
 * holds the location lock while they are on; its table, dishes and tablet are its own, and its
 * dishes leave the menu at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];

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

async function makeDish(page: Page, base: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `${base} ${Math.random().toString(36).slice(2, 7)}`;
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

/** Taps a dish and waits for the menu to count it, so the next tap lands on a settled screen. */
async function add(page: Page, dish: string, count: number): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(menu(page).getByText(`${String(count)} en el pedido`)).toBeAttached();
}

/**
 * Charges check `seq` by card, the whole of it, and waits for the money to land. The last check
 * left opens on its own (a paid check is not offered), so `pick` is false for it.
 */
async function payCheck(page: Page, seq: number, amount: string, pick = true): Promise<void> {
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const sheet = pay(page);
  if (pick) {
    await sheet
      .getByRole('group', { name: 'Cuenta' })
      .getByRole('button', { name: new RegExp(`^Cuenta ${String(seq)}`) })
      .click();
  }
  await expect(sheet.getByLabel('Monto a cobrar')).toHaveValue(amount);
  await expect(sheet.getByRole('radio', { name: 'Tarjeta' })).toBeEnabled();
  await sheet.getByRole('radio', { name: 'Tarjeta' }).check();
  const charge = sheet.getByRole('button', { name: `Cobrar $${amount}` });
  await expect(charge).toBeEnabled();
  await charge.click();
  await expect(
    page.getByTestId('closed-notice').or(page.getByTestId('pay-left')).first(),
  ).toBeVisible();
  if (await page.getByRole('button', { name: 'Listo' }).isVisible()) {
    await page.getByRole('button', { name: 'Listo' }).click();
  }
  await expect(sheet).toHaveCount(0);
}

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});

test("a refund on a family check names seat and check and goes back on that check's card (#2019)", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1180, height: 820 });
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      const label = await giveOwnTable(page);
      const coca = await makeDish(page, 'Coca-Cola', 3000);
      const agua = await makeDish(page, 'Agua mineral', 4000);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await tile(page, label).click();
      await page.getByRole('button', { name: '4 personas' }).click();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

      // One drink a seat: three Coca-Colas and a water.
      for (const [index, dish] of [coca, coca, coca, agua].entries()) {
        await strip(page)
          .getByRole('button', { name: `Asiento ${String(index + 1)}` })
          .click();
        await add(page, dish, index < 3 ? index + 1 : 1);
      }
      await expect(ticket(page).locator('.pos-tline')).toHaveCount(4, { timeout: 30_000 });
      await expect(page.getByTestId('order-total')).toHaveText('$130.00');
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(ticket(page)).toContainText('Todo enviado');

      // Dividir cuenta, Por platillo: each row names its seat; seats 3 and 4 go to Cuenta 2.
      const divide = page.getByRole('button', { name: 'Dividir cuenta' });
      await expect(divide).toBeEnabled();
      await divide.click();
      const split = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await split.getByRole('radio', { name: 'Por platillo' }).click();
      const rows = split.locator('.pos-split-lines > li');
      await expect(rows.getByTestId('split-dish-seat')).toHaveText([
        'Asiento 1',
        'Asiento 2',
        'Asiento 3',
        'Asiento 4',
      ]);
      for (const seat of ['Asiento 3', 'Asiento 4']) {
        await rows
          .filter({ has: page.getByTestId('split-dish-seat').getByText(seat, { exact: true }) })
          .getByRole('radio', { name: 'Cuenta 2' })
          .click();
      }
      await split.getByRole('button', { name: 'Dividir', exact: true }).click();
      await expect(split).toBeHidden();

      await payCheck(page, 1, '60.00');
      await payCheck(page, 2, '70.00', false);
      await floorDrawn(page);
      await page.getByTestId('closed-checks').locator('.pos-card', { hasText: label }).click();
      await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();

      await page.getByRole('button', { name: 'Devolver un platillo' }).click();
      const sheet = page.getByRole('dialog', { name: /^Devolver un platillo de / });
      await expect(sheet).toBeVisible();
      // Each dish says its seat and check, by check; each payment its check; none chosen yet.
      const dishes = sheet.getByTestId('refund-dish');
      await expect(dishes.locator('small')).toHaveText([
        'Asiento 1 · Cuenta 1',
        'Asiento 2 · Cuenta 1',
        'Asiento 3 · Cuenta 2',
        'Asiento 4 · Cuenta 2',
      ]);
      const cardOne = sheet.getByRole('radio', { name: 'Tarjeta $60.00 Cuenta 1' });
      const cardTwo = sheet.getByRole('radio', { name: 'Tarjeta $70.00 Cuenta 2' });
      await expect(cardOne).not.toBeChecked();
      await expect(cardTwo).not.toBeChecked();

      // Seat 3's Coca-Cola preselects Cuenta 2's card, never the last card by itself.
      await dishes.filter({ hasText: 'Asiento 3 · Cuenta 2' }).click();
      await expect(cardTwo).toBeChecked();
      await sheet.getByRole('radio', { name: 'Se cobró de más' }).click();

      // Cuenta 1's card asks first, and the pad waits; Cambiar goes back to Cuenta 2's.
      await cardOne.click();
      const ask = sheet.getByTestId('refund-other-check');
      await expect(ask).toContainText(
        'Este platillo se cobró en la Cuenta 2 (Tarjeta $70.00). ¿Devolver en Tarjeta $60.00 de la Cuenta 1?',
      );
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'false');
      await ask.getByRole('button', { name: 'Cambiar' }).click();
      await expect(ask).toHaveCount(0);
      await expect(cardTwo).toBeChecked();

      await expect(sheet.getByTestId('refund-amount')).toHaveText(
        'Se devuelven $30.00 a la tarjeta',
      );
      const marisol = sheet.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(page.getByTestId('refund-done')).toContainText('Devuelve $30.00');
      await page.getByTestId('refund-listo').click();
      await expect(sheet).toHaveCount(0);

      // The refund sits under Cuenta 2's $70.00 card payment, not Cuenta 1's.
      const payments = page
        .getByRole('region', { name: 'Cobros de la cuenta' })
        .getByRole('listitem');
      await expect(payments.filter({ hasText: '$70.00' }).getByTestId('payment-refund')).toHaveText(
        new RegExp(`^Devuelto \\$30\\.00 de Tarjeta · 1 ${coca}$`),
      );
      await expect(
        payments.filter({ hasText: '$60.00' }).getByTestId('payment-refund'),
      ).toHaveCount(0);

      // Seat 4's water back on Cuenta 1's card: "Sí, devolver ahí" lets it, and it lands there.
      await page.getByRole('button', { name: 'Devolver un platillo' }).click();
      await expect(sheet).toBeVisible();
      await sheet.getByTestId('refund-dish').filter({ hasText: 'Asiento 4 · Cuenta 2' }).click();
      await expect(cardTwo).toBeChecked();
      await sheet.getByRole('radio', { name: 'Otro motivo' }).click();
      await cardOne.click();
      await expect(ask).toContainText(
        'Este platillo se cobró en la Cuenta 2 (Tarjeta $70.00). ¿Devolver en Tarjeta $60.00 de la Cuenta 1?',
      );
      await ask.getByRole('button', { name: 'Sí, devolver ahí' }).click();
      await expect(ask).toHaveCount(0);
      await expect(cardOne).toBeChecked();
      await expect(sheet.getByTestId('refund-amount')).toHaveText(
        'Se devuelven $40.00 a la tarjeta',
      );
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(page.getByTestId('refund-done')).toContainText('Devuelve $40.00');
      await page.getByTestId('refund-listo').click();
      await expect(sheet).toHaveCount(0);
      await expect(payments.filter({ hasText: '$60.00' }).getByTestId('payment-refund')).toHaveText(
        new RegExp(`^Devuelto \\$40\\.00 de Tarjeta · 1 ${agua}$`),
      );
    } finally {
      await setSeats(page, url, false);
    }
  });
});

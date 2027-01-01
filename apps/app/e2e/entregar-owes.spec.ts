import { type BrowserContext, expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  openPay,
  pairByLink,
  tapDish,
  tapInBag,
  typePin,
  unfold,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #2168 (proposed, recommended default): Beto charges a take-out's $160.00 tacos and closes it
 * while Ana's tablet, offline, adds an $85.00 gringa to the same bag. Its card in "Para llevar"
 * then says "Falta cobrar $85.00", and Entregar asks once. On one bag "Cobrar" reopens it (a
 * manager's PIN) and charges the $85.00; once paid, Entregar asks nothing. On another, "Entregar
 * sin cobrar" hands it out and the bill stays owing in "Cuentas cerradas" and on the corte.
 *
 * Its own tablets, shift, names and dishes; the dishes it adds to the shared menu are switched off
 * after.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const guestName = (base: string) => `${base}${Math.random().toString(36).slice(2, 6)}`;
const made: string[] = [];
const opened: BrowserContext[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const pickup = (page: Page, guest: string) =>
  page.getByTestId('pickup-row').locator('li.pos-pickup', { hasText: guest });
const askOf = (page: Page) =>
  page.getByRole('dialog', { name: 'Falta cobrar $85.00. ¿Cobrar ahora o entregar sin cobrar?' });

async function makeKitchenDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

async function addDish(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}

async function sendOrder(page: Page): Promise<void> {
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
}

async function toMesas(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);
}

/** A named take-out with `dish`, sent to the kitchen; the tablet stays on it. */
async function takeout(page: Page, guest: string, dish: string): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Para llevar' })
    .click();
  await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
  await page.getByRole('textbox', { name: 'Nombre' }).fill(guest);
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('dialog', { name: 'Nombre del pedido' })).toHaveCount(0);
  await addDish(page, dish);
  await sendOrder(page);
  await expect(page.getByRole('button', { name: 'Reimprimir comanda · Cocina' })).toBeVisible();
}

/** Cobrar `amount`, Exacto, and back on Mesas from the closed bill. */
async function chargeExact(page: Page, amount: string): Promise<void> {
  await openPay(page, page.getByRole('button', { name: `Cobrar ${amount}` }));
  await page
    .getByRole('dialog', { name: 'Cobrar' })
    .getByRole('button', { name: 'Exacto', exact: true })
    .click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await floorDrawn(page);
}

/**
 * Beto sells `guest` the tacos; Ana's tablet opens the bag, goes offline and adds the gringa;
 * Beto charges the $160.00 he sees; Ana is back online. Ends with the card saying it still owes.
 */
async function owingBag(
  cashier: Page,
  waiter: Page,
  guest: string,
  dishes: { tacos: string; gringa: string },
): Promise<void> {
  await takeout(cashier, guest, dishes.tacos);
  await toMesas(waiter);
  const onWaiter = waiter.locator('.pos-elsewhere .pos-card', { hasText: guest });
  await expect(onWaiter.first()).toBeAttached({ timeout: 45_000 });
  await unfold(waiter, onWaiter);
  await onWaiter.first().click();
  await waiter
    .getByRole('dialog', { name: `${guest} · Para llevar` })
    .getByRole('button', { name: 'Seguir pedido' })
    .click();
  await expect(waiter.getByTestId('order-total')).toHaveText('$160.00');
  await waiter.context().setOffline(true);
  await addDish(waiter, dishes.gringa);
  await sendOrder(waiter);
  await chargeExact(cashier, '$160.00');
  const card = pickup(cashier, guest);
  await unfold(cashier, card);
  await expect(card).toContainText('Pagado · Efectivo');
  await waiter.context().setOffline(false);
  await expect(card.getByTestId('pickup-due')).toHaveText('Falta cobrar $85.00', {
    timeout: 60_000,
  });
}

test.describe('Entregar on a take-out that still owes asks once (#2168)', () => {
  test.afterEach(async ({ page }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    for (const id of made.splice(0)) {
      await page.request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('Cobrar charges what is owed, then Entregar asks nothing; Entregar sin cobrar leaves it owing for the manager', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const dishes = { tacos: unique('Tacos Entrega'), gringa: unique('Gringa Entrega') };
    const [charged, leaves] = [guestName('Cobra'), guestName('Debe')];
    await makeKitchenDish(page, dishes.tacos, 16000);
    await makeKitchenDish(page, dishes.gringa, 8500);

    // Beto, the cashier, with his own $100.00 drawer; Ana, a waiter, on her own tablet.
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByLabel('Fondo de caja').fill('100');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await toMesas(page);
    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
      viewport: { width: 1024, height: 768 },
    });
    opened.push(context);
    const waiter = await context.newPage();
    await pairByLink(waiter);
    await enter(waiter, 'Ana', '3333');
    await floorDrawn(waiter);

    // 1. Cobrar: the closed bill is reopened first. Closing that sheet leaves it closed.
    await owingBag(page, waiter, charged, dishes);
    await tapInBag(page, pickup(page, charged), 'pickup-hand-out');
    await expect(askOf(page).getByRole('button', { name: 'Entregar sin cobrar' })).toBeVisible();
    await askOf(page).getByRole('button', { name: 'Cobrar', exact: true }).click();
    const reopen = page.getByRole('dialog', { name: /^Reabrir la cuenta / });
    await expect(reopen).toBeVisible();
    await reopen.getByRole('button', { name: 'Cerrar' }).click();
    await expect(reopen).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Cobrar' })).toHaveCount(0);
    await expect(page.getByTestId('closed-account').getByTestId('closed-due')).toContainText(
      'Falta cobrar $85.00',
    );
    await toMesas(page);
    await unfold(page, pickup(page, charged));
    await expect(pickup(page, charged).getByTestId('pickup-due')).toHaveText('Falta cobrar $85.00');

    // With a manager's PIN it reopens, and Cobrar opens by itself for the $85.00 still owed.
    await tapInBag(page, pickup(page, charged), 'pickup-hand-out');
    await askOf(page).getByRole('button', { name: 'Cobrar', exact: true }).click();
    await reopen.getByRole('radio', { name: 'El cliente pidió algo más' }).click();
    await reopen.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(reopen).toHaveCount(0);
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await expect(pay.getByRole('button', { name: 'Cobrar $85.00' })).toBeVisible();
    await pay.getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    await page.getByRole('button', { name: 'Listo' }).click();
    await floorDrawn(page);

    // Paid now: Entregar goes with one tap, no question.
    await unfold(page, pickup(page, charged));
    await expect(pickup(page, charged).getByTestId('pickup-due')).toHaveCount(0);
    await tapInBag(page, pickup(page, charged), 'pickup-hand-out');
    await expect(page.getByTestId('pickup-note')).toHaveText(
      `${charged} · Para llevar: entregado.`,
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 2. Entregar sin cobrar: handed out, the bill stays owing for the manager.
    await owingBag(page, waiter, leaves, dishes);
    await tapInBag(page, pickup(page, leaves), 'pickup-hand-out');
    await askOf(page).getByRole('button', { name: 'Entregar sin cobrar' }).click();
    await expect(page.getByTestId('pickup-note')).toHaveText(
      `${leaves} · Para llevar: entregado sin cobrar. Falta cobrar $85.00; queda en Cuentas cerradas y en el corte.`,
    );
    await expect(pickup(page, leaves)).toHaveCount(0);
    const closed = page.getByTestId('closed-checks').locator('li', { hasText: leaves });
    await expect(closed.getByTestId('closed-check-due')).toHaveText('Falta cobrar $85.00');
    await expect(closed).toContainText('Entregada a las');

    // The corte lists the bag that went out owing, and only that one.
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    const openAsk = page.getByRole('dialog', { name: /¿Cerrar el turno de todos modos\?/ });
    await expect(count.or(openAsk)).toBeVisible();
    if (await openAsk.isVisible()) {
      await openAsk.getByRole('button', { name: 'Cerrar de todos modos' }).click();
    }
    await count.getByLabel('Cuántos $100.00').fill('5');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    const paper = page.getByTestId('cash-ticket');
    await expect(paper).toContainText(/Cuentas cerradas con saldo: 1 ·\s+\$85\.00/);
    await expect(paper).toContainText(new RegExp(`Para llevar · ${leaves}\\s+\\$85\\.00`));
    await expect(paper).toContainText('Entregada sin cobrar');
    await expect(paper).not.toContainText(charged);
  });
});

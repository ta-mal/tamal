import { type BrowserContext, expect, type Page, test } from './base';
import { enter, floorDrawn, openPay, pairByLink, tapDish, tapInBag, unfold } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #2168 (proposed, recommended default): Beto charges a take-out's $160.00 tacos and closes it
 * while Ana's tablet, offline, adds an $85.00 gringa to the same bag. Its card in "Para llevar"
 * then says "Falta cobrar $85.00". Entregar asks once; "Entregar sin cobrar" hands it out and the
 * bill stays owing in "Cuentas cerradas" and on the corte for the manager. A paid bag is handed
 * out with no question.
 *
 * Its own tablets, shift, names and dishes; the dishes it adds to the shared menu are switched off
 * after.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];
const opened: BrowserContext[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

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

/** Cobrar, Exacto, and back on Mesas from the closed bill. */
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

  test('an owing bag asks, Entregar sin cobrar leaves it owing for the manager; a paid bag does not ask', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const [tacos, gringa] = [unique('Tacos Entrega'), unique('Gringa Entrega')];
    const owes = `Debe${Math.random().toString(36).slice(2, 6)}`;
    const paid = `Pago${Math.random().toString(36).slice(2, 6)}`;
    await makeKitchenDish(page, tacos, 16000);
    await makeKitchenDish(page, gringa, 8500);

    // Beto, the cashier, with his own $100.00 drawer.
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByLabel('Fondo de caja').fill('100');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Mesas' }).click();
    await floorDrawn(page);
    await takeout(page, owes, tacos);

    // Ana's tablet opens the same bag, loses the network and adds the gringa.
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
    const onWaiter = waiter.locator('.pos-elsewhere .pos-card', { hasText: owes });
    await expect(onWaiter.first()).toBeAttached({ timeout: 45_000 });
    await unfold(waiter, onWaiter);
    await onWaiter.first().click();
    await waiter
      .getByRole('dialog', { name: `${owes} · Para llevar` })
      .getByRole('button', { name: 'Seguir pedido' })
      .click();
    await expect(waiter.getByTestId('order-total')).toHaveText('$160.00');
    await context.setOffline(true);
    await addDish(waiter, gringa);
    await sendOrder(waiter);

    // Beto, who never saw it, charges $160.00: the bag waits in "Para llevar", paid.
    await chargeExact(page, '$160.00');
    const card = page.getByTestId('pickup-row').locator('li.pos-pickup', { hasText: owes });
    await unfold(page, card);
    await expect(card).toContainText('Pagado · Efectivo');
    await context.setOffline(false);

    // The gringa reaches the server and Beto's tablet: the card says what is still owed.
    await expect(card.getByTestId('pickup-due')).toHaveText('Falta cobrar $85.00', {
      timeout: 60_000,
    });

    // Entregar asks once; "Entregar sin cobrar" hands it out and leaves it owing.
    await tapInBag(page, card, 'pickup-hand-out');
    const ask = page.getByRole('dialog', {
      name: 'Falta cobrar $85.00. ¿Cobrar ahora o entregar sin cobrar?',
    });
    await expect(ask).toBeVisible();
    await expect(ask.getByRole('button', { name: 'Cobrar', exact: true })).toBeVisible();
    await ask.getByRole('button', { name: 'Entregar sin cobrar' }).click();
    await expect(page.getByTestId('pickup-note')).toHaveText(
      `${owes} · Para llevar: entregado sin cobrar. Falta cobrar $85.00; queda en Cuentas cerradas y en el corte.`,
    );
    await expect(
      page.getByTestId('pickup-row').locator('li.pos-pickup', { hasText: owes }),
    ).toHaveCount(0);
    const closed = page.getByTestId('closed-checks').locator('li', { hasText: owes });
    await expect(closed.getByTestId('closed-check-due')).toHaveText('Falta cobrar $85.00');
    await expect(closed).toContainText('Entregada a las');

    // A paid bag goes with one tap, no question.
    await takeout(page, paid, tacos);
    await chargeExact(page, '$160.00');
    const paidCard = page.getByTestId('pickup-row').locator('li.pos-pickup', { hasText: paid });
    await tapInBag(page, paidCard, 'pickup-hand-out');
    await expect(page.getByTestId('pickup-note')).toHaveText(`${paid} · Para llevar: entregado.`);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The corte lists the bag that went out owing, for the manager.
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    const openAsk = page.getByRole('dialog', { name: /¿Cerrar el turno de todos modos\?/ });
    await expect(count.or(openAsk)).toBeVisible();
    if (await openAsk.isVisible()) {
      await openAsk.getByRole('button', { name: 'Cerrar de todos modos' }).click();
    }
    await count.getByLabel('Cuántos $100.00').fill('4');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    const paper = page.getByTestId('cash-ticket');
    await expect(paper).toContainText(/Cuentas cerradas con saldo: 1 ·\s+\$85\.00/);
    await expect(paper).toContainText(new RegExp(`Para llevar · ${owes}\\s+\\$85\\.00`));
    await expect(paper).toContainText('Entregada sin cobrar');
  });
});

import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  tapInBag,
  unfold,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"): Mariana pays a
 * takeout by transfer before pickup. It stays near the top of Mesas, in "Para llevar", with the
 * kitchen's state ("En cocina", then "Listo" once the cook marks it); "+ Agregar" adds a beer as a
 * bill of its own, paid in cash, with no manager PIN and without reopening the paid bill; one tap
 * on "Entregar" sends both to "Cuentas cerradas". The corte adds up: $160 + $45 = $205.
 *
 * The test's own tablet, shift, dishes and name; its sales stay on the tablet (nothing it sells
 * reaches the shared mock), and the dishes it adds to the shared menu are switched off after.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string, price: number, kind: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === kind,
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

async function openMesas(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);
}

/** Back on Mesas from a closed bill ("Listo" on the closed notice). */
async function closedBackToMesas(page: Page): Promise<void> {
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await floorDrawn(page);
}

test.describe('a takeout paid before pickup stays in "Para llevar" until Entregar (#1817)', () => {
  test.afterEach(async ({ page }) => {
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

  test('transfer first, Listo from Cocina, a cash beer with + Agregar, Entregar, the corte adds up', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const tacos = unique('Tacos Lucia');
    const beer = unique('Cerveza');
    const guest = `Lucia${Math.random().toString(36).slice(2, 6)}`;
    await makeDish(page, tacos, 16000, 'kitchen');
    await makeDish(page, beer, 4500, 'bar');
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');

    // Her own drawer: $100.00 float.
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByLabel('Fondo de caja').fill('100');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await openMesas(page);

    // The takeout, named, sent, paid by transfer before pickup.
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
    await page.getByRole('textbox', { name: 'Nombre' }).fill(guest);
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByRole('dialog', { name: 'Nombre del pedido' })).toHaveCount(0);
    await addDish(page, tacos);
    await expect(page.getByTestId('order-total')).toHaveText('$160.00');
    await page
      .getByRole('region', { name: 'Pedido', exact: true })
      .getByRole('button', { name: /^Enviar/ })
      .click();
    // A takeout stays on its order after Enviar: Cobrar is right there.
    await expect(page.getByRole('button', { name: 'Reimprimir comanda · Cocina' })).toBeVisible();
    await openPay(page, page.getByRole('button', { name: 'Cobrar $160.00' }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByRole('radio', { name: 'Transferencia' }).check();
    await pay.getByLabel('Clave de rastreo de la transferencia').fill('MBAN01002312270012345678');
    await pay.getByRole('button', { name: 'Cobrar $160.00' }).click();
    await closedBackToMesas(page);

    // On Mesas: in "Para llevar", paid, cooking; not in "Sin mesa" nor in "Cuentas cerradas".
    const row = page.getByTestId('pickup-row');
    const card = row.locator('li.pos-pickup', { hasText: guest });
    // Other tests' bags on the shared mock may fold it behind "Ver todos".
    await unfold(page, card);
    await expect(card).toContainText('Pagado · Transferencia');
    await expect(card.getByTestId('pickup-kitchen')).toContainText('En cocina');
    await expect(page.locator('.pos-elsewhere .pos-card', { hasText: guest })).toHaveCount(0);
    await expect(page.getByTestId('closed-checks').filter({ hasText: guest })).toHaveCount(0);
    // Near the top: above the first area's tables.
    const cardBox = await card.boundingBox();
    const areaBox = await page.locator('.pos-tables').first().boundingBox();
    expect(cardBox?.y ?? 9999).toBeLessThan(areaBox?.y ?? 0);

    // The cook marks it Listo: the card says so.
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    const ticket = page.getByTestId('cocina-ticket').filter({ hasText: tacos });
    await expect(ticket).toHaveCount(1);
    await ticket.getByRole('button', { name: /^Listo/ }).click();
    await expect(ticket).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });
    await openMesas(page);
    await unfold(page, card);
    await expect(card.getByTestId('pickup-kitchen')).toHaveText('Listo');

    // She comes and adds a beer: + Agregar, the beer, Cobrar, Exacto. No PIN, no reopening.
    await tapInBag(page, card, 'pickup-add');
    await expect(page.locator('.pos-order-head')).toContainText(guest);
    await addDish(page, beer);
    await expect(page.getByTestId('order-total')).toHaveText('$45.00');
    await openPay(page, page.getByRole('button', { name: 'Cobrar $45.00' }));
    // Nobody is asked for a PIN and the paid bill is not reopened: only the pay sheet is up.
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.getByRole('dialog', { name: 'Cobrar' })).toBeVisible();
    await page
      .getByRole('dialog', { name: 'Cobrar' })
      .getByRole('button', { name: 'Exacto', exact: true })
      .click();
    await closedBackToMesas(page);

    // One card for both bills: $205.00, transfer and cash, still waiting for Entregar.
    await unfold(page, card);
    await expect(card).toContainText('$205.00');
    await expect(card).toContainText('Pagado · Transferencia · Efectivo');
    await expect(card.locator('.pos-folio')).toContainText('+');

    // Entregar: one tap, both go to "Cuentas cerradas", handed over.
    await tapInBag(page, card, 'pickup-hand-out');
    // Both bills went out: the whole-bag note, not the one for a bill reopened meanwhile.
    await expect(page.getByTestId('pickup-note')).toHaveText(`${guest} · Para llevar: entregado.`);
    await expect(row.locator('li.pos-pickup', { hasText: guest })).toHaveCount(0);
    const closed = page.getByTestId('closed-checks').locator('li', { hasText: guest });
    await expect(closed).toHaveCount(2);
    await expect(closed.first()).toContainText('Entregada a las');

    // The corte: $160.00 by transfer, $45.00 in cash, $205.00 sold; the drawer expects $145.00.
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $100.00').fill('1');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-expected')).toHaveText('$145.00');
    const paper = page.getByTestId('cash-ticket');
    await expect(paper).toContainText(/Venta neta \(con IVA\)\s+\$205\.00/);
    await expect(paper).toContainText(/Cuentas cerradas\s+2/);
    await expect(paper).toContainText(/Transferencia \(1\)\s+\$160\.00/);
    await expect(paper).toContainText(/Efectivo \(1\)\s+\$45\.00/);
    await expect(paper).toContainText(/Cuentas reabiertas\s+0/);
  });
});

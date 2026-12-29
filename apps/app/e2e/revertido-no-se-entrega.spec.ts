import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  openPay,
  orderOpened,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { handInRow } from './handInRows';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1824 (proposed, recommended default "revertido-no-se-entrega"; waiter loop round 51): a
 * reverted cash payment is never cash a waiter owes the drawer. Beto (cashier, 2222) opens his
 * drawer with $1,000.00. A waiter of the test's own charges $45.00 in cash at one table and Beto
 * receives it ("Recibir"); she charges $45.00 in cash at another. The guests want card: Beto
 * reopens each bill and reverts the cash with Marisol's PIN (manager, 1111), and charges it by
 * card. Her Mi turno and Beto's "Por entregar" say nothing is hers to hand over; Caja says she
 * handed over $45.00 of a reverted payment; Beto gives it back and the corte says "Cuadra" at
 * $1,000.00. A tablet, a drawer, two tables, a dish and a waiter of the test's own; sales stay on
 * the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const MANAGER = { Authorization: 'Bearer mock-manager' };
const suffix = () => Math.random().toString(36).slice(2, 7);
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const mesasTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mesas' });
const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setCollect(page: Page, url: string, on: boolean) {
  const done = await page.request.patch(url, { headers: OWNER, data: { waiters_collect: on } });
  expect(done.ok()).toBe(true);
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** This test's own team on the shared mock: the waiter it adds is seen only by its browser. */
async function ownTeam(context: BrowserContext): Promise<Record<string, string>> {
  const scope = { 'x-mock-scope': randomUUID() };
  await context.setExtraHTTPHeaders(scope);
  return scope;
}

/** The test's own waiter, with a PIN no demo person has. */
async function addWaiter(
  page: Page,
  scope: Record<string, string>,
  url: string,
  name: string,
  pin: string,
): Promise<string> {
  const location = url.split('/').pop() ?? '';
  const made = await page.request.post('/v1/staff', {
    headers: { ...MANAGER, ...scope },
    data: { display_name: name, role: 'waiter', location_ids: [location], pin },
  });
  expect(made.status()).toBe(201);
  return ((await made.json()) as { id: string }).id;
}

/** The waiter sells the dish at her table and charges it in cash, exact. */
async function soldInCash(page: Page, label: string, dish: string): Promise<void> {
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$45.00');
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(table(page, label)).toContainText('$45.00');
  await table(page, label).click();
  await page.getByRole('button', { name: 'Cobrar $45.00' }).click();
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('button', { name: 'Exacto', exact: true }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
  await floorDrawn(page);
}

/** Beto reopens the closed bill, reverts the cash with Marisol's PIN and charges it by card. */
async function cashToCard(page: Page, label: string): Promise<void> {
  await mesasTab(page).click();
  await floorDrawn(page);
  await page.getByTestId('closed-checks').locator('.pos-card', { hasText: label }).click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reabrir cuenta' }).click();
  const reopen = page.getByRole('dialog', { name: /^Reabrir la cuenta / });
  await expect(reopen).toBeVisible();
  await reopen.getByRole('radio', { name: 'Otro motivo' }).click();
  await reopen.getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(reopen).toHaveCount(0);
  const strip = page.getByRole('region', { name: 'Cobros de la cuenta' });
  await expect(strip).toContainText('Efectivo $45.00');
  await strip.getByRole('button', { name: 'Revertir' }).click();
  const reverse = page.getByRole('dialog', { name: /^Revertir el cobro de Efectivo/ });
  await expect(reverse).toBeVisible();
  await reverse.getByRole('radio', { name: 'El cliente cambió de forma de pago' }).click();
  await reverse.getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(reverse).toHaveCount(0);
  await expect(strip).toContainText('Revertido');
  const charge = ticket(page).getByRole('button', { name: /^Cobrar/ });
  await expect(charge).toBeVisible();
  await openPay(page, charge);
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await pay.getByRole('button', { name: /^Cobrar \$45\.00/ }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
  await floorDrawn(page);
}

test.describe('a reverted cash payment is never cash the waiter owes (#1824)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('cash changed to card: nothing to hand over, Caja names the cash given back, the corte cuadra', async ({
    page,
    context,
  }, info) => {
    test.setTimeout(300_000);
    const scope = await ownTeam(context);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setCollect(page, url, true);
      const waiter = `Lucía ${suffix()}`;
      const pin = String(6000 + Math.floor(Math.random() * 4000));
      const waiterId = await addWaiter(page, scope, url, waiter, pin);
      const dish = `Enchiladas ${suffix()}`;
      const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
      const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
      if (first === undefined) throw new Error('The demo menu has no categories.');
      const made = await page.request.post('/v1/menu/items', {
        headers: OWNER,
        data: { name: dish, category_id: first.id, price: 4500 },
      });
      expect(made.ok()).toBe(true);
      const dishId = ((await made.json()) as { id: string }).id;
      try {
        const received = await giveOwnTable(page);
        const held = await giveOwnTable(page);
        await plugPrinter(page);
        await keepSalesOnTablet(page);
        await pairByLink(page);

        // Beto opens his drawer with $1,000.00.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('1000');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        await lockTablet(page);

        // She charges $45.00 in cash; Beto receives it.
        await enter(page, waiter, pin);
        await soldInCash(page, received, dish);
        await lockTablet(page);
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        const row = handInRow(page, waiter);
        await expect(row).toContainText(`Por entregar: ${waiter} $45.00`);
        await row.getByRole('button', { name: `Recibir el efectivo de ${waiter}` }).click();
        await expect(row).toHaveCount(0);
        await lockTablet(page);

        // She charges $45.00 more in cash and holds it: her Mi turno says so.
        await enter(page, waiter, pin);
        await soldInCash(page, held, dish);
        await mineTab(page).click();
        await expect(page.getByTestId('mine-sales')).toBeVisible();
        await expect(page.getByTestId('mine-hand-in-amount')).toContainText('$45.00');
        await lockTablet(page);

        // The guests want card: Beto changes both, with Marisol's PIN.
        await enter(page, 'Beto', '2222');
        await cashToCard(page, held);
        await cashToCard(page, received);

        // Nothing is hers to hand over; Caja names the $45.00 the drawer gives back.
        await cajaTab(page).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        await expect(page.getByTestId('cash-reverted-hand-in')).toHaveCount(1);
        await expect(handInRow(page, waiter)).toHaveCount(0);
        await expect(page.getByTestId('cash-reverted-hand-in')).toHaveText(
          `${waiter} entregó $45.00 de un cobro revertido: devuélvelo o regístralo como ajuste.`,
        );
        await page
          .getByTestId('cash-reverted-hand-ins')
          .screenshot({ path: info.outputPath('caja-revertido.png') });
        await lockTablet(page);
        await enter(page, waiter, pin);
        await floorDrawn(page);
        await mineTab(page).click();
        await expect(page.getByTestId('mine-sales')).toBeVisible();
        await expect(page.getByTestId('mine-hand-in-amount')).toHaveCount(0);
        await lockTablet(page);

        // Beto gave the $45.00 back: the drawer holds its float, and the corte cuadra.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByRole('button', { name: 'Cerrar turno' }).click();
        const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
        await expect(counting).toBeVisible();
        await counting.getByLabel('Cuántos $500.00').fill('2');
        await expect(counting.getByTestId('counted-total')).toContainText('$1,000.00');
        await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
        await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
      } finally {
        await page.request.delete(`/v1/menu/items/${dishId}`, { headers: OWNER });
        await page.request.delete(`/v1/staff/${waiterId}`, { headers: { ...MANAGER, ...scope } });
        await setCollect(page, url, false);
      }
    });
  });
});

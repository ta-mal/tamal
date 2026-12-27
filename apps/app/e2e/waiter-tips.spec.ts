import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { handInRow, tipsOnRow } from './handInRows';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1576 (proposed, recommended default "propina-tuya"): where waiters collect, a waiter keeps her
 * cash tips and hands in only the cash for her sales; the cashier's one "Recibir" also pays her
 * card tips from the drawer. Beto opens this tablet's shift; Ana (PIN 3333) charges $137.00 in
 * cash with a $13.00 tip at her table, then $137.00 by card with a $20.00 tip at the same table.
 * Her Mi turno: "Entrega $137.00 al cajero (tus ventas en efectivo)", her cash tips "son tuyas",
 * her card tips "te las paga el cajero al recibir". Beto's Caja says, before the tap, the card
 * tips "Recibir" pays; after it the drawer lists the payout and her Mi turno says "ya te las
 * pagó". The mock is shared and never reset: Ana's tips are read before and after, as deltas,
 * and Caja's list is the location's (#1754): only Ana's row is read, and the payout is checked
 * against every tip her row says the tap pays (other specs may have left her some).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });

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

/** What the native shell does: takes every document, so a send returns to Mesas. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** "$1,234.50" to 123450. */
function centavosOf(text: string | null): number {
  const found = /\$([\d,]+)\.(\d{2})/.exec(text ?? '');
  if (found === null) throw new Error(`No amount in "${text ?? ''}"`);
  return Number(`${(found[1] ?? '').replaceAll(',', '')}${found[2] ?? ''}`);
}

/** Ana's Mi turno, settled: what each line of her hand-in card says (0 for a line it lacks). */
async function mine(page: Page) {
  await mineTab(page).click();
  await expect(page.getByTestId('mine-sales')).toBeVisible();
  const read = async (id: string) => {
    const line = page.getByTestId(id);
    return (await line.count()) === 0 ? 0 : centavosOf(await line.textContent());
  };
  return {
    toHandIn: await read('mine-hand-in-amount'),
    cashTips: await read('mine-cash-tips'),
    cardOwed: await read('mine-card-tips-owed'),
    cardPaid: await read('mine-card-tips-paid'),
    // #1632: the demo's cash tips taken at the register on her tables, paid in the same tap
    drawerOwed: await read('mine-drawer-tips-owed'),
  };
}

/** Ana sells the dish at her table and charges it, with a typed tip. */
async function sells(page: Page, label: string, dish: string, how: 'cash' | 'card', tip: string) {
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$137.00');
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(table(page, label)).toContainText('$137.00');
  await table(page, label).click();
  await page.getByRole('button', { name: 'Cobrar $137.00' }).click();
  const sheet = pay(page);
  await expect(sheet).toBeVisible();
  if (how === 'card') await sheet.getByRole('radio', { name: 'Tarjeta' }).check();
  await sheet.getByRole('button', { name: 'Otra', exact: true }).click();
  await sheet.getByLabel('Monto de la propina').fill(tip);
  const notice = page.getByTestId('closed-notice');
  if (how === 'cash') {
    // the one-tap exact payment closes the sheet by itself
    await sheet.getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(notice).toContainText('Cuenta cerrada');
  } else {
    await sheet.getByLabel(/Últimos 4 dígitos/).fill('4242');
    await sheet.getByRole('button', { name: /^Cobrar \$157\.00/ }).click();
    await expect(notice).toContainText('Cuenta cerrada');
    await expect(notice).not.toContainText('Imprimiendo el recibo');
    await page.getByRole('button', { name: 'Listo' }).click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
}

for (const [name, viewport] of [
  ['phone 390x844', { width: 390, height: 844 }],
  ['tablet 1280x800', { width: 1280, height: 800 }],
] as const) {
  test.describe(`a waiter keeps her cash tips; Recibir pays her card tips, ${name} (#1576)`, () => {
    test.use({ viewport });

    test('Mi turno says whose tips are whose; one Recibir takes her sale cash and pays her card tips', async ({
      page,
    }, info) => {
      test.setTimeout(300_000);
      await withLocationLock(async () => {
        const url = await locationUrl(page);
        await setCollect(page, url, true);
        try {
          const label = await giveOwnTable(page);
          const dish = unique('Costilla');
          const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
          const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
          if (first === undefined) throw new Error('The demo menu has no categories.');
          const made = await page.request.post('/v1/menu/items', {
            headers: OWNER,
            data: { name: dish, category_id: first.id, price: 13700 },
          });
          expect(made.ok()).toBe(true);
          const dishId = ((await made.json()) as { id: string }).id;
          try {
            await plugPrinter(page);
            await keepSalesOnTablet(page);
            await pairByLink(page);

            // Beto opens the shift on this tablet.
            await enter(page, 'Beto', '2222');
            await cajaTab(page).click();
            await page.getByLabel('Fondo de caja').fill('1000');
            await page.getByRole('button', { name: 'Abrir turno' }).click();
            await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
            await lockTablet(page);

            // Ana: $137.00 in cash with a $13.00 tip, then $137.00 by card with a $20.00 tip.
            await enter(page, 'Ana', '3333');
            await floorDrawn(page);
            const before = await mine(page);
            await sells(page, label, dish, 'cash', '13');
            await sells(page, label, dish, 'card', '20');

            const after = await mine(page);
            expect(after.toHandIn).toBe(before.toHandIn + 13700); // the sale, not the tip
            expect(after.cashTips).toBe(before.cashTips + 1300);
            expect(after.cardOwed).toBe(before.cardOwed + 2000);
            const card = page.getByTestId('mine-hand-in');
            await expect(card).toContainText('al cajero');
            await expect(card).toContainText('(tus ventas en efectivo)');
            await expect(page.getByTestId('mine-cash-tips')).toContainText('son tuyas');
            await expect(page.getByTestId('mine-card-tips-owed')).toContainText(
              'te las paga el cajero al recibir',
            );
            await card.screenshot({ path: info.outputPath('mi-turno-before.png') });
            await lockTablet(page);

            // Beto's Caja says, before the tap, the card tips Recibir pays her.
            await enter(page, 'Beto', '2222');
            await cajaTab(page).click();
            const row = handInRow(page, 'Ana');
            await expect(row).toHaveCount(1);
            await expect(row).toContainText('Por entregar: Ana $137.00');
            const tips = row.getByTestId('cash-handin-tips');
            await expect(tips).toContainText('propinas con tarjeta');
            expect(centavosOf(await tips.textContent())).toBe(after.cardOwed);
            // #1632: and the cash tips taken at the register on her tables, as her Mi turno says
            const atRegister = row.getByTestId('cash-handin-cash-tips');
            expect(
              (await atRegister.count()) === 0 ? 0 : centavosOf(await atRegister.textContent()),
            ).toBe(after.drawerOwed);
            await row.screenshot({ path: info.outputPath('caja-row.png') });
            const pays = await tipsOnRow(row);
            await row.getByRole('button', { name: 'Recibir el efectivo de Ana' }).click();
            await expect(row).toHaveCount(0);
            await expect(
              page.getByTestId('cash-row').filter({ hasText: 'Entrega de mesero' }),
            ).toContainText('$137.00');
            // #1632: the payout's line names no method (it may pay cash tips too)
            const paid = page
              .getByTestId('cash-row')
              .filter({ hasText: 'Propinas pagadas a mesero' });
            await expect(paid).toContainText(
              `$${(pays / 100).toLocaleString('en-US', {
                minimumFractionDigits: 2,
              })}`,
            );
            await expect(paid.getByRole('button', { name: 'Corregir' })).toHaveCount(0);
            await lockTablet(page);

            // Her Mi turno: nothing to hand in, her card tips paid.
            await enter(page, 'Ana', '3333');
            await floorDrawn(page);
            const done = await mine(page);
            // the tap took her sale's cash (and any of hers another open shift held, #1511)
            expect(done.toHandIn).toBeLessThanOrEqual(before.toHandIn);
            expect(done.cardOwed).toBe(0);
            expect(done.cardPaid).toBe(before.cardPaid + after.cardOwed);
            await expect(page.getByTestId('mine-card-tips-paid')).toContainText('ya te las pagó');
            await page
              .getByTestId('mine-hand-in')
              .screenshot({ path: info.outputPath('mi-turno-after.png') });
          } finally {
            await page.request.delete(`/v1/menu/items/${dishId}`, { headers: OWNER });
          }
        } finally {
          await setCollect(page, url, false);
        }
      });
    });
  });
}

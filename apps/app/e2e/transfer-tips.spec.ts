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
 * #1708 (proposed, recommended default "spei-caja", waiter loop r27): where waiters collect, a tip
 * a guest paid by transfer (SPEI) is the waiter's like a card tip. Ana (PIN 3333) charges her own
 * table by Transferencia, $155.00 with a $15.50 tip. Her Mi turno says "Propinas por
 * transferencia: ..., te las paga el cajero al recibir"; Beto (PIN 2222, a cashier who counts
 * blind) sees it on her row in Caja, with no figure of what the drawer holds, and one tap pays it
 * from the drawer; then her line reads "ya te las pagó". The tablet keeps its sales (its pushes
 * fail on purpose), so the shared mock is untouched; the amounts are read as deltas all the same.
 * Caja's list is the location's (#1754): only Ana's row is read, and the payout is checked
 * against every tip her row says the tap pays (other specs may have left her some).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const mesasTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mesas' });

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

/** Ana's Mi turno, settled: her transfer tips owed and paid (0 for a line it lacks). */
async function mine(page: Page) {
  await mineTab(page).click();
  await expect(page.getByTestId('mine-sales')).toBeVisible();
  const read = async (id: string) => {
    const line = page.getByTestId(id);
    return (await line.count()) === 0 ? 0 : centavosOf(await line.textContent());
  };
  return {
    owed: await read('mine-transfer-tips-owed'),
    paid: await read('mine-transfer-tips-paid'),
  };
}

for (const [name, viewport] of [
  ['phone 390x844', { width: 390, height: 844 }],
  ['tablet 1024x768', { width: 1024, height: 768 }],
] as const) {
  test.describe(`a tip paid by transfer is owed to the waiter, ${name} (#1708)`, () => {
    test.use({ viewport });

    test('Mi turno and Caja say who pays it; one tap pays it from the drawer', async ({
      page,
    }, info) => {
      test.setTimeout(300_000);
      await withLocationLock(async () => {
        const url = await locationUrl(page);
        await setCollect(page, url, true);
        try {
          const label = await giveOwnTable(page);
          const dish = unique('Arrachera');
          const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
          const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
          if (first === undefined) throw new Error('The demo menu has no categories.');
          const made = await page.request.post('/v1/menu/items', {
            headers: OWNER,
            data: { name: dish, category_id: first.id, price: 15500 },
          });
          expect(made.ok()).toBe(true);
          const dishId = ((await made.json()) as { id: string }).id;
          try {
            await plugPrinter(page);
            await keepSalesOnTablet(page);
            await pairByLink(page);

            // Beto opens the shift on this register.
            await enter(page, 'Beto', '2222');
            await cajaTab(page).click();
            await page.getByLabel('Fondo de caja').fill('1000');
            await page.getByRole('button', { name: 'Abrir turno' }).click();
            await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
            await lockTablet(page);

            // Ana sends the dish at her table and charges it by transfer with a $15.50 tip.
            await enter(page, 'Ana', '3333');
            await floorDrawn(page);
            const before = await mine(page);
            await mesasTab(page).click();
            await floorDrawn(page);
            await table(page, label).click();
            await orderOpened(page);
            const menu = page.getByRole('region', { name: 'Menú', exact: true });
            await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
            await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
            await expect(page.getByTestId('order-total')).toHaveText('$155.00');
            await page
              .getByRole('region', { name: 'Pedido', exact: true })
              .getByRole('button', { name: /^Enviar/ })
              .click();
            await expect(table(page, label)).toContainText('$155.00');
            await table(page, label).click();
            await orderOpened(page);
            await page.getByRole('button', { name: 'Cobrar $155.00' }).click();
            const sheet = page.getByRole('dialog', { name: 'Cobrar' });
            await expect(sheet).toBeVisible();
            await sheet.getByRole('radio', { name: 'Transferencia' }).check();
            await sheet.getByRole('button', { name: 'Otra', exact: true }).click();
            await sheet.getByLabel('Monto de la propina').fill('15.50');
            await sheet
              .getByLabel('Clave de rastreo de la transferencia')
              .fill('MBAN01002312270012345678');
            await sheet.getByRole('button', { name: /^Cobrar \$/ }).click();
            const charged = page.getByRole('dialog', { name: 'Cobrado' });
            await expect(charged).toContainText('Incluye propina $15.50');
            await expect(charged).toContainText('Cuenta cerrada');
            await charged.getByRole('button', { name: 'Cerrar' }).click();
            await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

            // Her Mi turno: the cashier pays her transfer tip.
            const owed = await mine(page);
            expect(owed.owed).toBe(before.owed + 1550);
            const line = page.getByTestId('mine-transfer-tips-owed');
            await expect(line).toContainText('Propinas por transferencia');
            await expect(line).toContainText('te las paga el cajero al recibir');
            await page
              .getByTestId('mine-hand-in')
              .screenshot({ path: info.outputPath('mi-turno-before.png') });
            await lockTablet(page);

            // Beto's Caja, blind: her row says the transfer tips the tap pays; one tap pays them.
            await enter(page, 'Beto', '2222');
            await cajaTab(page).click();
            const row = handInRow(page, 'Ana');
            await expect(row).toHaveCount(1);
            const tips = row.getByTestId('cash-handin-transfer-tips');
            await expect(tips).toContainText('propinas por transferencia del cajón');
            expect(centavosOf(await tips.textContent())).toBe(owed.owed);
            // the tap pays every tip on her row: a card or cash tip a pushing spec left her too
            const pays = await tipsOnRow(row);
            await expect(page.getByTestId('cash-now')).toHaveCount(0);
            await expect(page.locator('.cash')).not.toContainText('Efectivo en caja ahora');
            await row.screenshot({ path: info.outputPath('caja-row.png') });
            const taps = row.getByRole('button');
            await expect(taps).toHaveCount(1);
            await taps.click(); // the one tap
            await expect(row).toHaveCount(0);
            const payout = page
              .getByTestId('cash-row')
              .filter({ hasText: 'Propinas pagadas a mesero' });
            await expect(payout).toHaveCount(1);
            expect(centavosOf(await payout.textContent())).toBe(pays);
            await expect(page.locator('.cash')).not.toContainText('Efectivo en caja ahora');
            await lockTablet(page);

            // Her Mi turno: paid.
            await enter(page, 'Ana', '3333');
            await floorDrawn(page);
            const done = await mine(page);
            expect(done.owed).toBe(0);
            expect(done.paid).toBe(before.paid + owed.owed);
            await expect(page.getByTestId('mine-transfer-tips-paid')).toContainText(
              'ya te las pagó',
            );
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

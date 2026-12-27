import type { Locator } from '@playwright/test';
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
import { payWhatSheWasOwed } from './handInRows';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * Blind round 11, the cash hand-in screens (#1506, #1508, #1509, #1510). Beto opens a shift on
 * this tablet and Ana (a waiter) charges $137.00 cash at her own table:
 * - #1509 "Bloquear" says she still holds the cash, and links to Mi turno;
 * - #1510 "Entrega $X al cajero" (#1576 wording) is as big as "Mis ventas";
 * - #1506 the "Por entregar" row in Caja and in the close sheet gives its words room, clear of
 *   the buttons;
 * - #1510 the receipt in Caja names her; "Corregir" opens on the amount selected, with the
 *   receipt's own reason, so typing 0 is one tap and one number (#1508);
 * - #1510 a corte a manager closes names who closed it and, next to "Cuadra", says what is still
 *   owed. The mock is shared and never reset: the table, the dish and the tablet are this test's
 *   own, and Mi turno is read as a difference.
 * `R11_SHOTS=<folder> R11_TAG=before|after` saves a screenshot of each step (the PR's pictures).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const countSheet = (page: Page) => page.getByRole('dialog', { name: 'Contar el cajón' });

async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.R11_SHOTS;
  if (folder === undefined) return;
  const tag = process.env.R11_TAG ?? 'after';
  const width = String(page.viewportSize()?.width ?? 0);
  await page.screenshot({
    path: `${folder}/${tag}-${name}-${test.info().project.name}-${width}.png`,
  });
}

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

/** Ana charges the dish ($137.00) in cash at her table; she stays signed in. */
async function anaCharges(page: Page, label: string, dish: string) {
  await enter(page, 'Ana', '3333');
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
  await page
    .getByRole('dialog', { name: 'Cobrar' })
    .getByRole('button', { name: 'Exacto', exact: true })
    .click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
}

/** The row's words have room: wide, whole (nothing cut off) and clear of every button (#1506). */
async function expectRoomy(row: Locator) {
  const words = row.locator('.cash-what');
  const box = await words.boundingBox();
  if (box === null) throw new Error('The row has no words drawn.');
  check(box.width).toBeGreaterThan(220);
  check(box.height).toBeLessThan(64);
  check(await words.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  for (const button of await row.getByRole('button').all()) {
    const at = await button.boundingBox();
    if (at === null) throw new Error('A button of the row is not drawn.');
    // beside the words, or (on a phone) under them: never over them
    check(at.x >= box.x + box.width - 1 || at.y >= box.y + box.height - 1).toBe(true);
  }
}

const fontOf = (target: Locator) =>
  target.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));

/** The "before" run of the PR's pictures goes on past the checks the fix adds, and still fails. */
const check = process.env.R11_TAG === 'before' ? expect.soft : expect;

for (const [size, viewport] of [
  ['tablet 1280x800', { width: 1280, height: 800 }],
  ['phone 390x844', { width: 390, height: 844 }],
] as const) {
  test.describe(`the cash hand-in screens, ${size}, blind round 11 (#1506, #1508, #1509, #1510)`, () => {
    test.use({ viewport });

    test('Bloquear, Mi turno, the rows, the receipt, Corregir and the corte say it plainly', async ({
      page,
    }) => {
      test.setTimeout(300_000);
      await withLocationLock(async () => {
        const url = await locationUrl(page);
        await setCollect(page, url, true);
        const dish = unique('Costilla');
        let itemId: string | null = null;
        try {
          const label = await giveOwnTable(page);
          const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
          const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
          if (first === undefined) throw new Error('The demo menu has no categories.');
          const made = await page.request.post('/v1/menu/items', {
            headers: OWNER,
            data: { name: dish, category_id: first.id, price: 13700 },
          });
          expect(made.ok()).toBe(true);
          itemId = ((await made.json()) as { id: string }).id;
          await page.addInitScript(() => {
            (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
              print: () => Promise.resolve({ ok: true }),
            };
          });
          await keepSalesOnTablet(page);
          await pairByLink(page);

          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          await page.getByLabel('Fondo de caja').fill('1000');
          await page.getByRole('button', { name: 'Abrir turno' }).click();
          // #1754: tips other specs left Ana would add lines to her row, and this test measures it
          await payWhatSheWasOwed(page, 'Ana');
          await lockTablet(page);

          // #1509: Ana holds cash; Bloquear says so and offers Mi turno.
          await anaCharges(page, label, dish);
          await page.getByRole('button', { name: 'Bloquear' }).click();
          const leave = page.getByTestId('leave-sheet');
          await expect(leave).toBeVisible();
          await check(leave).toContainText(/Entrega \$[\d,]+\.\d{2} al cajero/);
          await shot(page, '1509-leave-sheet');
          await leave.getByRole('button', { name: /^Ver mi/ }).click();
          await expect(page.getByTestId('mine-hand-in')).toBeVisible();

          // #1510: the figure she holds is as big as her sales.
          await expect(page.getByTestId('mine-sales')).toBeVisible();
          await shot(page, '1510-mi-turno');
          const held = page.getByTestId('mine-hand-in').getByTestId('mine-hand-in-amount');
          await check(held).toBeVisible();
          if ((await held.count()) > 0) {
            check(await fontOf(held)).toBeGreaterThanOrEqual(
              await fontOf(page.getByTestId('mine-sales')),
            );
          }
          await lockTablet(page);

          // #1506: Caja's row; #1510: the receipt names her.
          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          const owed = page.getByTestId('cash-handin').filter({ hasText: 'Ana' });
          await expect(owed).toHaveCount(1);
          await expect(
            owed.getByRole('button', { name: 'Recibir el efectivo de Ana' }),
          ).toBeVisible();
          await shot(page, '1506-caja-row');
          await expectRoomy(owed);
          await owed.getByRole('button', { name: 'Recibir el efectivo de Ana' }).click();
          const receipt = page.getByTestId('cash-row').filter({ hasText: 'Entrega de mesero' });
          await check(receipt).toContainText('Ana');
          await shot(page, '1510-receipt-names-her');

          // #1508: Corregir opens on the amount, selected, with the receipt's own reason.
          await receipt.getByRole('button', { name: 'Corregir' }).click();
          const amount = page.getByLabel('Monto correcto');
          await check(amount).toBeFocused();
          await shot(page, '1508-corregir-open');
          await page.keyboard.type('0');
          await check(amount).toHaveValue('0');
          await check(page.getByLabel('Motivo')).toHaveValue('waiter_hand_in');
          // tapping the field first selects it all too: typing replaces, never appends
          await amount.fill('137.00');
          await amount.click();
          await page.keyboard.type('5');
          await check(amount).toHaveValue('5');
          await shot(page, '1508-corregir-typed');
          await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
          await lockTablet(page);

          // Ana charges again; the close sheet lists it with a roomy row (#1506).
          await anaCharges(page, label, dish);
          await lockTablet(page);
          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          await page.getByRole('button', { name: 'Cerrar turno' }).click();
          const sheet = countSheet(page);
          const inSheet = sheet.getByTestId('cash-handin').filter({ hasText: 'Ana' });
          await expect(inSheet).toHaveCount(1);
          await shot(page, '1506-close-sheet-row');
          await expectRoomy(inSheet);
          await sheet.getByRole('button', { name: 'Cancelar', exact: true }).click();
          await expect(sheet).toHaveCount(0);
          await lockTablet(page);

          // #1510: Marisol closes leaving it; the result says who closed and what is still owed.
          await enter(page, 'Marisol', '1111');
          await cajaTab(page).click();
          await page.getByRole('button', { name: 'Cerrar turno' }).click();
          await countSheet(page).getByLabel('Cuántos $500.00').fill('2');
          await countSheet(page).getByLabel('Cuántos $100.00').fill('1');
          await expectRoomy(countSheet(page).getByTestId('cash-handin').filter({ hasText: 'Ana' }));
          await countSheet(page).getByRole('button', { name: 'Cerrar y ver el corte' }).click();
          await expect(page.getByTestId('result-counted')).toHaveText('$1,100.00');
          await check(page.getByTestId('result-owed')).toContainText('Ana');
          await check(page.getByTestId('result-owed')).toContainText('$137.00');
          await check(page.getByTestId('cash-ticket')).toContainText(/Cerró\s+Marisol/);
          await shot(page, '1510-corte-closed-by');
          await page.getByRole('button', { name: 'Listo' }).click();
          await lockTablet(page);

          // #1506: the next shift's row of a closed corte.
          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          await page.getByLabel('Fondo de caja').fill('200');
          await page.getByRole('button', { name: 'Abrir turno' }).click();
          await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
          const left = page.getByTestId('cash-left-handin').filter({ hasText: 'Ana' });
          await expect(left).toHaveCount(1);
          await shot(page, '1506-left-row');
          await expectRoomy(left);
        } finally {
          if (itemId !== null) {
            await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
          }
          await setCollect(page, url, false);
        }
      });
    });
  });
}

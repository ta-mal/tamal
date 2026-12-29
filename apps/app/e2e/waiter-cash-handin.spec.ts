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
import { handInRow } from './handInRows';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1449 (proposed, recommended default "entrega-caja"): the cash a waiter takes at the table
 * belongs to the cashier's open shift once she hands it over. Beto opens the shift on the tablet,
 * Ana (a waiter, PIN 3333) charges $137.00 in cash at her own table: her Mi turno says "Entrega
 * $137.00 al cajero" more than before (#1576), Beto's Caja says "Por entregar: Ana $137.00" (not a
 * shortage: the drawer still expects the float only), and "Recibir" moves it into the drawer.
 * The mock is shared and never reset, so Ana's Mi turno is read before and after, never as an
 * absolute; the shift in Caja is this test's own (a tablet of its own). Caja's list is the
 * location's (#1754): only Ana's row is read (other waiters' tips may be listed too).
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

/** What Mi turno says Ana holds to hand over now: 0 when it says nothing. */
async function toHandIn(page: Page): Promise<number> {
  await mineTab(page).click();
  await expect(page.getByTestId('mine-sales')).toBeVisible();
  // #1576: the card also says whose tips are whose; the amount to hand in is its own figure
  const amount = page.getByTestId('mine-hand-in-amount');
  return (await amount.count()) === 0 ? 0 : centavosOf(await amount.textContent());
}

for (const [name, viewport] of [
  ['phone 390x844', { width: 390, height: 844 }],
  ['tablet 1280x800', { width: 1280, height: 800 }],
] as const) {
  test.describe(`a waiter's cash is handed to the cashier, ${name} (#1449)`, () => {
    test.use({ viewport });

    test('Mi turno says what she holds, Caja says Por entregar, Recibir moves it into the drawer', async ({
      page,
    }) => {
      test.setTimeout(240_000);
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
          await plugPrinter(page);
          await keepSalesOnTablet(page);
          await pairByLink(page);

          // Beto opens the shift on this tablet with a $1,000.00 float.
          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          await page.getByLabel('Fondo de caja').fill('1000');
          await page.getByRole('button', { name: 'Abrir turno' }).click();
          await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
          await expect(handInRow(page, 'Ana').filter({ hasText: 'Por entregar' })).toHaveCount(0);
          await lockTablet(page);

          // Ana charges $137.00 in cash at her table.
          await enter(page, 'Ana', '3333');
          await floorDrawn(page);
          const before = await toHandIn(page);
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
          await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
          await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
          await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

          // Her Mi turno: she holds the cash.
          expect(await toHandIn(page)).toBe(before + 13700);
          await expect(page.getByTestId('mine-hand-in')).toContainText('al cajero');
          await lockTablet(page);

          // Beto's Caja: Por entregar, and no shortage at the close of an empty drawer.
          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          const owed = handInRow(page, 'Ana');
          await expect(owed).toHaveCount(1);
          await expect(owed).toContainText('Por entregar: Ana $137.00');
          await owed.getByRole('button', { name: 'Recibir el efectivo de Ana' }).click();
          await expect(owed).toHaveCount(0);
          await expect(
            page.getByTestId('cash-row').filter({ hasText: 'Entrega de mesero' }),
          ).toContainText('$137.00');
          await lockTablet(page);

          // TM-2100: Ana's Mi turno keeps a read-only line of what she handed in, and says no
          // more that she holds it.
          await enter(page, 'Ana', '3333');
          await floorDrawn(page);
          expect(await toHandIn(page)).toBe(before);
          await expect(
            page.getByTestId('mine-handed-in').filter({ hasText: 'Entregaste $137.00' }).last(),
          ).toHaveText(/^Entregaste \$137\.00 a Beto a las \d{1,2}:\d{2}\s?[ap]\. ?m\.$/);
        } finally {
          await setCollect(page, url, false);
        }
      });
    });
  });
}

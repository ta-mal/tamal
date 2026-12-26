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
  typePin,
} from './helpers';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1530 (proposed, recommended default): Caja asks a manager's PIN BEFORE a cashier corrects a
 * receipt of a closed corte's cash, as "Recibir" from a closed corte does, so the server never
 * holds a correction she did not expect. Beto opens a shift on this tablet; Ana (a waiter)
 * charges $137.00 cash at her table; Marisol (a manager) closes leaving it. Beto opens the next
 * shift and receives it with Marisol's PIN. His "Corregir" on that receipt says it is a closed
 * corte's and shows the manager pad instead of "Guardar"; "Cancelar" leaves the ledger as it was;
 * Marisol's PIN saves it, and it goes out signed by her (the server's `pos.reopen` check, #1527,
 * takes it unheld; pos-core's tests cover that side). The mock is shared and never reset: the
 * table, the dish and the tablet (so the shift) are this test's own, its sales stay on the tablet
 * (`keepSalesOnTablet`), and the location setting is changed under its lock.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const countSheet = (page: Page) => page.getByRole('dialog', { name: 'Contar el cajón' });

function centavosOf(text: string | null): number {
  const found = /\$([\d,]+)\.(\d{2})/.exec(text ?? '');
  if (found === null) throw new Error(`no amount in "${text ?? ''}"`);
  return Number((found[1] ?? '').replaceAll(',', '')) * 100 + Number(found[2]);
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

/** Ana charges the dish ($137.00) in cash at her table. */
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

/** Picks Marisol on the pad and waits for it to be ready before the first digit. */
async function pickMarisol(sheet: ReturnType<Page['getByRole']>, asks: string) {
  await sheet.getByRole('radio', { name: 'Marisol' }).click();
  await expect(sheet.getByRole('radio', { name: 'Marisol' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(sheet).toContainText(asks);
}

test.describe('a correction of a closed corte’s receipt asks a manager first (#1530)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('Corregir shows the manager pad; Cancelar changes nothing; her PIN saves it, signed', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setCollect(page, url, true);
      const dish = unique('Barbacoa');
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
        // what the tablet tries to push (the push itself stays on the tablet, as above)
        await page.addInitScript(() => {
          const w = window as unknown as { pushedCash: unknown[] };
          w.pushedCash = [];
          const send = window.fetch.bind(window);
          window.fetch = (input, init) => {
            const url = input instanceof Request ? input.url : String(input);
            if (new URL(url, window.location.href).pathname === '/v1/pos/sync/push') {
              const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
                cash_movements?: unknown[];
              };
              w.pushedCash.push(...(body.cash_movements ?? []));
            }
            return send(input, init);
          };
        });
        await pairByLink(page);

        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('1000');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        await lockTablet(page);

        await anaCharges(page, label, dish);
        await lockTablet(page);

        // Marisol, a manager, closes leaving Ana's cash.
        await enter(page, 'Marisol', '1111');
        await cajaTab(page).click();
        await page.getByRole('button', { name: 'Cerrar turno' }).click();
        await countSheet(page).getByLabel('Cuántos $500.00').fill('2');
        await expect(countSheet(page).getByTestId('close-handins-note')).toContainText(
          'Si cierras así, $137.00 quedan por entregar en el corte.',
        );
        await countSheet(page).getByRole('button', { name: 'Cerrar y ver el corte' }).click();
        await expect(page.getByTestId('result-counted')).toHaveText('$1,000.00');
        await page.getByRole('button', { name: 'Listo' }).click();
        await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
        await lockTablet(page);

        // Beto opens the next shift and receives it with Marisol's PIN.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('200');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        const left = page.getByTestId('cash-left-handin').filter({ hasText: 'Ana' });
        await expect(left).toContainText('De un corte cerrado: Ana $');
        await left
          .getByRole('button', { name: 'Recibir el efectivo de Ana de un corte cerrado' })
          .click();
        const receive = page.getByRole('dialog', { name: 'Recibir de un corte cerrado' });
        await pickMarisol(receive, 'su PIN para recibir este efectivo.');
        await typePin(page, '1111');
        await expect(receive).toHaveCount(0);
        const rows = page.getByTestId('cash-row');
        const receipt = rows.filter({ hasText: 'Entrega de mesero' });
        await expect(receipt).toHaveCount(1);
        await expect(rows).toHaveCount(1);
        const received = centavosOf(await receipt.textContent());

        // Corregir on it: a closed corte's receipt, so the manager pad, and no "Guardar".
        await receipt.getByRole('button', { name: 'Corregir' }).click();
        const fix = page.getByRole('dialog', { name: 'Corregir un movimiento' });
        await expect(fix.getByTestId('cash-correct-closed')).toHaveText(
          'Este efectivo es de un corte cerrado: corregirlo necesita el PIN de un gerente.',
        );
        await expect(fix.getByRole('radio', { name: 'Marisol' })).toBeVisible();
        await expect(fix.getByRole('button', { name: 'Guardar' })).toHaveCount(0);
        // Cancelar: the ledger is as it was
        await fix.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(fix).toHaveCount(0);
        await expect(rows).toHaveCount(1);

        // Again, raised by $1.00, with Marisol's PIN: saved, signed by her, and not held.
        await receipt.getByRole('button', { name: 'Corregir' }).click();
        await expect(fix.getByTestId('cash-correct-closed')).toBeVisible();
        const right = received + 100;
        await fix.getByLabel('Monto correcto').fill((right / 100).toFixed(2));
        await expect(fix.getByLabel('Monto correcto')).toHaveValue((right / 100).toFixed(2));
        await pickMarisol(fix, 'su PIN para corregir este recibo.');
        await typePin(page, '1111');
        await expect(fix).toHaveCount(0);
        await expect(rows).toHaveCount(2);
        await expect(rows.nth(1)).toContainText('+$1.00');
        // it goes out signed by Marisol, which the server's `pos.reopen` check takes (#1527)
        const corrections = () =>
          page.evaluate(() =>
            (window as unknown as { pushedCash: Record<string, unknown>[] }).pushedCash.filter(
              (m) => m.kind === 'correction',
            ),
          );
        await expect.poll(async () => (await corrections()).length > 0).toBe(true);
        const [correction] = await corrections();
        expect(correction?.authorized_by).toEqual(expect.any(String));
        expect(correction?.authorized_by).not.toBe(correction?.created_by);
        expect(correction?.authorization_proof).toEqual(expect.any(String));
        // the receipt was raised, so the closed corte asks nothing more of Ana
        await expect(page.getByTestId('cash-left-handin').filter({ hasText: 'Ana' })).toHaveCount(
          0,
        );
      } finally {
        if (itemId !== null) {
          await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
        }
        await setCollect(page, url, false);
      }
    });
  });
});

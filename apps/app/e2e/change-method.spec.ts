import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  closedCheck,
  enter,
  floorDrawn,
  handOutPaid,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1829 (proposed, recommended default "cambiar-forma-de-pago", waiter loop r51): on a closed bill,
 * cash changed to card with one manager's PIN, against the mock API. The cashier (Beto, 2222)
 * opens his own drawer with $1,000.00, charges a takeout of one dish ($45.00) in cash, and the
 * guest then pays by card: the payment, "Cambiar forma de pago", Tarjeta, Marisol's PIN (1111),
 * Listo = 4 taps and one PIN. The bill stays closed and shows the change; the drawer gave the cash
 * back, so counting $1,000.00 at the close "Cuadra". A tablet, a drawer and a dish of the test's
 * own (a takeout: no table of the shared mock); sales stay on the tablet; the dish is deleted.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

async function makeDish(page: Page, name: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

/** Taps that are not PIN digits, each one waiting for the screen it opens to settle. */
function counted(): { tap: (target: Locator, then: Locator) => Promise<void>; taps: () => number } {
  let n = 0;
  return {
    tap: async (target, then) => {
      await expect(target).toBeVisible();
      await target.click();
      n += 1;
      await expect(then).toBeVisible();
    },
    taps: () => n,
  };
}

test.describe('Cambiar forma de pago on a closed bill (#1829)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('cash to card: 4 taps and one PIN, the bill stays closed, the corte Cuadra', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const dish = unique('Enchiladas');
    const ids = [await makeDish(page, dish, 4500)];
    try {
      await plugPrinter(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await cajaTab(page).click();
      await page.getByLabel('Fondo de caja').fill('1000');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();

      // a takeout of one dish, paid $45.00 in cash
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
      await expect(page.getByTestId('order-total')).toHaveText('$45.00');
      const head = page.locator('.pos-order-head .pos-folio');
      await expect(head).toHaveText(/\S/);
      const folio = ((await head.textContent()) ?? '').trim();
      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByRole('radio', { name: 'Efectivo' }).check();
      await pay.getByLabel('Recibido').fill('45');
      await pay.getByRole('button', { name: 'Cobrar $45.00' }).click();
      const notice = page.getByTestId('closed-notice');
      await expect(notice).toContainText('Cuenta cerrada');
      await expect(notice).not.toContainText('Imprimiendo el recibo');
      await page.getByRole('button', { name: 'Listo' }).click();
      // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar;
      // then this test's own bill, by its folio (the shared mock lists other tests' bills too)
      await floorDrawn(page);
      await handOutPaid(page, folio);
      await closedCheck(page, folio).click();
      const closed = page.getByTestId('closed-account');
      await expect(closed.getByText('Cuenta cerrada', { exact: true })).toBeVisible();

      // the guest pays by card instead
      const { tap, taps } = counted();
      const line = closed.getByRole('button', { name: /^Efectivo \$45\.00.*ver acciones$/ });
      const change = closed.getByTestId('change-method-button');
      await tap(line, change);
      const sheet = page.getByRole('dialog', { name: /^Cambiar forma de pago de Efectivo/ });
      await tap(change, sheet);
      // nothing chosen yet: the keys do nothing
      await expect(sheet.locator('.pin-key').first()).toBeDisabled();
      await expect(sheet.getByRole('radio', { name: 'Efectivo' })).toHaveCount(0);
      const pad = sheet.locator('.pos-void-pad');
      await tap(sheet.getByRole('radio', { name: 'Tarjeta' }), pad);
      // the PIN alone says who when every manager's PIN has one length; else Marisol is picked
      const marisol = sheet.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await tap(marisol, pad);
      await expect(pad).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      const done = page.getByTestId('change-method-done');
      await expect(done).toContainText('Cobra $45.00 en la terminal de tarjeta.');
      await expect(done).toContainText('Devuelve al cliente los $45.00 en efectivo del cajón.');
      await tap(page.getByTestId('change-method-listo'), closed);
      expect(taps()).toBe((await marisol.count()) > 0 ? 5 : 4);
      await expect(sheet).toHaveCount(0);

      // still closed, the same total, the change with who allowed it and when
      await expect(closed.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
      await expect(closed.getByTestId('closed-total')).toHaveText('$45.00');
      await expect(page.getByRole('button', { name: 'Reabrir cuenta' })).toBeVisible();
      await expect(closed.getByTestId('payment-reversal')).toHaveText(
        /^Cambiado a Tarjeta a las \d{2}:\d{2}\. Autorizó Marisol\.$/,
      );
      await expect(closed.getByTestId('payment-changed-from')).toHaveText('En lugar de Efectivo.');
      await expect(closed.getByTestId('payment-line').last()).toHaveText(/^Tarjeta \$45\.00/);

      // the cash went back to the guest: the drawer holds the float, and the corte says so
      await cajaTab(page).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
      await expect(counting).toBeVisible();
      await counting.getByLabel('Cuántos $500.00').fill('2');
      await expect(counting.getByTestId('counted-total')).toContainText('$1,000.00');
      await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
    } finally {
      for (const id of ids) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});

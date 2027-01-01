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

/**
 * #1750 (proposed, recommended default "devolver-sin-cortesia"), against the mock API: a takeout
 * of two Gringas ($85.00 each) and an agua ($45.00); one Gringa is a courtesy (#1744), so the bill
 * is $130.00, paid in cash. "Devolver un platillo" offers one Gringa, not two: the free one cost
 * nothing, so it is never offered. Once the Gringa paid for is back, the sheet offers only the
 * agua. Every test makes its own dishes and tablet; what it sells stays on the tablet
 * (`keepSalesOnTablet`), and the dishes it added are taken off the shared menu at its end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const refundSheet = (page: Page) => page.getByRole('dialog', { name: /^Devolver un platillo de / });

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

async function makeDish(page: Page, name: string, price: number, made: string[]): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

/** Beto's closed takeout: 2 Gringas, one of them a courtesy, and an agua, paid $130.00 cash. */
async function closedWithCourtesy(page: Page, gringa: string, agua: string): Promise<void> {
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  for (const name of [gringa, gringa, agua]) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await expect(page.getByTestId('order-total')).toHaveText('$215.00');
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await ticket(page).locator('.pos-tline-main', { hasText: gringa }).click();
  await ticket(page)
    .getByRole('button', { name: `Descuento en ${gringa}` })
    .click();
  const discount = page.getByRole('dialog', { name: /^Descuento / });
  await discount.getByRole('radio', { name: 'Cortesía', exact: true }).click();
  await expect(discount.getByTestId('courtesy-count')).toHaveText('1 de 2');
  await discount.getByRole('radio', { name: 'Queja del cliente' }).click();
  const marisol = discount.getByRole('radio', { name: 'Marisol' });
  if ((await marisol.count()) > 0) await marisol.click();
  await expect(discount.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
  await typePin(page, '1111');
  await expect(discount).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$130.00');

  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('radio', { name: 'Efectivo' }).check();
  await pay.getByLabel('Recibido').fill('130');
  await pay.getByRole('button', { name: 'Cobrar $130.00' }).click();
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar; and
  // the shared mock brings other tests' closed checks to this floor, so find ours by its folio.
  await floorDrawn(page);
  await handOutPaid(page, folio);
  await closedCheck(page, folio).click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
}

test.describe('Devolver un platillo never offers a dish a courtesy freed (#1750)', () => {
  test('one Gringa of two is offered, and once it is back only the agua is', async ({ page }) => {
    const made: string[] = [];
    const gringa = unique('Gringa');
    const agua = unique('Agua');
    try {
      await makeDish(page, gringa, 8500, made);
      await makeDish(page, agua, 4500, made);
      await closedWithCourtesy(page, gringa, agua);

      await page.getByRole('button', { name: 'Devolver un platillo' }).click();
      const sheet = refundSheet(page);
      await expect(sheet).toBeVisible();
      const dishes = sheet.getByTestId('refund-dish');
      // the Gringa paid for, alone: no "×2", and no "¿Cuántos?" once it is chosen
      await expect(dishes).toHaveText([gringa, agua]);
      await sheet.getByRole('button', { name: gringa, exact: true }).click();
      await expect(sheet.getByRole('radiogroup', { name: new RegExp(gringa) })).toHaveCount(0);
      await sheet.getByRole('radio', { name: 'No llegó a la mesa' }).click();
      await expect(sheet.getByTestId('refund-amount')).toHaveText(
        'Se devuelven $85.00 en efectivo',
      );
      const marisol = sheet.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(page.getByTestId('refund-done')).toContainText('Entrega $85.00 del cajón.');
      await page.getByTestId('refund-listo').click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByTestId('payment-refund')).toHaveText(
        new RegExp(`^Devuelto \\$85\\.00 de Efectivo · 1 ${gringa}$`),
      );

      // the free Gringa is not offered: only the agua is left to give back
      await page.getByRole('button', { name: 'Devolver un platillo' }).click();
      await expect(refundSheet(page)).toBeVisible();
      await expect(refundSheet(page).getByTestId('refund-dish')).toHaveText([agua]);
    } finally {
      for (const id of made) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});

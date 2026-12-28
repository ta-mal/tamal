import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, openPay, pairByLink } from './helpers';
import { addDish, makeDishes, plugPrinter, startTablet, ticket, unique } from './r8-logic-helpers';

/**
 * Round 8 (#1319, #1325, #1326, #1328 and "Deshacer cobro" for every payment): words a waiter
 * understands, a closed account that shows what was paid, a takeout name that is never cut
 * without a sign. Against the shared mock; every dish, table and tablet is this test's own.
 */

const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const mesa = (page: Page, label: string) => page.locator('.pos-table', { hasText: label });

/** A tablet as Beto (cashier) with a sent $210.00 check on its own table, on Mesas. */
async function checkOnTable(page: Page, price = 21000): Promise<{ label: string; dish: string }> {
  const dish = unique('Costilla');
  await makeDishes(page, { [dish]: price });
  await plugPrinter(page);
  const label = await startTablet(page);
  await mesa(page, label).click();
  await addDish(page, dish);
  await expect(page.getByTestId('order-total')).toHaveText(`$${(price / 100).toFixed(2)}`);
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(mesa(page, label)).toContainText(`$${(price / 100).toFixed(2)}`);
  return { label, dish };
}

test.describe('Deshacer cobro in words, and the closed account (#1319, #1326)', () => {
  test('no internal code on the screen; the closed account shows dishes, total and how it was paid', async ({
    page,
  }) => {
    const { label, dish } = await checkOnTable(page);
    await mesa(page, label).click();
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    await pay(page).getByRole('button', { name: '$300.00', exact: true }).click();
    await page.getByTestId('undo-charge-sheet').click();
    await expect(mesa(page, label)).toContainText('$210.00');

    // The table is open again: the band and the list of payments speak Spanish.
    await mesa(page, label).click();
    const band = page.getByText(/Reabierta por Beto/);
    await expect(band.first()).toContainText('Cobro deshecho');
    await expect(page.getByRole('region', { name: 'Cobros de la cuenta' })).toContainText(
      'Cobro deshecho.',
    );
    await expect(page.locator('body')).not.toContainText('undo_charge');

    // Charged again with change, then left: the closed account reads without Reabrir.
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    await pay(page).getByRole('button', { name: '$300.00', exact: true }).click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $90.00');
    await page.getByRole('button', { name: 'Listo', exact: true }).click();
    const closed = page.getByTestId('closed-checks').locator('.pos-card', { hasText: label });
    await closed.click();
    const account = page.getByTestId('closed-account');
    await expect(account).toBeVisible();
    // The 10-second undo toast gives the screen back: it would sit over "Reabrir cuenta".
    await expect(page.getByTestId('undo-charge')).toHaveCount(0);
    await expect(account.getByTestId('closed-lines')).toContainText(dish);
    await expect(account.getByTestId('closed-total')).toHaveText('$210.00');
    const details = account.getByRole('listitem').filter({ hasText: 'Efectivo $210.00' });
    await expect(details.last()).toContainText('Cobró Beto');
    // #1787: the payment's line says what was handed over and the change
    await expect(details.last()).toContainText('recibido $300.00 · cambio $90.00');
    await expect(account).toContainText('Cobro deshecho.');
    await expect(account.getByRole('button', { name: 'Reimprimir recibo' })).toBeVisible();
    await expect(account.getByRole('button', { name: 'Reabrir cuenta' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('undo_charge');
  });
});

test.describe('Deshacer cobro in the closed account (#1334)', () => {
  test('opening the closed account within 10 s keeps the undo, beside Reabrir cuenta', async ({
    page,
  }) => {
    const { label } = await checkOnTable(page);
    await mesa(page, label).click();
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    await pay(page).getByRole('button', { name: '$300.00', exact: true }).click();
    await page.getByRole('button', { name: 'Listo', exact: true }).click();
    await page.getByTestId('closed-checks').locator('.pos-card', { hasText: label }).click();
    const account = page.getByTestId('closed-account');
    await expect(account.getByRole('button', { name: 'Reabrir cuenta' })).toBeVisible();
    await expect(page.getByTestId('undo-charge')).toHaveCount(0);
    await account.getByTestId('undo-charge-sheet').click();
    // No manager asked: the account is open again, its payment struck.
    await expect(account).toHaveCount(0);
    await expect(page.getByText(/Reabierta por Beto/).first()).toContainText('Cobro deshecho');
  });
});

test.describe('Deshacer cobro for a part payment (TM-1319)', () => {
  test('a $100.00 part on a $300.00 check is taken back on the sheet and asked again', async ({
    page,
  }) => {
    const { label } = await checkOnTable(page, 30000);
    await mesa(page, label).click();
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const sheet = pay(page);
    await sheet.getByLabel('Monto a cobrar').fill('100');
    await sheet.getByLabel('Recibido').fill('100');
    await sheet.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $200.00');
    await page.getByTestId('undo-charge-sheet').click();
    // Back on the form, owing the whole check again.
    await expect(pay(page).getByLabel('Monto a cobrar')).toHaveValue(/300/);
    // A second part, then the sheet away: no toast over the bar of the order still open.
    await pay(page).getByLabel('Monto a cobrar').fill('50');
    await pay(page).getByLabel('Recibido').fill('50');
    await pay(page).getByRole('button', { name: 'Cobrar $50.00' }).click();
    await page.getByRole('button', { name: 'Listo', exact: true }).click();
    await expect(page.getByTestId('undo-charge')).toHaveCount(0);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    await pay(page).getByRole('button', { name: 'Cerrar' }).click();
    await expect(page.getByRole('region', { name: 'Cobros de la cuenta' })).toContainText(
      'Cobro deshecho.',
    );
    await expect(page.getByRole('region', { name: 'Cobros de la cuenta' })).toContainText(
      'Efectivo $100.00',
    );
  });
});

test.describe('A tap on a sheet that is still opening is not lost (#1332)', () => {
  test('finger down on the close button the moment the sheet appears, up 120 ms later: it closes', async ({
    page,
  }) => {
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
    const sheet = page.getByRole('dialog', { name: 'Nombre del pedido' });
    const close = sheet.getByRole('button', { name: 'Cerrar' });
    await close.waitFor({ state: 'attached' });
    // Where the button is on the first frame the sheet shows.
    const box = await close.boundingBox();
    if (box === null) throw new Error('The close button has no box.');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
    await expect(sheet).toHaveCount(0);
  });
});

test.describe('A takeout name is never cut without a sign (#1325, #1328)', () => {
  test('the field says how many letters are left, the bar opens the whole name', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
    const field = page.getByRole('textbox', { name: 'Nombre' });
    await field.pressSequentially('Cristobal Hernandez Villalobos de la Garza');
    // The field stops at 40 and says so; nothing is cut behind her back.
    await expect(field).toHaveValue('Cristobal Hernandez Villalobos de la Gar');
    await expect(page.getByTestId('name-left')).toHaveText('Ya no caben más letras');
    await field.fill('Cristobal Hernandez Villalobos de la');
    await expect(page.getByTestId('name-left')).toHaveText('4 letras más');
    await page.keyboard.press('Enter');
    // On a phone the name is on the bar whole, never cut with a sign missing.
    const title = page.getByRole('heading', { name: /^Cristobal Hernandez Villalobos de la · / });
    await expect(title).toBeVisible();
    expect(await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  });

  test('the two header buttons are told apart: a pencil is the name, two arrows move or join', async ({
    page,
  }) => {
    const dish = unique('Agua');
    await makeDishes(page, { [dish]: 2000 });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    await addDish(page, dish);
    const name = page.locator('.pos-name-chip');
    await expect(name).toHaveAttribute('title', 'Nombre (opcional)');
    await expect(name.locator('svg.lucide-pencil')).toHaveCount(1);
    const move = page.getByRole('button', { name: 'Mover o unir' });
    await expect(move).toHaveAttribute('title', 'Mover o unir');
    await expect(move.locator('svg.lucide-arrow-left-right')).toHaveCount(1);
    await expect(move.locator('svg.lucide-pencil')).toHaveCount(0);
  });
});

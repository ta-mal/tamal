import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { makeDishes, tapFace, unique } from './r6-helpers';
import { navigation } from './shell-helpers';

/**
 * #1954 (proposed, recommended default "caja-cerrada", waiter loop r83): on a fresh tablet the
 * cashier is told her drawer is not open ("Caja cerrada · Abrir turno" beside the status chips;
 * one tap is Caja with "Fondo de caja" ready), and Cobrar in cash offers the shift right in the
 * pay sheet, so the sale lands in her own drawer and her corte counts it. Each test pairs a
 * tablet of its own (Beto, cashier, PIN 2222) that keeps its sales; the shared mock may or may
 * not hold another register's open shift, and both cases are handled.
 */

const chip = (page: Page) => page.getByTestId('drawer-closed');
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

/**
 * Cobrado once it stops moving: the sheet sits on the bottom edge and grows upward as the receipt
 * step ends ("Imprimiendo el recibo…" gives way to "No salió el recibo" and "Intentar otra vez"),
 * so its close button moves; a tap before that can land on the text under it. These tablets have
 * no printer, so the step ends in "Intentar otra vez" and the sheet never leaves on its own.
 */
async function closePaid(page: Page): Promise<void> {
  const paid = page.getByRole('dialog', { name: 'Cobrado' });
  await expect(paid).toContainText('La cuenta está pagada.');
  const notice = paid.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice.getByRole('button', { name: 'Intentar otra vez' })).toBeVisible();
  await paid.getByRole('button', { name: 'Cerrar' }).click();
  await expect(paid).toBeHidden();
}

async function freshTablet(page: Page): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
}

test.describe('A fresh tablet says its drawer is closed and opens it where the cash is (#1954)', () => {
  test('Mesas shows "Caja cerrada", one tap is Caja with the float ready, and it goes once open', async ({
    page,
  }) => {
    await freshTablet(page);
    await expect(chip(page)).toHaveText('Caja cerrada · Abrir turno');

    await chip(page).click();
    await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
    await expect(
      page.getByText(
        'Cuenta el efectivo que dejas en el cajón y ábrelo para llevar el corte de hoy.',
      ),
    ).toBeVisible();
    await expect(chip(page)).toHaveCount(0); // Caja says it in full
    const float = page.getByLabel('Fondo de caja');
    await expect(float).toBeFocused();
    await float.fill('500');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();

    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Pedido sin mesa' })).toBeVisible();
    await expect(chip(page)).toHaveCount(0);
  });

  test('on a 360 px phone the chip keeps the status row on one line', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await freshTablet(page);
    await expect(chip(page)).toBeVisible();
    const row = await page.locator('.greeting-notes').boundingBox();
    const box = await chip(page).boundingBox();
    expect(row).not.toBeNull();
    expect(box).not.toBeNull();
    // one 28 px line, and the chip inside the screen
    expect(row?.height ?? 99).toBeLessThanOrEqual(30);
    expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(360);

    // "Listo: se subieron 12 pedidos" (the sync note's own markup) takes the row: the chip gives
    // way. Put in by hand: a real upload notice lasts seconds and needs a push to go through.
    await page.evaluate(() => {
      const note = document.querySelector('.greeting-notes .sync-note');
      const chipOk = document.createElement('span');
      chipOk.className = 'chip chip-ok';
      chipOk.dataset.testid = 'uploaded-notice';
      chipOk.textContent = 'Listo: se subieron 12 pedidos';
      note?.append(chipOk);
    });
    await expect(page.getByTestId('uploaded-notice')).toBeVisible();
    await expect(chip(page)).toBeHidden();
    const after = await page.locator('.greeting-notes').boundingBox();
    expect(after?.height ?? 99).toBeLessThanOrEqual(30);
  });

  test('cash charged before opening is listed in Caja with the drawer that counts it', async ({
    page,
  }) => {
    test.setTimeout(75_000);
    const name = unique('Agua antes');
    await makeDishes(page, [name], { price: 5000 });
    await freshTablet(page);
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Venta rápida' })
      .click();
    await tapFace(page, name);
    await expect(page.getByTestId('order-total')).toHaveText('$50.00');
    await page
      .getByRole('region', { name: 'Pedido', exact: true })
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    const inSheet = pay(page).getByTestId('pay-drawer-chip');
    const ask = pay(page).getByTestId('pay-drawer-closed');
    await expect(inSheet.or(ask)).toBeVisible();
    // Only with another register's drawer open can the cash go without opening this one
    test.skip(!(await inSheet.isVisible()), 'the shared mock holds no other open drawer');
    await pay(page).getByRole('button', { name: 'Exacto' }).click();
    await closePaid(page);

    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    const early = page.getByTestId('cash-early');
    await expect(early).toContainText('Efectivo cobrado antes de abrir caja · $50.00');
    await expect(early).toContainText('no el de esta caja.');
    await page.getByLabel('Fondo de caja').fill('500');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await expect(early).toContainText('Efectivo cobrado antes de abrir caja · $50.00');
  });

  test('Cobrar in cash opens the shift in the sheet, charges, and the corte counts the sale', async ({
    page,
  }) => {
    test.setTimeout(75_000);
    const name = unique('Agua caja');
    await makeDishes(page, [name], { price: 5000 });
    await freshTablet(page);
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Venta rápida' })
      .click();
    await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();
    await tapFace(page, name);
    await expect(page.getByTestId('order-total')).toHaveText('$50.00');
    await page
      .getByRole('region', { name: 'Pedido', exact: true })
      .getByRole('button', { name: /^Cobrar/ })
      .click();

    const sheet = pay(page);
    const inSheet = sheet.getByTestId('pay-drawer-chip');
    const ask = sheet.getByTestId('pay-drawer-closed');
    // With another register open the title says it and the float is one tap away; with
    // none open the float is asked at once
    await expect(inSheet.or(ask)).toBeVisible();
    if (await inSheet.isVisible()) {
      await expect(inSheet).toHaveText('Caja cerrada · Abrir turno');
      await inSheet.click();
      await expect(ask).toContainText('Si cobras así, el efectivo cuenta en la caja de');
    }
    await expect(ask).toContainText('Caja cerrada.');
    await sheet.getByLabel('Fondo de caja').fill('500');
    await ask.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(ask).toBeHidden();
    await expect(chip(page)).toHaveCount(0);

    await sheet.getByRole('button', { name: 'Exacto' }).click();
    await closePaid(page);

    // Her own drawer took it: $500.00 float and the $50.00 sale, counted, square
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('1');
    await count.getByLabel('Cuántos $50.00').fill('1');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-counted')).toHaveText('$550.00');
    await expect(page.getByText('Cuadra', { exact: true })).toBeVisible();
  });
});

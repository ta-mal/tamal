import type { Page } from '@playwright/test';
import { expect, test } from './base';
import { addDish, makeDishes, startTablet, tableCard, ticket, unique } from './r8-logic-helpers';
import { openOrder } from './helpers';

/**
 * TM-2344 (proposed, recommended default, waiter loop r177): the number on an unsent line's
 * stepper and the dish sheet's "Cantidad" open the guests' number pad: 12 Coronas are the tile,
 * the number, 1, 2, OK. A sent line has no pad. Each test makes its own dish and uses its own
 * table.
 */

/** On a phone the lines are in a sheet behind the bar: open it when it is shut. */
async function showTicket(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 1280) > 720) return;
  if (await page.locator('.pos-tline').first().isVisible()) return;
  const bar = page.getByRole('button', { name: /^Ver pedido/ });
  await bar.waitFor();
  if ((await bar.getAttribute('aria-expanded')) === 'false') await openOrder(page);
}

for (const size of [
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
]) {
  test(`12 of one dish by the line's number and by the dish sheet, none on a sent line (${String(size.width)} px)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const dish = unique('Corona');
    await makeDishes(page, { [dish]: 4500 });
    const label = await startTablet(page, ['Ana', '3333']);
    await tableCard(page, label).click();
    await addDish(page, dish);
    await showTicket(page);
    // The lines: in the ticket on a tablet, in the bar's sheet on a phone.
    const lines = page.locator('.pos-tline');
    const number = () => lines.getByRole('button', { name: /^Escribir la cantidad/ });

    // On a phone a line shows its stepper once it is picked.
    if ((await number().count()) === 0) {
      await lines
        .getByRole('button', { name: new RegExp(dish) })
        .first()
        .click();
    }
    // By the line: the number, 1, 2, OK.
    await expect(number()).toHaveText('1');
    await number().click();
    const pad = page.getByRole('dialog', { name: 'Cantidad' });
    await pad.getByRole('button', { name: '1', exact: true }).click();
    await pad.getByRole('button', { name: '2', exact: true }).click();
    await pad.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(pad).toBeHidden();
    await showTicket(page);
    await expect(number()).toHaveText('12');
    await expect(page.getByTestId('order-total')).toHaveText('$540.00');

    // The same through the dish sheet: 7 first, then 12, then Guardar.
    await lines.getByRole('button', { name: `Cambiar ${dish}` }).click();
    const sheet = page.getByRole('dialog', { name: dish });
    const sheetNumber = sheet.getByRole('button', { name: 'Escribir la cantidad' });
    await sheetNumber.click();
    await pad.getByRole('button', { name: '7', exact: true }).click();
    await pad.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(sheetNumber).toHaveText('7');
    await sheetNumber.click();
    await pad.getByRole('button', { name: '1', exact: true }).click();
    await pad.getByRole('button', { name: '2', exact: true }).click();
    await pad.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(sheetNumber).toHaveText('12');
    await sheet.getByRole('button', { name: /^Guardar/ }).click();
    await showTicket(page);
    await expect(number()).toHaveText('12');

    // A sent line shows its number with no pad: a change goes through the void flow.
    await ticket(page).getByRole('button', { name: 'Enviar (12)' }).click();
    await showTicket(page);
    await expect(lines.filter({ hasText: dish })).toBeVisible();
    await expect(number()).toHaveCount(0);
  });
}

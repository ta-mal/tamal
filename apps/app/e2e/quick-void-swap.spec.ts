import { expect, test } from './base';
import { backToTable, tapDish } from './helpers';
import {
  addDish,
  makeDishes,
  menu,
  plugPrinter,
  startTablet,
  ticket,
  unique,
} from './r8-logic-helpers';
import { voidedRows } from './ticket-helpers';

/**
 * #2049 (proposed, recommended default "anulacion-rapida"): a waiter rings the wrong drink,
 * sends it and takes it back seconds later with "Cambiar por otro": no PIN pad, the wrong one
 * shows voided "sin PIN", the menu opens at its category and the right one goes out. Against the
 * shared mock; the dishes, the table and the tablet are this test's own.
 */
test('"Cambiar por otro" takes back a fresh dish with no PIN and rings the right one', async ({
  page,
}) => {
  const wrong = unique('Victoria');
  const right = unique('Corona');
  await makeDishes(page, { [wrong]: 4500, [right]: 4500 });
  await plugPrinter(page);
  const label = await startTablet(page, ['Ana', '3333']);
  await page.locator('.pos-table', { hasText: label }).click();
  await addDish(page, wrong);
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  await ticket(page)
    .getByRole('button', { name: `Cambiar ${wrong} por otro` })
    .click();
  // No PIN pad and no void sheet at all: the swap is one tap.
  await expect(page.getByRole('dialog', { name: /^Anular / })).toHaveCount(0);
  await expect(page.locator('.pin-key')).toHaveCount(0);

  // The menu is back on the dish's category, search empty: the right drink is one tap.
  await expect(menu(page).getByRole('searchbox', { name: 'Buscar en el menú' })).toHaveValue('');
  await tapDish(menu(page).getByRole('button', { name: new RegExp(right) }));
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  const rows = await voidedRows(page);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(wrong);
  await expect(rows.first()).toContainText('sin PIN (menos de 90 s)');
  await expect(rows.first()).toContainText('Se capturó mal');
  await expect(page.locator('.pin-key')).toHaveCount(0);
});

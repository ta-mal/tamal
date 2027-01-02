import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish, typePin } from './helpers';

/**
 * TM-2277 (proposed, "descuento-grupo", waiter loop r155), against the mock API: a guest brings a
 * coupon for 20 % off the food, not the drinks. On a $205.00 bill (Gringa de pastor $85.00, Tacos
 * de bistec $75.00, Cerveza Corona $45.00) "Descuento a la cuenta", 20 %, "Solo comida",
 * Promoción and Marisol's PIN take $32.00 off, never the $41.00 of the whole bill; and one
 * Descuento on the Gringa with the Tacos ticked gives both their own 20 % with one PIN. Each test
 * sells the demo's own dishes on a table and tablet of its own, adds nothing to the shared menu
 * and keeps what it sells on its tablet.
 */

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Descuento / });

async function ring(page: Page, name: RegExp, tortilla = false): Promise<void> {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  const lines = ticket(page).locator('.pos-tline');
  const before = await lines.count();
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name.source.slice(1));
  await tapDish(menu.getByRole('button', { name }).first());
  if (tortilla) {
    const dialog = page.getByRole('dialog', { name });
    await dialog.getByLabel(/^Maíz/).click();
    await expect(dialog).toBeHidden();
  }
  await expect(lines).toHaveCount(before + 1);
}

/** Mesa <own>: the three dishes, sent, the bill settled at $205.00. */
async function tableOf205(page: Page): Promise<void> {
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await ring(page, /^Gringa de pastor/);
  await ring(page, /^Tacos de bistec/, true);
  await ring(page, /^Cerveza Corona/);
  await expect(page.getByTestId('order-total')).toHaveText('$205.00');
  await ticket(page)
    .getByRole('button', { name: /^Enviar \(/ })
    .click();
  await expect(ticket(page).getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  const bar = page.locator('.pos-ticket-bar');
  if (await bar.isVisible()) await bar.click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  await expect(page.getByTestId('order-total')).toHaveText('$205.00');
}

test('"Solo comida" takes 20 % of the food alone, with one manager PIN', async ({ page }) => {
  await tableOf205(page);
  await ticket(page).getByRole('button', { name: 'Descuento a la cuenta' }).click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: '20 %' }).click();
  // The whole bill first: $41.00, drinks included.
  await expect(sheet(page).getByRole('radio', { name: 'Todo' })).toBeChecked();
  await expect(sheet(page).getByTestId('discount-preview')).toHaveText(
    '20 % = $41.00 sobre lo pedido ahora · quedaría en $164.00',
  );
  await sheet(page).getByRole('radio', { name: 'Solo comida' }).click();
  await sheet(page).getByRole('radio', { name: 'Promoción' }).click();
  await expect(sheet(page).getByTestId('discount-preview')).toHaveText(
    '20 % de la comida = $32.00 sobre lo pedido ahora · quedaría en $173.00',
  );
  await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId('order-discount')).toHaveText('−$32.00');
  await expect(page.getByTestId('order-total')).toHaveText('$173.00');
  await expect(ticket(page)).toContainText('Descuento 20 % comida');
  await expect(page.getByTestId('order-discount-note')).toContainText(
    '20 % comida · Promoción · Lo dio Ana · Autorizó Marisol',
  );
});

test('one Descuento with the Tacos ticked gives both dishes 20 % with one PIN', async ({
  page,
}) => {
  await tableOf205(page);
  await ticket(page)
    .locator('.pos-tline-main', { hasText: /Gringa de pastor/ })
    .click();
  await ticket(page)
    .getByRole('button', { name: /^Descuento en Gringa de pastor/ })
    .click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page)
    .getByRole('checkbox', { name: /^Tacos de bistec/ })
    .click();
  await expect(sheet(page)).toHaveAccessibleName('Descuento en 2 platillos');
  await sheet(page).getByRole('button', { name: '20 %' }).click();
  await sheet(page).getByRole('radio', { name: 'Promoción' }).click();
  await expect(sheet(page).getByTestId('discount-preview')).toHaveText('2 platillos · −$32.00');
  await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId('order-discount')).toHaveText('−$32.00');
  await expect(page.getByTestId('order-total')).toHaveText('$173.00');
  // Each dish keeps its own trail.
  const trails = ticket(page).getByTestId('line-discount');
  await expect(trails).toHaveCount(2);
  for (const trail of await trails.all()) {
    await expect(trail).toContainText('20 % · Promoción · Lo dio Ana · Autorizó Marisol');
  }
});

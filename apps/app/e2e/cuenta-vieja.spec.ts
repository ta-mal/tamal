import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * TM-2303 (proposed, recommended default, blind loop r161; design 5.4): the guest holds a $130.00
 * bill and asks for one more beer; the order says the bill no longer holds, and one tap shows the
 * new one. The mock is shared and never reset: the dishes and the table are this test's own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const bill = (page: Page) => page.getByRole('dialog', { name: 'Cuenta', exact: true });

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

async function ring(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}

/** Enviar, then back to the table when the floor's "Volver a la mesa" comes up. */
async function send(page: Page): Promise<void> {
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  const back = page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' });
  await back.or(ticket(page).getByText('Todo enviado')).first().waitFor();
  if (await back.isVisible()) await back.click();
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
}

test('a dish sent after the bill was shown says the bill is out of date, and one tap shows the new one', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  const label = await giveOwnTable(page);
  const plate = unique('Gringa');
  const beer = unique('Cerveza');
  await makeDish(page, plate, 13000);
  await makeDish(page, beer, 4500);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();

  await ring(page, plate);
  await send(page);
  await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
  await expect(page.getByTestId('bill-total')).toHaveText('$130.00');
  await bill(page).getByRole('button', { name: 'Listo' }).click();
  await expect(bill(page)).toHaveCount(0);
  await expect(page.getByTestId('stale-bill')).toHaveCount(0);

  await ring(page, beer);
  await send(page);
  await expect(page.getByTestId('order-total')).toHaveText('$175.00');
  await expect(page.getByTestId('stale-bill')).toHaveText(
    /La cuenta de \$130\.00 ya no vale: ahora \$175\.00/,
  );

  await page.getByTestId('stale-bill-reshow').click();
  await expect(bill(page)).toBeVisible();
  await expect(page.getByTestId('bill-total')).toHaveText('$175.00');
  await bill(page).getByRole('button', { name: 'Listo' }).click();
  await expect(bill(page)).toHaveCount(0);
  await expect(page.getByTestId('stale-bill')).toHaveCount(0);
});

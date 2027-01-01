import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink, tapDish, typePin } from './helpers';

/**
 * TM-2102 (proposed, recommended default, waiter loop r115): "35" typed for "0.35" kg of
 * arrachera went on the order at $16,800.00 with no question. The weight sheet now has quick
 * weights, asks "¿Seguro? 35 kg = $16,800.00" before a weight over 5 kg or a line over
 * $2,000.00, and the bill says the price per kilo. Against the mock with a dish of its own
 * (taken off the menu when the test ends), on a no-table order of its own tablet; the sale stays
 * on the tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const dishIds: string[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const total = (page: Page) => page.getByTestId('order-total');
const sheet = (page: Page) => page.getByRole('dialog');

async function makeKiloDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 48000, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  dishIds.push(id);
  const marked = await page.request.patch(`/v1/menu/items/${id}`, {
    headers: OWNER,
    data: { sold_by_weight: true },
  });
  expect(marked.ok()).toBe(true);
}

async function openDish(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  const tile = menu(page).getByRole('button', { name: new RegExp(name) });
  await expect(tile).toBeVisible();
  await tapDish(tile);
  await expect(sheet(page).getByLabel('Peso en kilos')).toBeVisible();
}

test.describe('a weighed dish: quick weights and one question before a slip (TM-2102)', () => {
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('a chip adds half a kilo; 35 kg asks and Corregir fixes it; 4.5 kg asks and adds', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const dish = `Arrachera ${Math.random().toString(36).slice(2, 7)}`;
    await makeKiloDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Venta rápida' })
      .click();
    await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();

    // One tap on "0.5 kg" fills the field; a normal weight goes on with no question.
    await openDish(page, dish);
    await sheet(page).getByRole('button', { name: '0.5 kg', exact: true }).click();
    await expect(sheet(page).getByLabel('Peso en kilos')).toHaveValue('0.5');
    await sheet(page)
      .getByRole('button', { name: /^Agregar.*\$240\.00/ })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(total(page)).toHaveText('$240.00');

    // The slip: "35" for "0.35". Agregar asks; Corregir goes back to the field, nothing added.
    await openDish(page, dish);
    await sheet(page).getByLabel('Peso en kilos').fill('35');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(sheet(page).getByRole('alert')).toHaveText('¿Seguro? 35 kg = $16,800.00');
    await expect(sheet(page).getByRole('button', { name: /^Agregar/ })).toHaveCount(0);
    await sheet(page).getByRole('button', { name: 'Corregir', exact: true }).click();
    await expect(sheet(page).getByRole('alert')).toHaveCount(0);
    await expect(sheet(page).getByLabel('Peso en kilos')).toBeFocused();
    await expect(total(page)).toHaveText('$240.00');
    await sheet(page).getByLabel('Peso en kilos').fill('0.35');
    await sheet(page)
      .getByRole('button', { name: /^Agregar.*\$168\.00/ })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(total(page)).toHaveText('$408.00');

    // Light but dear: 4.5 kg is $2,160.00, over $2,000.00. "Sí, agregar" adds it as typed.
    await openDish(page, dish);
    await sheet(page).getByLabel('Peso en kilos').fill('4.5');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(sheet(page).getByRole('alert')).toHaveText('¿Seguro? 4.5 kg = $2,160.00');
    await sheet(page).getByRole('button', { name: 'Sí, agregar', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(ticket(page)).toContainText('4.5 kg');
    await expect(total(page)).toHaveText('$2,568.00');

    // Cambiar on the newest line (4.5 kg, the one open on the ticket) asks the same before
    // Guardar ("Sí, guardar"); Corregir goes back, and 4 kg ($1,920.00) saves with no question.
    await ticket(page)
      .getByRole('button', { name: `Cambiar ${dish}` })
      .first()
      .click();
    const weight = sheet(page).getByLabel('Peso en kilos');
    await expect(weight).toHaveValue(/^4\.5/);
    await weight.fill('50');
    await sheet(page)
      .getByRole('button', { name: /^Guardar/ })
      .click();
    await expect(sheet(page).getByRole('alert')).toHaveText('¿Seguro? 50 kg = $24,000.00');
    await expect(
      sheet(page).getByRole('button', { name: 'Sí, guardar', exact: true }),
    ).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Corregir', exact: true }).click();
    await weight.fill('4');
    await sheet(page)
      .getByRole('button', { name: /^Guardar/ })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(total(page)).toHaveText('$2,328.00');

    // The bill says the price per kilo under each weighed dish.
    await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
    await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
    const bill = page.getByRole('dialog', { name: 'Cuenta', exact: true });
    await expect(bill.getByTestId('bill-row-per-kilo')).toHaveText([
      '$480.00 por kilo',
      '$480.00 por kilo',
      '$480.00 por kilo',
    ]);
  });

  test('a new weight typed while a PIN pad is open closes the pad and asks about the slip first', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const dish = `Arrachera ${Math.random().toString(36).slice(2, 7)}`;
    await makeKiloDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Venta rápida' })
      .click();
    await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();
    await openDish(page, dish);
    await sheet(page).getByRole('button', { name: '0.5 kg', exact: true }).click();
    await sheet(page)
      .getByRole('button', { name: /^Agregar.*\$240\.00/ })
      .click();
    await expect(sheet(page)).toHaveCount(0);

    // 20 % Promoción that Marisol allowed: $240.00 - $48.00.
    await ticket(page)
      .getByRole('button', { name: `Descuento en ${dish}` })
      .click();
    const discount = page.getByRole('dialog', { name: /^Descuento / });
    await discount.getByRole('button', { name: '20 %' }).click();
    await discount.getByRole('radio', { name: 'Promoción' }).click();
    await discount.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(discount).toHaveCount(0);
    await expect(total(page)).toHaveText('$192.00');

    // Cambiar to 0.75 kg: a new price, so Marisol's PIN pad opens in the sheet.
    const item = page.getByRole('dialog', { name: dish });
    await ticket(page)
      .getByRole('button', { name: `Cambiar ${dish}` })
      .click();
    const weight = item.getByLabel('Peso en kilos');
    await weight.fill('0.75');
    await item.getByRole('button', { name: 'Pedir PIN de gerente' }).click();
    const pad = item.getByTestId('item-discount-pin');
    await expect(pad).toBeVisible();

    // The slip typed while the pad is open: the pad closes, so no PIN can save 35 kg unasked.
    await weight.fill('35');
    await expect(pad).toHaveCount(0);
    await item.getByRole('button', { name: 'Pedir PIN de gerente' }).click();
    await expect(item.getByText(/^¿Seguro\? 35 kg = /)).toBeVisible();
    await item.getByRole('button', { name: 'Corregir', exact: true }).click();

    // Back to 0.75 kg: the pad again, Marisol's PIN, and 20 % off $360.00.
    await weight.fill('0.75');
    await item.getByRole('button', { name: 'Pedir PIN de gerente' }).click();
    await expect(pad).toBeVisible();
    await pad.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(item).toHaveCount(0);
    await expect(total(page)).toHaveText('$288.00');
  });
});

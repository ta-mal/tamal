import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { enter, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';

/**
 * Dishes sold by weight and at an open price, and the seat chooser (#720), against the mock.
 * Each test pairs a tablet with its own database, sells on a no-table order and keeps the
 * sale on the tablet. The dishes have names no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDishes(page: Page): Promise<{ kilo: string; market: string; both: string }> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const names = {
    kilo: unique('Arrachera'),
    market: unique('Pescado'),
    both: unique('Camarón'),
  };
  const make = async (name: string, price: number, marks: Record<string, boolean>) => {
    const answer = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price, modifier_group_ids: [] },
    });
    expect(answer.ok()).toBe(true);
    const { id } = (await answer.json()) as { id: string };
    const marked = await page.request.patch(`/v1/menu/items/${id}`, {
      headers: OWNER,
      data: marks,
    });
    expect(marked.ok()).toBe(true);
  };
  await make(names.kilo, 48000, { sold_by_weight: true });
  await make(names.market, 9000, { open_price: true });
  await make(names.both, 30000, { sold_by_weight: true, open_price: true });
  return names;
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const total = (page: Page) => page.getByTestId('order-total');
const sheet = (page: Page) => page.getByRole('dialog');

async function startCounterOrder(
  page: Page,
): Promise<{ kilo: string; market: string; both: string }> {
  const dishes = await makeDishes(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();
  return dishes;
}

async function dish(page: Page, name: string): Promise<Locator> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  const button = menu(page).getByRole('button', { name: new RegExp(name) });
  await expect(button).toBeVisible();
  return button;
}

test.describe('weight, open price and seat (#720)', () => {
  test('a dish by weight asks for kilos, says what is wrong, and charges price per kilo', async ({
    page,
  }) => {
    const { kilo } = await startCounterOrder(page);
    await tapDish(await dish(page, kilo));
    await expect(sheet(page)).toContainText('$480.00 por kilo');
    // No count stepper for a weight.
    await expect(sheet(page).getByRole('button', { name: 'Más', exact: true })).toHaveCount(0);

    const add = sheet(page).getByRole('button', { name: /^Agregar/ });
    await add.click();
    await expect(sheet(page).getByRole('alert')).toContainText('Escribe el peso en kilos');
    await sheet(page).getByLabel('Peso en kilos').fill('abc');
    await add.click();
    await expect(sheet(page).getByRole('alert')).toContainText('Revisa el peso');
    await sheet(page).getByLabel('Peso en kilos').fill('0,35');
    await expect(sheet(page)).toContainText('Aprox. $168.00');
    await add.click();

    await expect(sheet(page)).toHaveCount(0);
    await expect(ticket(page)).toContainText('0.35 kg');
    await expect(total(page)).toHaveText('$168.00');
  });

  test('the floor card of the order says kilos, not pieces (#749)', async ({ page }) => {
    const { kilo } = await startCounterOrder(page);
    await tapDish(await dish(page, kilo));
    await sheet(page).getByLabel('Peso en kilos').fill('2');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(ticket(page)).toContainText('2 kg');
    // The folio tells this order from the ones other tests leave on the floor.
    const folio = (await page.locator('.pos-folio').first().innerText()).trim();
    await leaveOrder(page);
    // Other tests' takeouts may fold this card away (#1300, #1345): open them all.
    // A role query leaves out a folded (hidden) card, so find it by its folio.
    const floorCard = page
      .getByRole('region', { name: 'Sin mesa' })
      .locator('[data-order-id]', { has: page.locator('.pos-folio', { hasText: folio }) });
    await floorCard.waitFor({ state: 'attached' });
    if (!(await floorCard.isVisible())) {
      await page.getByRole('button', { name: /^Ver todos/ }).click();
    }
    await floorCard.click();
    const card = page.getByRole('dialog');
    await expect(card).toContainText(kilo);
    await expect(card.locator('.pos-line-qty')).toHaveText('2 kg');
  });

  test('an open-price dish asks for the price; a change keeps the weight and takes a seat', async ({
    page,
  }) => {
    const { market, both } = await startCounterOrder(page);
    await tapDish(await dish(page, market));
    await sheet(page).getByLabel('Precio', { exact: true }).fill('125.50');
    await sheet(page).getByRole('button', { name: 'Asiento 2' }).click();
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(total(page)).toHaveText('$125.50');
    await expect(ticket(page)).toContainText('Asiento 2');

    // Change: the sheet opens with the price and the seat it had; the new price replaces the line.
    await ticket(page)
      .getByRole('button', { name: `Cambiar ${market}` })
      .click();
    await expect(sheet(page).getByLabel('Precio', { exact: true })).toHaveValue('125.50');
    await expect(sheet(page).getByRole('button', { name: 'Asiento 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet(page).getByLabel('Precio', { exact: true }).fill('99.99');
    await sheet(page)
      .getByRole('button', { name: /^Guardar/ })
      .click();
    await expect(total(page)).toHaveText('$99.99');
    await expect(ticket(page)).toContainText('Asiento 2');

    // Open price and weight: the price is per kilo, rounded once at the end ($320.00 x 0.333).
    await tapDish(await dish(page, both));
    await sheet(page).getByLabel('Precio por kilo').fill('320');
    await sheet(page).getByLabel('Peso en kilos').fill('0.333');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(ticket(page)).toContainText('0.333 kg');
    await expect(total(page)).toHaveText('$206.55');
  });
});

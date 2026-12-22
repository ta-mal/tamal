import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish, typePin } from './helpers';

/**
 * Discounts and courtesies (#169, proposed), against the mock API: a waiter asks and a manager
 * types their PIN; a manager gives it on their own name. The mock is shared and never reset, so
 * every test makes its own dish, sells on a table of its own and keeps what it sells on its own
 * tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no category.');
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Descuento / });

/** A table of this test's own with the dishes (name, price in centavos) on it, as `who`. */
async function orderWith(
  page: Page,
  who: { name: string; pin: string },
  prices: number[],
): Promise<string[]> {
  const tableLabel = await giveOwnTable(page);
  const names: string[] = [];
  for (const price of prices) names.push(await makeDish(page, price));
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${tableLabel}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${tableLabel}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  for (const name of names) {
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
    // The dish is on the ticket (and the list has scrolled to it) before anything else is
    // tapped: a tap on a line's button while a new dish moved the list could miss its click.
    await expect(ticket(page).getByRole('button', { name: `Descuento en ${name}` })).toBeVisible();
  }
  return names;
}

test.describe('discounts and courtesies (#169)', () => {
  test('a waiter asks, a manager types the PIN: 10 % comes off with who gave it and who allowed it', async ({
    page,
  }) => {
    const [name] = await orderWith(page, { name: 'Ana', pin: '3333' }, [4000]);
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await ticket(page)
      .getByRole('button', { name: `Descuento en ${name}` })
      .click();
    await expect(sheet(page)).toBeVisible();
    // Nothing chosen yet: the keys wait.
    await expect(sheet(page).locator('.pin-key').first()).toBeDisabled();
    await sheet(page).getByRole('button', { name: '10 %' }).click();
    await expect(page.getByTestId('discount-preview')).toContainText('$4.00');
    await sheet(page).getByRole('radio', { name: 'Promoción' }).click();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '9999');
    await expect(sheet(page)).toContainText('PIN incorrecto');
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await typePin(page, '1111');

    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$36.00');
    await expect(page.getByTestId('order-discount')).toHaveText('−$4.00');
    const line = ticket(page).getByTestId('line-discount');
    await expect(line).toContainText('10 %');
    await expect(line).toContainText('Promoción');
    await expect(line).toContainText('Lo dio Ana · Autorizó Marisol');
    // A dish with a discount is changed only after the discount is taken off.
    await ticket(page)
      .getByRole('button', { name: `Quitar el descuento de ${name}` })
      .click();
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await expect(ticket(page).getByTestId('line-discount')).toHaveCount(0);
  });

  test('a manager gives a courtesy on their own name, no PIN, and the dish is free', async ({
    page,
  }) => {
    const [name, other] = await orderWith(page, { name: 'Marisol', pin: '1111' }, [4000, 2500]);
    // A tablet shows the buttons of the selected line only (#1191): tap the dish first.
    await ticket(page)
      .locator('.pos-tline-main', { hasText: name ?? '' })
      .click();
    await ticket(page)
      .getByRole('button', { name: `Descuento en ${name}` })
      .click();
    await sheet(page).getByRole('radio', { name: 'Cortesía', exact: true }).click();
    await expect(sheet(page).getByRole('button', { name: 'Aplicar descuento' })).toBeDisabled();
    await sheet(page).getByRole('radio', { name: 'Cortesía de la casa' }).click();
    await sheet(page).getByRole('button', { name: 'Aplicar descuento' }).click();

    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$25.00');
    const line = ticket(page).getByTestId('line-discount');
    await expect(line).toContainText('Cortesía');
    await expect(line).toContainText('Cortesía de la casa');
    await expect(line).toContainText('Lo dio Marisol');
    await expect(line).not.toContainText('Autorizó');
    await ticket(page)
      .locator('.pos-tline-main', { hasText: other ?? '' })
      .click();
    await expect(ticket(page).getByRole('button', { name: `Descuento en ${other}` })).toBeVisible();
  });

  test('a discount on the whole check with odd centavos adds up exactly, and comes off again', async ({
    page,
  }) => {
    await orderWith(page, { name: 'Marisol', pin: '1111' }, [3333, 2500, 6501]);
    await expect(page.getByTestId('order-total')).toHaveText('$123.34');
    await ticket(page).getByRole('button', { name: 'Descuento a la cuenta' }).click();
    await sheet(page).getByRole('button', { name: '10 %' }).click();
    await sheet(page).getByRole('radio', { name: 'Promoción' }).click();
    await sheet(page).getByRole('button', { name: 'Aplicar descuento' }).click();

    // 12334 x 10 % = 1233.4: one rounding at the end, 1233 centavos.
    await expect(page.getByTestId('order-discount')).toHaveText('−$12.33');
    await expect(page.getByTestId('order-total')).toHaveText('$111.01');
    await expect(page.getByTestId('order-discount-note')).toContainText('Lo dio Marisol');
    await ticket(page).getByRole('button', { name: 'Quitar descuento a la cuenta' }).click();
    await expect(page.getByTestId('order-total')).toHaveText('$123.34');
    await expect(page.getByTestId('order-discount')).toHaveCount(0);
  });

  test('the discount sheet has no accessibility violations', async ({ page }) => {
    const [name] = await orderWith(page, { name: 'Ana', pin: '3333' }, [4000]);
    await ticket(page)
      .getByRole('button', { name: `Descuento en ${name}` })
      .click();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByRole('button', { name: '10 %' }).click();
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });

  test('an amount bigger than the dish is refused before anything is typed on the pad', async ({
    page,
  }) => {
    const [name] = await orderWith(page, { name: 'Marisol', pin: '1111' }, [4000]);
    await ticket(page)
      .getByRole('button', { name: `Descuento en ${name}` })
      .click();
    await sheet(page).getByRole('radio', { name: 'Monto' }).click();
    await sheet(page).getByLabel('Monto del descuento (pesos)').fill('45');
    await expect(sheet(page)).toContainText('El monto es mayor que lo que cuesta.');
    await sheet(page).getByRole('radio', { name: 'Promoción' }).click();
    await expect(sheet(page).getByRole('button', { name: 'Aplicar descuento' })).toBeDisabled();
    await sheet(page).getByLabel('Monto del descuento (pesos)').fill('12.50');
    await sheet(page).getByRole('button', { name: 'Aplicar descuento' }).click();
    await expect(page.getByTestId('order-total')).toHaveText('$27.50');
  });
});

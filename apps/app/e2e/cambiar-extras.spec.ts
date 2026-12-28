import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, typePin } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1831 (proposed, recommended default "cambiar-extras", waiter loop r53): a guest drops the
 * avocado (+$20) from a dish already sent. "Cambiar extras", untick, "Enviar cambio": the bill
 * goes from $180.00 to $160.00 once a manager typed their PIN, and Cocina reads "CAMBIO: sin
 * aguacate" on the same ticket. Against the mock API with a tablet, a table, a dish and an extras
 * group of its own, removed from the shared menu after each test.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

const dishIds: string[] = [];
const groupIds: string[] = [];

/** A dish of this test's own at $160.00 with an optional group: Aguacate +$20, Queso +$15. */
async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const group = await page.request.post('/v1/menu/modifier-groups', {
    headers: { ...OWNER, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      name: unique('Extras'),
      min_select: 0,
      max_select: 3,
      options: [
        { name: 'Aguacate', price_delta: 2000, sort_order: 1 },
        { name: 'Queso', price_delta: 1500, sort_order: 2 },
      ],
    },
  });
  expect(group.ok()).toBe(true);
  const groupId = ((await group.json()) as { id: string }).id;
  groupIds.push(groupId);
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 16000, modifier_group_ids: [groupId] },
  });
  expect(made.ok()).toBe(true);
  dishIds.push(((await made.json()) as { id: string }).id);
}

/** Ana the waiter sends the dish with Aguacate on a table of this test's own: $180.00. */
async function sentWithAvocado(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  const dish = unique('Alambre');
  await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  const tile = menu(page).locator('.pos-tile', { hasText: dish });
  await tile.getByRole('button', { name: '+ Extras' }).click();
  const extras = page.getByRole('dialog', { name: dish });
  // A tap that adds an extra adds the dish with it.
  await extras.locator('label.pos-opt', { hasText: 'Aguacate' }).click();
  await expect(extras).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$180.00');
  await ticket(page)
    .getByRole('button', { name: /^Enviar \(/ })
    .click();
  await expect(ticket(page).getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  const bar = page.locator('.pos-ticket-bar');
  if (await bar.isVisible()) await bar.click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  return dish;
}

test.describe('Cambiar extras on a sent dish (#1831)', () => {
  test.setTimeout(150_000);
  test.use({ actionTimeout: 20_000 });
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
    for (const id of groupIds.splice(0)) {
      await request.delete(`/v1/menu/modifier-groups/${id}`, { headers: OWNER });
    }
  });

  test('dropping the avocado lowers the bill to $160.00 with a manager PIN, and Cocina reads the change', async ({
    page,
  }) => {
    const dish = await sentWithAvocado(page);
    let taps = 0;
    const tap = async (target: Locator) => {
      await expect(target).toBeVisible();
      await expect(target).toBeEnabled();
      taps += 1;
      await target.click();
    };

    await tap(ticket(page).getByRole('button', { name: `Cambiar extras de ${dish}`, exact: true }));
    const sheet = page.getByRole('dialog', { name: `Cambiar extras de ${dish}` });
    await expect(sheet).toContainText('Ya está en cocina: les llega el cambio.');
    const avocado = sheet.locator('label.pos-opt', { hasText: 'Aguacate' });
    await expect(avocado.locator('input')).toBeChecked();
    // Nothing changed yet: the button says so and sends nothing.
    await expect(sheet.getByRole('button', { name: 'Marca o quita un extra' })).toBeVisible();
    await tap(avocado);
    await expect(avocado.locator('input')).not.toBeChecked();
    // Unticking never sends on its own: the button does, and says what the bill does.
    await expect(sheet).toBeVisible();
    await tap(sheet.getByRole('button', { name: 'Enviar cambio · −$20.00' }));
    expect(taps).toBe(3);

    // A lower price: a manager types their PIN, the same rule as Anular.
    const pin = page.getByRole('dialog', { name: `Cambiar extras de ${dish}` });
    await expect(pin).toContainText('La cuenta baja $20.00: un gerente lo autoriza.');
    await expect(page.getByTestId('order-total')).toHaveText('$180.00');
    await typePin(page, '1111');
    await expect(pin).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$160.00');
    await expect(
      page.getByRole('status').filter({ hasText: 'Cambio enviado a cocina.' }),
    ).toHaveCount(1);
    // The dish is still one dish on the ticket, with its new extras; no cancelled row.
    await expect(ticket(page).getByTestId('voided-toggle')).toHaveCount(0);

    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const card = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('cocina-change')).toHaveText('CAMBIO: sin aguacate');
  });

  test('adding cheese raises the bill to $195.00 with no PIN', async ({ page }) => {
    const dish = await sentWithAvocado(page);
    await ticket(page)
      .getByRole('button', { name: `Cambiar extras de ${dish}`, exact: true })
      .click();
    const sheet = page.getByRole('dialog', { name: `Cambiar extras de ${dish}` });
    await sheet.locator('label.pos-opt', { hasText: 'Queso' }).click();
    await sheet.getByRole('button', { name: 'Enviar cambio · +$15.00' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$195.00');
    await expect(page.locator('.pin-key')).toHaveCount(0);
  });

  test('Rehacer never takes off a priced extra: "Sin aguacate" points to Cambiar extras', async ({
    page,
  }) => {
    const dish = await sentWithAvocado(page);
    await ticket(page)
      .getByRole('button', { name: `Rehacer ${dish}`, exact: true })
      .click();
    const remake = page.getByRole('dialog', { name: `Rehacer ${dish}` });
    await expect(remake).toContainText(
      '¿Quitó o agregó un extra? Usa Cambiar extras: el precio sí cambia.',
    );
    await remake.getByRole('textbox').fill('Sin aguacate');
    const alert = remake.getByTestId('remake-priced-extra');
    await expect(alert).toContainText('Aguacate cuesta $20.00.');
    // Enviar sends nothing while the note takes off what the guest pays for.
    await expect(remake.getByRole('button', { name: 'Enviar a cocina' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await remake.getByRole('textbox').press('Enter');
    await expect(remake).toBeVisible();
    await alert.getByRole('button', { name: 'Cambiar extras' }).click();
    await expect(remake).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: `Cambiar extras de ${dish}` })).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$180.00');
  });
});

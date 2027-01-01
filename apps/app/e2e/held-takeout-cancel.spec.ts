import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink, tapDish, unfold } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2138 (proposed, recommended default, waiter loop r126): a take-out for later that is still
 * held from the kitchen ("Programado") is cancelled, or a dish of it taken off, with no manager's
 * PIN and no "¿Ya se preparó?": the reason tap does it. Against the mock API, on a tablet of its
 * own (what it sells stays on it), with its own dishes and an order name no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

async function removeDish(page: Page, id: string): Promise<void> {
  await page.request
    .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false }, timeout: 5_000 })
    .catch(() => undefined);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const voidSheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });
const cancelSheet = (page: Page) => page.getByRole('dialog', { name: /^Cancelar la cuenta / });

async function addDish(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(ticket(page).getByText(dish)).toBeVisible();
}

test.describe('a held ("Programado") take-out, cancelled with no PIN (TM-2138)', () => {
  test.setTimeout(150_000);

  test('Anular a dish and cancel the take-out: reason only, no PIN, gone from Programados', async ({
    page,
  }) => {
    const taco = unique('Gringa');
    const beer = unique('Corona');
    const ids = [await makeDish(page, taco), await makeDish(page, beer)];
    const who = unique('Nena');
    try {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();

      // A named take-out for 30 minutes, sent: held from the kitchen.
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Para llevar' })
        .click();
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
      await page.keyboard.type(who);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
      await addDish(page, taco);
      await addDish(page, beer);
      await page.getByTestId('pickup-bar').click();
      await page
        .getByRole('dialog')
        .getByRole('group', { name: '¿Para cuándo?' })
        .getByRole('button', { name: '30 min', exact: true })
        .click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await ticket(page)
        .getByRole('button', { name: /^Enviar \(/ })
        .click();
      await expect(ticket(page).getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);

      // The guest phones to cancel: the card ("Programado"), then "Seguir pedido".
      const card = page
        .getByRole('region', { name: 'Sin mesa' })
        .locator('[data-order-id]', { hasText: who });
      await unfold(page, card);
      await expect(card).toContainText('Programado');
      await card.click();
      await page
        .getByRole('dialog', { name: `${who} · Para llevar` })
        .getByRole('button', { name: 'Seguir pedido' })
        .click();
      await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
      await expect(ticket(page).getByText(beer)).toBeVisible();

      // Anular the beer: the sheet says the kitchen does not have it; the reason tap voids it.
      await ticket(page)
        .getByRole('button', { name: `Anular ${beer}` })
        .click();
      await expect(voidSheet(page)).toContainText(
        'Todavía no ha salido a cocina. Se anula sin PIN.',
      );
      await expect(voidSheet(page)).not.toContainText('¿Ya se preparó?');
      await expect(voidSheet(page).locator('.pin-key')).toHaveCount(0);
      await voidSheet(page).getByRole('radio', { name: 'Se acabó' }).click();
      await expect(voidSheet(page)).toHaveCount(0);
      await expect(ticket(page).getByTestId('voided-toggle')).toBeVisible();

      // Cancel the take-out: card words, the reason, and it is gone (4 taps from the card).
      await page.getByRole('button', { name: 'Cancelar cuenta' }).click();
      await expect(cancelSheet(page)).toContainText(
        'Todavía no ha salido a cocina. Se cancela sin PIN.',
      );
      await expect(cancelSheet(page)).not.toContainText('Ya hay platillos en cocina');
      await expect(cancelSheet(page)).not.toContainText('¿Ya se prepararon');
      await expect(cancelSheet(page).locator('.pin-key')).toHaveCount(0);
      await cancelSheet(page).getByRole('radio', { name: 'Se acabó' }).click();
      await expect(cancelSheet(page)).toHaveCount(0);
      await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toHaveCount(0);

      // Cocina's "Programados" no longer lists it, and no ticket of it is live.
      await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
      await expect(page.getByTestId('cocina')).toBeVisible();
      await expect(page.locator('.cocina-held-row', { hasText: who })).toHaveCount(0);
      await expect(page.getByTestId('cocina-ticket').filter({ hasText: taco })).toHaveCount(0);
    } finally {
      for (const id of ids) await removeDish(page, id);
    }
  });
});

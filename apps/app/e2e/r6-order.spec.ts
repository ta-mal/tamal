import { expect, type Page, test } from '@playwright/test';
import { leaveOrder } from './helpers';
import {
  expectNoSideScroll,
  floorAsAna,
  makeDishes,
  menu,
  openOrder,
  openOwnTable,
  post,
  shot,
  SIZES,
  tapFace,
  ticket,
  unique,
} from './r6-helpers';

/**
 * Blind round 6, the order screen: Deshacer reachable on a phone after "Repetir" (#1279), the
 * name of a takeout kept on narrow screens (#1282) and the bill that says the dish's choices and
 * note (#1286). Every dish, group and name here is made for the test; nothing reaches the server.
 */

const phone = { width: 390, height: 844 };

async function sentRound(page: Page): Promise<void> {
  const [cerveza, taco] = [unique('Cerveza'), unique('Taco')];
  await makeDishes(page, [cerveza, taco]);
  const label = await floorAsAna(page);
  await openOwnTable(page, label);
  await tapFace(page, cerveza);
  await tapFace(page, cerveza);
  await tapFace(page, taco);
  await openOrder(page);
  await ticket(page).getByRole('button', { name: 'Enviar (3)' }).click();
  // On a phone the order stays on screen after Enviar ("Todo enviado"); open its sheet again.
  await expect(page.getByText('Todo enviado')).toBeVisible();
  await openOrder(page);
}

test.describe('Deshacer after Repetir on a phone (#1279)', () => {
  test.use({ viewport: phone });

  test('the notice is above the order sheet: one tap takes the copies off', async ({ page }) => {
    await sentRound(page);
    await ticket(page)
      .getByRole('button', { name: /^Repetir/ })
      .click();
    const toast = page.getByTestId('added-toast');
    await expect(toast).toContainText('Se repitieron 3');
    await shot(page, '1279-phone-deshacer');
    // The tap must land on the button, not on the sheet under it (Playwright fails a covered one).
    await toast.getByRole('button', { name: 'Deshacer' }).click();
    await expect(ticket(page).locator('.pos-tline:not(.is-sent)')).toHaveCount(0);
  });
});

test.describe('the name of a takeout is the last thing to give way (#1282)', () => {
  for (const size of SIZES.filter((s) => s.width <= 800)) {
    test(`${size.name}: "Pedro · Para llevar" shows, cut with an ellipsis if need be`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      const dish = unique('Agua');
      await makeDishes(page, [dish]);
      await floorAsAna(page);
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Para llevar' })
        .click();
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      // Fill the box (it may open late on a slow machine), then save: typing blind could land
      // in the menu search.
      await page.getByRole('textbox', { name: 'Nombre' }).fill('Pedro');
      await page.getByRole('button', { name: 'Guardar' }).click();
      await expect(page.getByRole('dialog', { name: 'Nombre del pedido' })).toHaveCount(0);
      await tapFace(page, dish);
      await tapFace(page, dish);
      await openOrder(page);
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(page.getByText('Todo enviado').or(page.getByTestId('sent-toast'))).toBeVisible();
      await shot(page, `1282-${size.name}`);
      const title = page.getByRole('heading', { name: 'Pedro · Para llevar' });
      await expect(title).toBeVisible();
      // Not one letter: at least the name and its first words are on screen.
      const width = await title.evaluate((el) => el.clientWidth);
      expect(width).toBeGreaterThanOrEqual(80);
      await expectNoSideScroll(page);
      await expect(page.getByRole('button', { name: 'Cambiar nombre' })).toBeVisible();
      await leaveOrder(page).catch(() => undefined);
    });
  }
});

test.describe("the bill says the dish's choices and notes (#1286)", () => {
  test('tortilla choice and a note are under the dish on the bill', async ({ page }) => {
    const dish = unique('Tacos al pastor');
    const group = await post(page, '/menu/modifier-groups', {
      name: unique('Tortilla'),
      min_select: 1,
      max_select: 1,
      options: [
        { name: 'Maíz', price_delta: 0 },
        { name: 'Harina', price_delta: 0 },
      ],
    });
    await makeDishes(page, [dish], { modifier_group_ids: [group.id] });
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    const box = page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: dish }) });
    await box.getByRole('button', { name: 'Nota' }).click();
    const sheet = page.getByRole('dialog', { name: dish });
    await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
    await sheet.getByLabel(/^Maíz/).click();
    await expect(sheet).toBeHidden();
    await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
    await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
    const bill = page.getByTestId('bill-sheet');
    await expect(bill.getByTestId('bill-row-choices')).toHaveText('Maíz');
    await expect(bill.getByTestId('bill-row-note')).toContainText('Sin cebolla');
  });
});

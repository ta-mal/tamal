import { type BrowserContext, expect, test } from './base';
import { enter, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';
import { makeDishes, menu, OWNER, ticket, unique } from './r6-helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2309 (proposed, recommended default, blind loop r163): a take-out the cook marked Listo says
 * "Lista hace N min" (not a bare "Lista para entregar"), counted from the Listo. Its own dish and
 * name, one tablet signed in as Beto (who holds `pos.kitchen`). The clock is never faked (a fake
 * clock trips the wrong-clock banner): the amber at 10 minutes and the 40-minute case are pinned
 * by `kitchenWait.readyAge.test.ts`.
 */

const opened: BrowserContext[] = [];
const made: string[] = [];

test.describe('a ready take-out says how long it has waited (TM-2309)', () => {
  test.setTimeout(180_000);
  test.afterEach(async ({ request }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false } })
        .catch(() => undefined);
    }
  });

  test('the card reads "Lista hace 0 min" or 1 min right after Listo, not amber', async ({
    browser,
    page: apiPage,
  }) => {
    const stations = await apiPage.request.get('/v1/stations', { headers: OWNER });
    const kitchen = (
      (await stations.json()) as { items: { id: string; kind: string }[] }
    ).items.find((s) => s.kind === 'kitchen');
    if (kitchen === undefined) throw new Error('The demo has no kitchen station.');
    const dish = unique('Gringa');
    made.push(...(await makeDishes(apiPage, [dish], { station_id: kitchen.id })));
    const who = unique('Juan');

    const context = await browser.newContext({
      viewport: { width: 1024, height: 768 },
      locale: 'es-MX',
    });
    opened.push(context);
    const page = await context.newPage();
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();

    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
    await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
    await page.keyboard.type(who);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toHaveCount(0);
    await leaveOrder(page);

    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    const cooking = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(cooking).toHaveCount(1, { timeout: 40_000 });
    await cooking.getByRole('button', { name: /^Listo/ }).click();
    await expect(cooking).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();

    const card = page
      .getByRole('region', { name: 'Sin mesa' })
      .locator('[data-order-id]', { hasText: who });
    const pill = card.getByTestId('card-kitchen-ready');
    await expect(pill.locator('[aria-hidden="true"]').last()).toHaveText(/^Lista hace [01] min$/, {
      timeout: 40_000,
    });
    await expect(pill.locator('.pos-sr')).toHaveText(/^Lista hace (0 minutos|1 minuto)$/);
    await expect(pill).not.toHaveClass(/is-late/);
    await expect(card).not.toContainText('Lista para entregar');
  });
});

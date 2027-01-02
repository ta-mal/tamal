import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): a kids' combo whose
 * drink goes to Barra. The waiter sells it in 4 taps (the dish, then one choice per group), Enviar
 * sends the dish and dessert to Cocina and only the drink to Barra, each with the combo's name, and
 * Barra's "Listo" leaves Cocina's part waiting. Against the shared mock: its own table, its sales
 * kept on the tablet, and the dish and groups it made archived after. The rules are pinned by
 * `orderStore.combo.test.ts` and the shared vectors `combo_parts.json`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const madeItems: string[] = [];
const madeGroups: string[] = [];

async function post(page: Page, path: string, data: unknown): Promise<string> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return ((await answer.json()) as { id: string }).id;
}

/** "Menú infantil" at Cocina: Platillo, Bebida (Agua de jamaica sale por Barra) and Postre. */
async function makeCombo(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const listed = await page.request.get('/v1/stations', { headers: OWNER });
  const stations = ((await listed.json()) as { items: { id: string; kind: string }[] }).items;
  const cocina = stations.find((s) => s.kind === 'kitchen');
  const barra = stations.find((s) => s.kind === 'bar');
  if (first === undefined || cocina === undefined || barra === undefined) {
    throw new Error('The demo menu is missing.');
  }
  const group = async (label: string, options: { name: string; station_id?: string }[]) => {
    const id = await post(page, '/menu/modifier-groups', {
      name: unique(label),
      min_select: 1,
      max_select: 1,
      options: options.map((option) => ({ price_delta: 0, ...option })),
    });
    madeGroups.push(id);
    return id;
  };
  const platillo = await group('Platillo', [{ name: 'Mini quesadilla' }, { name: 'Molletes' }]);
  const bebida = await group('Bebida', [
    { name: 'Agua de jamaica', station_id: barra.id },
    { name: 'Leche' },
  ]);
  const postre = await group('Postre', [{ name: 'Helado' }, { name: 'Gelatina' }]);
  madeItems.push(
    await post(page, '/menu/items', {
      name,
      category_id: first.id,
      price: 11900,
      station_id: cocina.id,
      modifier_group_ids: [platillo, bebida, postre],
    }),
  );
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

async function station(page: Page, name: 'Cocina' | 'Barra'): Promise<void> {
  const chip = page
    .locator('.cocina-stations')
    .getByRole('button', { name: new RegExp(`^${name}( \\d+)?$`) });
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
}

test.describe('a combo’s parts at their own stations (#1725)', () => {
  test.afterEach(async ({ page }) => {
    for (const id of madeItems.splice(0)) {
      await page.request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
    for (const id of madeGroups.splice(0)) {
      await page.request
        .patch(`/v1/menu/modifier-groups/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('sold in 4 taps; Cocina gets the dish, Barra only the drink; Barra’s Listo leaves Cocina’s part', async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const combo = unique('Menú infantil');
    await makeCombo(page, combo);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    await tile(page, label).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(combo);
    const pedido = page.getByRole('region', { name: 'Pedido', exact: true });
    // The sale: the dish, then one choice per group; the last required choice adds it.
    let taps = 0;
    await tapDish(menu(page).getByRole('button', { name: new RegExp(combo) }));
    taps += 1;
    const sheet = page.getByRole('dialog', { name: combo });
    await expect(sheet).toBeVisible();
    for (const option of ['Mini quesadilla', 'Agua de jamaica', 'Helado']) {
      await sheet.getByLabel(new RegExp(`^${option}`)).click();
      taps += 1;
    }
    await expect(sheet).toBeHidden();
    expect(taps).toBe(4);
    await expect(pedido).toContainText('Agua de jamaica');
    await expect(pedido).toContainText('$119.00');
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    // Cocina: the combo with its dish and dessert, never the drink.
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    await station(page, 'Cocina');
    const atCocina = ticketOf(page, combo);
    await expect(atCocina).toHaveCount(1);
    await expect(atCocina).toContainText('Mini quesadilla');
    await expect(atCocina).toContainText('Helado');
    await expect(atCocina).not.toContainText('jamaica');

    // Barra: the combo with only its drink; its Listo clears Barra alone.
    await station(page, 'Barra');
    const atBarra = ticketOf(page, combo);
    await expect(atBarra).toHaveCount(1);
    await expect(atBarra).toContainText('Agua de jamaica');
    await expect(atBarra).not.toContainText('quesadilla');
    await atBarra.locator('.cocina-ready').click();
    await expect(ticketOf(page, combo)).toHaveCount(0);
    await station(page, 'Cocina');
    await expect(ticketOf(page, combo)).toHaveCount(1);
    await expect(ticketOf(page, combo)).toContainText('Mini quesadilla');
  });
});

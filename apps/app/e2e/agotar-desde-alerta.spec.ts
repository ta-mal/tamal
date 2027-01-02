import { expect, type Page, test } from './scoped';
import { openPlace, openTabletAs } from './shell-helpers';
import { makeDishes, OWNER, post, unique } from './r6-helpers';

/**
 * TM-2289 (proposed, recommended default "agotar-desde-alerta", blind loop r158): a manager reads
 * "Queda poco: <insumo>" in Alertas and takes the dishes that use it off sale in 3 taps: the
 * alert row, "Agotar platillos con <insumo>" (Agotar opens with those dishes ticked), "Agotar 2
 * platillos". "Agotados ahora" then says who, when and "por hoy", with "Hay de nuevo".
 * The ingredient and its recipes are this test's own (the mock keeps a storeroom per test); its
 * dishes are put back and archived at the end.
 */
const made: string[] = [];

async function isAvailable(page: Page, id: string): Promise<boolean> {
  const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  return ((await answer.json()) as { is_available: boolean }).is_available;
}

/** A low ingredient of its own and two dishes whose recipes use it. */
async function lowIngredientWithDishes(page: Page) {
  const places = await page.request.get('/v1/locations', { headers: OWNER });
  const [location] = ((await places.json()) as { items: { id: string }[] }).items;
  const ingredient = unique('Chile');
  const { id } = await post(page, '/ingredients', {
    name: ingredient,
    base_unit: 'g',
    levels: [{ location_id: location?.id, min_qty: '3000' }],
  });
  // the mock lists an ingredient's stock once it has moved: a count of 100 g is under its 3 kg
  await post(page, '/inventory/quick-counts', {
    location_id: location?.id,
    lines: [{ ingredient_id: id, entries: [{ qty: '100', unit: 'g' }] }],
  });
  const names = [unique('Salsa'), unique('Taco')];
  const ids = await makeDishes(page, names);
  made.push(...ids);
  for (const dish of ids) {
    await post(page, '/recipes', {
      target_kind: 'menu_item',
      target_id: dish,
      yield_qty: '1',
      status: 'confirmed',
      lines: [{ ingredient_id: id, qty: '100', unit: 'g' }],
    });
  }
  return { ingredient, names, ids };
}

const row = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Alertas pendientes' }).getByRole('listitem').filter({
    hasText: name,
  });

test.describe('Agotar platillos con un insumo que se acaba (TM-2289)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
    }
  });

  test('Marisol takes the dishes of a low ingredient off sale in 3 taps', async ({ page }) => {
    const { ingredient, names, ids } = await lowIngredientWithDishes(page);
    await openTabletAs(page, 'Marisol', '1111');
    await openPlace(page, 'Alertas');

    // tap 1: the alert row. The window names the dishes that use it, and offers the button.
    await row(page, ingredient).getByRole('button').click();
    const window = page.getByRole('dialog', { name: ingredient });
    for (const name of names) await expect(window.getByText(name)).toBeVisible();

    // tap 2: Agotar opens with those two dishes ticked, and nothing to type.
    await window.getByRole('button', { name: `Agotar platillos con ${ingredient}` }).click();
    const pick = page.getByTestId('cocina-agotar-sheet');
    await expect(pick).toBeVisible();
    await expect(pick.getByRole('searchbox')).toHaveCount(0);
    for (const name of names) {
      await expect(pick.getByRole('button', { name: `Agotar ${name}` })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
    const confirm = page.getByTestId('cocina-agotar-confirm');
    await expect(confirm).toHaveText('Agotar 2 platillos');

    // tap 3: both go out of sale.
    await confirm.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('alert-said')).toHaveText('2 platillos quedaron agotados.');
    for (const id of ids) {
      await expect.poll(() => isAvailable(page, id), { timeout: 30_000 }).toBe(false);
    }

    // "Agotados ahora" says it as Cocina's list does, and can put one back.
    const out = page.getByTestId('alert-out');
    for (const name of names) {
      const line = out.getByRole('listitem').filter({ hasText: name });
      await expect(line.getByTestId('alert-out-meta')).toHaveText(
        /^Marisol · \d{2}:\d{2} · por hoy$/,
      );
    }
    await out.getByRole('button', { name: `Hay de nuevo: ${names[0]}` }).click();
    await expect(out.getByRole('listitem').filter({ hasText: names[0] ?? '' })).toHaveCount(0);
    await expect(out.getByRole('listitem').filter({ hasText: names[1] ?? '' })).toHaveCount(1);
    await expect.poll(() => isAvailable(page, ids[0] ?? ''), { timeout: 30_000 }).toBe(true);
    expect(await isAvailable(page, ids[1] ?? '')).toBe(false);
  });

  test('without pos.sold_out the window lists the dishes and offers no button', async ({
    page,
  }) => {
    const { ingredient, names } = await lowIngredientWithDishes(page);
    // the server's answer for this person leaves the permission out; the screen shows no button
    await page.route('**/v1/me', async (route) => {
      const me = (await (await route.fetch()).json()) as { permissions: string[] };
      const permissions = me.permissions.filter((p) => p !== 'pos.sold_out');
      await route.fulfill({ json: { ...me, permissions } });
    });
    await openTabletAs(page, 'Marisol', '1111');
    await openPlace(page, 'Alertas');
    await row(page, ingredient).getByRole('button').click();
    const window = page.getByRole('dialog', { name: ingredient });
    for (const name of names) await expect(window.getByText(name)).toBeVisible();
    await expect(window.getByRole('button', { name: /^Agotar platillos con/ })).toHaveCount(0);
    // and no "Hay de nuevo" on "Agotados ahora" either
    await expect(page.getByRole('button', { name: /^Hay de nuevo/ })).toHaveCount(0);
  });
});

import { enter, lockTablet, pairByLink } from './helpers';
import { expect, type Page, test } from './scoped';
import { navigation, openTabletAs, places } from './shell-helpers';

/**
 * Inventario on a PIN tablet (#184), against the mock API. A PIN session only reads (#207) and
 * holds no `costing.read`: what is left shows without costs, with nothing to press. Marisol is the
 * demo manager (PIN 1111), Chuy the kitchen (4444), Beto the cashier (2222), Ana the waiter.
 */
const row = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Insumos', exact: true })
    .getByRole('listitem')
    .filter({ hasText: name });

for (const [name, pin] of [
  ['Marisol', '1111'],
  ['Chuy', '4444'],
] as const) {
  test(`${name} reads what is left on a tablet, with no costs and nothing to change`, async ({
    page,
  }) => {
    const movements: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/v1/inventory/movements')) movements.push(r.url());
    });
    await openTabletAs(page, name, pin);
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await expect(row(page, 'Aguacate Hass')).toHaveText(/Bajo mínimo.*700 g.*3 kg.*8 kg/);
    await expect(row(page, 'Piña')).toHaveText(/Por contar.*—/);
    const list = page.getByRole('list', { name: 'Insumos', exact: true });
    await expect(list).not.toContainText('$');
    await expect(list.getByRole('button')).toHaveCount(0);
    // it reads with the same filters
    await page.getByRole('button', { name: /^Bajo mínimo/ }).click();
    await expect(list.getByRole('listitem')).toHaveCount(1);
    for (const action of [
      'Llegó mercancía',
      'Merma',
      'Contar',
      'Nuevo insumo',
      'Importar',
      'Recetas',
    ]) {
      await expect(page.getByRole('button', { name: action, exact: true })).toHaveCount(0);
    }
    expect(movements).toEqual([]);
  });
}

test.describe('who gets the stock screen on a tablet (#185)', () => {
  for (const [name, pin] of [
    ['Beto', '2222'],
    ['Ana', '3333'],
  ] as const) {
    test(`${name} has no Inventario`, async ({ page }) => {
      await pairByLink(page);
      // Registered before the PIN is typed, so the answer cannot be missed (#924): the check
      // below must run after the server said what this session holds, not before.
      const me = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/v1/me' && r.status() === 200,
      );
      await enter(page, name, pin);
      await expect(page.getByRole('heading', { name: `Hola, ${name}` })).toBeVisible();
      await me;
      await expect.poll(() => places(page)).not.toContain('Inventario');
    });
  }

  test('a tablet a manager un-paired goes back to pairing when the stock screen finds out (#924)', async ({
    page,
  }) => {
    // Nothing else may notice first: the 5-second pull is held back, so only the stock call can.
    await page.route('**/v1/pos/sync/pull**', (route) => route.abort());
    const deviceId = await pairByLink(page);
    // The places come from what the server says this session holds (/v1/me): wait for that
    // answer, not for 5 s of it (#1343), as the Beto and Ana tests above do.
    const me = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/v1/me' && r.status() === 200,
    );
    await enter(page, 'Chuy', '4444');
    await expect(page.getByRole('heading', { name: 'Hola, Chuy' })).toBeVisible();
    await me;
    await expect.poll(() => places(page), { timeout: 15_000 }).toContain('Inventario');
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await expect(row(page, 'Aguacate Hass')).toBeVisible();
    const gone = await page.request.delete(`/v1/devices/${deviceId}`, {
      headers: { Authorization: 'Bearer mock-owner' },
    });
    expect(gone.ok()).toBe(true);
    // Away from the stock and back: the screen asks again, with the revoked device's token. The
    // screen may ask by itself first (then the buttons are gone and the clicks are not needed).
    const quick = { timeout: 3_000 };
    const nav = navigation(page);
    await nav
      .getByRole('button', { name: 'Cocina' })
      .click(quick)
      .then(() => nav.getByRole('button', { name: 'Inventario' }).click(quick))
      .catch(() => undefined);
    // Not "¿Quién eres?" (a lock): the tablet is no longer paired.
    await expect(
      page.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);
  });

  test('locking the tablet asks for a PIN again', async ({ page }) => {
    await openTabletAs(page, 'Beto', '2222');
    await lockTablet(page);
  });
});

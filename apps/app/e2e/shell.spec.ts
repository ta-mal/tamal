import { expect, test } from '@playwright/test';
import { pairByLink, enter } from './helpers';
import { ALL_PLACES, navigation, openTabletAs, places, signInDemo } from './shell-helpers';

/**
 * The app shell (#139): what each person sees comes from the permissions `GET /v1/me` gives
 * their session, and each module's code arrives only when it is opened.
 */
test.describe('what each person sees (#139)', () => {
  test('the demo waiter sees only the POS', async ({ page }) => {
    await openTabletAs(page, 'Ana', '3333');
    await expect(page.getByText('Con internet', { exact: true })).toBeVisible();
    expect(await places(page)).toEqual(['Mesas']);
    await expect(page.getByRole('heading', { name: 'Mesas' })).toBeVisible();
  });

  test('the demo owner sees the POS, the business and the admin areas', async ({ page }) => {
    await signInDemo(page, 'dueño');
    expect(await places(page)).toEqual(ALL_PLACES);
    for (const group of ['Punto de venta', 'Negocio', 'Administración']) {
      await expect(navigation(page).getByText(group, { exact: true })).toBeVisible();
    }
    // The manager's side opens where it always did: pairing a tablet.
    await expect(navigation(page).getByRole('button', { name: 'Dispositivos' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
  });

  test('the demo manager sees neither the finances nor the settings', async ({ page }) => {
    await signInDemo(page, 'gerente');
    expect(await places(page)).toEqual(
      ALL_PLACES.filter((place) => place !== 'Finanzas' && place !== 'Ajustes'),
    );
  });

  test('a PIN shows only what the PIN session may use: no admin, no costs', async ({ page }) => {
    await openTabletAs(page, 'Marisol', '1111');
    await expect(page.getByText('Con internet', { exact: true })).toBeVisible();
    expect(await places(page)).toEqual([
      'Mesas',
      'Caja',
      'Reportes',
      'Inventario',
      'Compras',
      'Alertas',
    ]);
  });

  test('the kitchen opens in the inventory, its only area', async ({ page }) => {
    await openTabletAs(page, 'Chuy', '4444');
    await expect(page.getByText('Con internet', { exact: true })).toBeVisible();
    expect(await places(page)).toEqual(['Inventario']);
    await expect(page.getByRole('heading', { name: 'Inventario' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Conteos/ })).toBeVisible();
  });

  test('with no network a cashier still gets the POS, from what the tablet knows', async ({
    page,
  }) => {
    await pairByLink(page);
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Beto', '2222');
    await expect(page.getByText('Sin internet: la tablet sigue funcionando.')).toBeVisible();
    expect(await places(page)).toEqual(['Mesas', 'Caja']);
  });
});

test.describe('edges of who sees what (#139)', () => {
  test('a kitchen PIN with no network is told its places come with the connection', async ({
    page,
  }) => {
    await pairByLink(page);
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Chuy', '4444');
    await expect(page.getByRole('heading', { name: 'Hola, Chuy' })).toBeVisible();
    await expect(
      page.getByText('Tus secciones aparecen cuando la tablet se conecte con Tamal.'),
    ).toBeVisible();
    await expect(page.getByText(/Todavía no se pueden abrir ventas/)).toHaveCount(0);
  });

  test('an account that may not pair tablets gets its own places, without Dispositivos', async ({
    page,
  }) => {
    // The mock answers `mock-<role>` as that role: here a cashier's account.
    await page.route('**/v1/**', (route) =>
      route.continue({
        headers: { ...route.request().headers(), authorization: 'Bearer mock-cashier' },
      }),
    );
    await signInDemo(page, 'gerente');
    expect(await places(page)).toEqual(['Mesas', 'Caja']);
    await expect(page.getByRole('heading', { name: 'Mesas', level: 1 })).toBeVisible();
  });

  test('a QR on screen survives a look at another place', async ({ page }) => {
    await signInDemo(page, 'dueño');
    const name = `Barra ${Math.random().toString(36).slice(2, 6)}`;
    await page.getByLabel('Nombre de la tablet').fill(name);
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(page.getByText(`Escanea este QR con la tablet “${name}”.`)).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await expect(page.getByRole('heading', { name: 'Inventario', level: 1 })).toBeVisible();
    await expect(page.getByText(`Escanea este QR con la tablet “${name}”.`)).toBeHidden();
    await navigation(page).getByRole('button', { name: 'Dispositivos' }).click();
    await expect(page.getByText(`Escanea este QR con la tablet “${name}”.`)).toBeVisible();
  });
});

test.describe('moving around (#139)', () => {
  test('choosing a place opens it and marks it as the current one', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    const heading = page.getByRole('heading', { name: 'Inventario', level: 1 });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(navigation(page).getByRole('button', { name: 'Inventario' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // Its sections, each saying what it will have.
    await page.getByRole('button', { name: /^Conteos/ }).click();
    await expect(page.getByText(/El conteo físico del almacén/)).toBeVisible();

    // The settings in the navigation are the real settings screen.
    await navigation(page).getByRole('button', { name: 'Ajustes' }).click();
    await expect(page.getByRole('heading', { name: 'Ajustes del restaurante' })).toBeVisible();
  });

  test('a module is downloaded only when it is opened', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (request) => {
      if (/\/modules\/(pos|erp|admin)\//.test(request.url())) asked.push(request.url());
    });
    await signInDemo(page, 'dueño');
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
    expect(asked.filter((url) => url.includes('/modules/erp/'))).toEqual([]);
    await navigation(page).getByRole('button', { name: 'Reportes' }).click();
    await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeVisible();
    expect(asked.some((url) => url.includes('/modules/erp/'))).toBe(true);
  });

  test('a module that cannot download says so, and the rest keeps working', async ({ page }) => {
    await page.route('**/modules/erp/**', (route) => route.abort('internetdisconnected'));
    await signInDemo(page, 'dueño');
    await navigation(page).getByRole('button', { name: 'Reportes' }).click();
    await expect(
      page.getByRole('heading', { name: 'No se pudo cargar esta sección' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Recargar la app' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Mesas' }).click();
    await expect(page.getByRole('heading', { name: 'Mesas', level: 1 })).toBeVisible();
  });

  test('locking the tablet from any place asks for a PIN again', async ({ page }) => {
    await openTabletAs(page, 'Chuy', '4444');
    await expect(page.getByRole('heading', { name: 'Inventario' })).toBeVisible();
    await page.getByRole('button', { name: 'Bloquear' }).click();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  });
});

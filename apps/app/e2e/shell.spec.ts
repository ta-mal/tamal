import type { Page } from '@playwright/test';
import { expect, test } from './scoped';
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
    expect(await places(page)).toEqual(['Mesas', 'Mi turno', 'Cocina']);
    // Exact: "Mis mesas" is a heading too once Ana holds a table, and it matches "Mesas" (#1269).
    await expect(page.getByRole('heading', { name: 'Mesas', exact: true })).toBeVisible();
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

  test('a PIN shows only what the PIN session may use: no admin, no costs, no purchases', async ({
    page,
  }) => {
    test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
    await openTabletAs(page, 'Marisol', '1111');
    // The POS first, from the tablet; the rest once the server answers for this PIN (#648: no
    // purchasing.read by PIN).
    await expect
      .poll(() => places(page), { timeout: 30_000 })
      .toEqual([
        'Mesas',
        'Caja',
        'Mi turno',
        'Ventas de hoy',
        'Impresoras',
        'Cocina',
        'Reportes',
        'Inventario',
        'Alertas',
      ]);
  });

  test('the kitchen opens on Cocina, with the stock area behind it (TM-1441)', async ({ page }) => {
    test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
    await openTabletAs(page, 'Chuy', '4444');
    await expect.poll(() => places(page), { timeout: 30_000 }).toEqual(['Cocina', 'Inventario']);
    await expect(page.getByTestId('cocina')).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await expect(page.getByRole('heading', { name: 'Inventario' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
  });

  test('with no network a cashier still gets the POS, from what the tablet knows', async ({
    page,
  }) => {
    await pairByLink(page);
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Beto', '2222');
    // TM-1568: one "Sin internet" chip, the sync chip's (design 9).
    await expect(page.getByRole('button', { name: 'Sin internet · se guarda aquí' })).toBeVisible();
    await expect(page.getByText('Sin internet: la tablet sigue funcionando.')).toHaveCount(0);
    expect(await places(page)).toEqual(['Mesas', 'Caja', 'Mi turno', 'Cocina']);
  });
});

/**
 * Chuy's list on the tablet with no POS place (the kitchen role had none before TM-1441), so the
 * empty-places screens of a person with nothing to open stay covered.
 */
async function chuyWithNoPosPlaces(page: Page): Promise<void> {
  await page.route('**/v1/pos/snapshot**', async (route) => {
    const real = await route.fetch();
    const body = (await real.json()) as {
      staff: { display_name: string; permissions: string[] }[];
    };
    const staff = body.staff.map((s) =>
      s.display_name === 'Chuy' ? { ...s, permissions: [] } : s,
    );
    await route.fulfill({ response: real, json: { ...body, staff } });
  });
}

test.describe('edges of who sees what (#139)', () => {
  test('a kitchen PIN with no network gets Cocina from what the tablet knows (TM-1441)', async ({
    page,
  }) => {
    await pairByLink(page);
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Chuy', '4444');
    await expect(page.getByRole('heading', { name: 'Hola, Chuy' })).toBeVisible();
    // The tablet has no stations to show with no network ever: its own empty state, not a wait.
    await expect(page.getByRole('region', { name: 'Cocina', exact: true })).toBeVisible();
    expect(await places(page)).toEqual(['Cocina']);
  });

  test('a person with no place and no network is told their places come with the connection', async ({
    page,
  }) => {
    await chuyWithNoPosPlaces(page);
    await pairByLink(page);
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Chuy', '4444');
    await expect(page.getByRole('heading', { name: 'Hola, Chuy' })).toBeVisible();
    await expect(
      page.getByText('Tus secciones aparecen cuando la tablet se conecte con Tamal.'),
    ).toBeVisible();
  });

  test('a person whose places the server refuses is not told to wait for a connection', async ({
    page,
  }) => {
    await chuyWithNoPosPlaces(page);
    await pairByLink(page);
    await page.route('**/v1/me', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'internal', message: 'boom', message_es: 'Algo falló.' }),
      }),
    );
    await enter(page, 'Chuy', '4444');
    await expect(page.getByRole('heading', { name: 'Hola, Chuy' })).toBeVisible();
    await expect(page.getByText('Con internet')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'No pudimos cargar tus secciones' }),
    ).toBeVisible();
    await expect(
      page.getByText('Tus secciones aparecen cuando la tablet se conecte con Tamal.'),
    ).toHaveCount(0);
  });

  test('a PIN session with no places shows the title with its body', async ({ page }) => {
    await pairByLink(page);
    await page.route('**/v1/me', async (route) => {
      const real = await route.fetch();
      const me = (await real.json()) as Record<string, unknown>;
      await route.fulfill({ response: real, json: { ...me, permissions: [] } });
    });
    await enter(page, 'Chuy', '4444');
    await expect(
      page.getByRole('heading', { name: 'Tu rol no tiene secciones en la app' }),
    ).toBeVisible();
    await expect(
      page.getByText('Pídele a quien administra el restaurante que revise tu rol.'),
    ).toBeVisible();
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
    expect(await places(page)).toEqual(['Mesas', 'Caja', 'Mi turno', 'Cocina']);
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
  test('a tablet that pairs while the manager looks at another place is still announced', async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    const name = `Barra ${Math.random().toString(36).slice(2, 6)}`;
    await page.getByLabel('Nombre de la tablet').fill(name);
    const made = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pairing-codes'));
    await page.getByRole('button', { name: 'Crear QR' }).click();
    const { qr_text: qrText } = (await (await made).json()) as { qr_text: string };
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await expect(page.getByRole('heading', { name: 'Inventario', level: 1 })).toBeVisible();
    const listed = page.waitForResponse(
      async (r) =>
        r.request().method() === 'GET' &&
        new URL(r.url()).pathname === '/v1/devices' &&
        (await r.text()).includes(name),
      { timeout: 15_000 },
    );
    const tablet = await page.context().newPage();
    await tablet.goto(new URL(qrText).pathname + new URL(qrText).hash);
    await tablet.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(tablet.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    await page.bringToFront();
    // The poll finds it while the manager is elsewhere: wait for the list that holds it.
    await listed;
    await navigation(page).getByRole('button', { name: 'Dispositivos' }).click();
    await expect(page.getByText(`“${name}” quedó vinculada.`)).toBeVisible();
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row.getByText('Nueva', { exact: true })).toBeVisible();
    // The QR is spent: the form is back, with no leftover QR.
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
  });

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
    // Its sections.
    await page.getByRole('button', { name: 'Recetas', exact: true }).click();
    await expect(page.getByRole('searchbox', { name: /^Buscar platillo/ })).toBeVisible();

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
    test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
    await openTabletAs(page, 'Chuy', '4444');
    // The places come from `/v1/me`, which can answer late on a loaded runner (#1345).
    await navigation(page).getByRole('button', { name: 'Inventario' }).click({ timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Inventario' })).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Bloquear' }).click();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  });
});

import type { Page } from '@playwright/test';
import { expect, test } from './scoped';
import { enter, lockTablet, pairByLink, typePin } from './helpers';
import {
  navigation,
  OFFICE,
  openPlace,
  openTabletAs,
  places,
  POS,
  signInDemo,
  SIZES,
} from './shell-helpers';

const more = (page: Page) => page.getByRole('dialog', { name: 'Más', exact: true });
const rows = (page: Page) => more(page).locator('.more-item b').allInnerTexts();

/**
 * The app shell (#139): what each person sees comes from the permissions `GET /v1/me` gives
 * their session, and each module's code arrives only when it is opened.
 */
test.describe('what each person sees (#139)', () => {
  test('a waiter starts on Mesas and has no way to the office (TM-2054 C3)', async ({ page }) => {
    const me = page.waitForResponse((r) => new URL(r.url()).pathname === '/v1/me');
    await openTabletAs(page, 'Ana', '3333');
    await expect(page.getByText('Con internet', { exact: true })).toBeVisible();
    // The server has said what this PIN may do, and it adds nothing.
    expect((await me).ok()).toBe(true);
    expect(await places(page)).toEqual(['Mesas', 'Mi turno', 'Cocina']);
    // Exact: "Mis mesas" is a heading too once Ana holds a table, and it matches "Mesas" (#1269).
    await expect(page.getByRole('heading', { name: 'Mesas', exact: true })).toBeVisible();
  });

  test('an owner starts on Finanzas, with the point of sale at the bottom (TM-2054 C1)', async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    expect(await places(page)).toEqual(OFFICE);
    await expect(page.getByRole('heading', { name: 'Finanzas', level: 1 })).toBeVisible();
    await expect(navigation(page).getByRole('button', { name: 'Finanzas' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await navigation(page).getByRole('button', { name: /^Más/ }).click();
    expect(await rows(page)).toEqual([
      'Alertas',
      'Salón y mesas',
      'Estaciones',
      'Dispositivos',
      'Impresoras',
      'Ajustes',
    ]);
  });

  test('a manager, who may not see Finanzas, starts on the next page they may (TM-2054 C2)', async ({
    page,
  }) => {
    await signInDemo(page, 'gerente');
    expect(await places(page)).toEqual(OFFICE.filter((place) => place !== 'Finanzas'));
    await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeVisible();
    await navigation(page).getByRole('button', { name: /^Más/ }).click();
    await expect(more(page).getByRole('button', { name: 'Dispositivos' })).toBeVisible();
    await expect(more(page).getByRole('button', { name: 'Ajustes' })).toHaveCount(0);
  });

  test('a PIN shows only what the PIN session may use: no admin, no costs, no purchases', async ({
    page,
  }) => {
    test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
    await openTabletAs(page, 'Marisol', '1111');
    // The POS first, from the tablet; the rest once the server answers for this PIN (#648: no
    // purchasing.read by PIN).
    await expect.poll(() => places(page), { timeout: 30_000 }).toEqual([...POS, 'Negocio']);
    await navigation(page).getByRole('button', { name: 'Negocio' }).click();
    expect(await places(page)).toEqual(['Reportes', 'Inventario', 'Más', 'Punto de venta']);
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    expect(await rows(page)).toEqual(['Alertas']);
  });

  test('the kitchen opens on Cocina, with the stock area behind it (TM-1441)', async ({ page }) => {
    test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
    await openTabletAs(page, 'Chuy', '4444');
    await expect.poll(() => places(page), { timeout: 30_000 }).toEqual(['Cocina', 'Negocio']);
    await expect(page.getByTestId('cocina')).toBeVisible();
    await openPlace(page, 'Inventario');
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
    // Its empty state, or the board if the first sync beat the cut; not a wait.
    await expect(page.getByRole('region', { name: 'Cocina', exact: true }).first()).toBeVisible();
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
    await openPlace(page, 'Dispositivos');
    const name = `Barra ${Math.random().toString(36).slice(2, 6)}`;
    await page.getByLabel('Nombre de la tablet').fill(name);
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(page.getByText(`Escanea este QR con la tablet “${name}”.`)).toBeVisible();
    await openPlace(page, 'Inventario');
    await expect(page.getByRole('heading', { name: 'Inventario', level: 1 })).toBeVisible();
    await expect(page.getByText(`Escanea este QR con la tablet “${name}”.`)).toBeHidden();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByText(`Escanea este QR con la tablet “${name}”.`)).toBeVisible();
  });
});

test.describe('moving around (#139)', () => {
  test('a tablet that pairs while the manager looks at another place is still announced', async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Dispositivos');
    const name = `Barra ${Math.random().toString(36).slice(2, 6)}`;
    await page.getByLabel('Nombre de la tablet').fill(name);
    const made = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pairing-codes'));
    await page.getByRole('button', { name: 'Crear QR' }).click();
    const { qr_text: qrText } = (await (await made).json()) as { qr_text: string };
    await openPlace(page, 'Inventario');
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
    await openPlace(page, 'Dispositivos');
    await expect(page.getByText(`“${name}” quedó vinculada.`)).toBeVisible();
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row.getByText('Nueva', { exact: true })).toBeVisible();
    // The QR is spent: the form is back, with no leftover QR.
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
  });

  test('choosing a place opens it and marks it as the current one', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Inventario');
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
    await openPlace(page, 'Ajustes');
    await expect(page.getByRole('heading', { name: 'Ajustes del restaurante' })).toBeVisible();
  });

  test('a module is downloaded only when it is opened', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (request) => {
      if (/\/modules\/(pos|erp|admin)\//.test(request.url())) asked.push(request.url());
    });
    await signInDemo(page, 'dueño');
    await expect(page.getByRole('heading', { name: 'Finanzas', level: 1 })).toBeVisible();
    const floor = () => asked.filter((url) => url.includes('/modules/admin/FloorAdmin'));
    expect(floor()).toEqual([]);
    await openPlace(page, 'Salón y mesas');
    await expect(page.getByRole('heading', { name: 'Salón y mesas', level: 1 })).toBeVisible();
    expect(floor()).not.toEqual([]);
  });

  test('a module that cannot download says so, and the rest keeps working', async ({ page }) => {
    await page.route('**/modules/erp/**', (route) => route.abort('internetdisconnected'));
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Reportes');
    await expect(
      page.getByRole('heading', { name: 'No se pudo cargar esta sección' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Recargar la app' })).toBeVisible();
    await openPlace(page, 'Mesas');
    await expect(page.getByRole('heading', { name: 'Mesas', level: 1 })).toBeVisible();
  });

  test('locking the tablet from any place asks for a PIN again', async ({ page }) => {
    test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
    await openTabletAs(page, 'Chuy', '4444');
    // The places come from `/v1/me`, which can answer late on a loaded runner (#1345).
    await openPlace(page, 'Inventario');
    await expect(page.getByRole('heading', { name: 'Inventario' })).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Bloquear' }).click();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  });
});

/** TM-2054: the office and the point of sale are two sides of one app. */
test.describe('the two sides (TM-2054)', () => {
  test('"Volver" goes back to the page the owner left (C4)', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Costos');
    await navigation(page).getByRole('button', { name: 'Punto de venta' }).click();
    await expect(page.getByRole('heading', { name: 'Mesas', level: 1 })).toBeVisible();
    expect(await places(page)).toEqual([
      ...POS.filter((place) => place !== 'Impresoras'),
      'Volver',
    ]);
    await openPlace(page, 'Caja');
    await navigation(page).getByRole('button', { name: 'Volver a administración' }).click();
    await expect(page.getByRole('heading', { name: 'Costos', level: 1 })).toBeVisible();
    expect(await places(page)).toEqual(OFFICE);
  });

  test('"Volver" goes back to the section too', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Inventario');
    await page.getByRole('button', { name: 'Recetas', exact: true }).click();
    // A tap on the place they are on changes nothing.
    await openPlace(page, 'Inventario');
    await openPlace(page, 'Mesas');
    await navigation(page).getByRole('button', { name: 'Volver a administración' }).click();
    await expect(page.getByRole('list', { name: 'Recetas', exact: true })).toBeVisible();
    await openPlace(page, 'Costos');
    await page.getByRole('tab', { name: 'Precios de insumos' }).click();
    await openPlace(page, 'Mesas');
    await navigation(page).getByRole('button', { name: 'Volver a administración' }).click();
    await expect(page.getByRole('tab', { name: 'Precios de insumos' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // Another page and back is a fresh start, as before.
    await openPlace(page, 'Reportes');
    await openPlace(page, 'Inventario');
    await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
  });

  for (const [who, bar, listed] of [
    [
      'dueño',
      ['Finanzas', 'Reportes', 'Inventario', 'Costos', 'Más'],
      ['Alertas', 'Salón y mesas', 'Estaciones', 'Dispositivos', 'Impresoras', 'Ajustes'],
    ],
    [
      'gerente',
      ['Reportes', 'Inventario', 'Costos', 'Más'],
      ['Alertas', 'Salón y mesas', 'Estaciones', 'Dispositivos', 'Impresoras'],
    ],
  ] as const) {
    test(`on a phone "Más" holds what the bar does not: ${who} (C5)`, async ({ page }) => {
      await page.setViewportSize(SIZES.phone);
      await signInDemo(page, who);
      expect(await places(page)).toEqual(bar);
      await navigation(page).getByRole('button', { name: /^Más/ }).click();
      expect(await rows(page)).toEqual(['Menú', 'Personal', 'Punto de venta', ...listed]);
      for (const place of ['Menú', 'Personal', ...listed]) {
        await more(page)
          .getByRole('button', { name: new RegExp(`^${place}`) })
          .click();
        await expect(more(page)).toHaveCount(0);
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
        await navigation(page).getByRole('button', { name: /^Más/ }).click();
      }
      await more(page).getByRole('button', { name: 'Punto de venta' }).click();
      await expect(page.getByRole('heading', { name: 'Mesas', level: 1 })).toBeVisible();
      expect(await places(page)).toEqual(['Mesas', 'Caja', 'Mi turno', 'Más', 'Volver']);
    });
  }

  test('Compras and Estaciones are the same screens in their new place (C6)', async ({ page }) => {
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Inventario');
    await page.getByRole('button', { name: 'Agregar', exact: true }).click();
    await page.getByRole('tab', { name: 'Compras' }).click();
    await expect(page.getByRole('list', { name: 'Compras', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Subir factura' })).toBeVisible();
    await page.keyboard.press('Escape');
    await openPlace(page, 'Estaciones');
    await expect(page.getByRole('heading', { name: 'Estaciones', level: 1 })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /Nueva estación|Agregar estación/ }),
    ).toBeVisible();
  });

  test('an address kept from Finanzas still opens it as it was (C6)', async ({ page }) => {
    await page.goto('/gerente?vista=desglose&periodo=mes');
    await page.getByRole('button', { name: 'Probar como dueño' }).click();
    await expect(page.locator('select[aria-label=Periodo]')).toHaveValue('month');
    await expect(page.getByRole('dialog', { name: 'Cuenta completa' })).toBeVisible();
  });

  test('the alerts that wait are counted on "Más" and beside Alertas (C7)', async ({ page }) => {
    await signInDemo(page, 'dueño');
    const button = navigation(page).getByRole('button', { name: /^Más/ });
    await expect(button).toHaveAccessibleName('Más 16 pendientes');
    await button.click();
    await expect(more(page).getByRole('button', { name: /^Alertas/ })).toHaveAccessibleName(
      'Alertas 16 pendientes',
    );
  });

  test('on a tablet the system Back closes "Más", and the page stays', async ({ page }) => {
    await openTabletAs(page, 'Marisol', '1111');
    await openPlace(page, 'Inventario');
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await expect(more(page)).toBeVisible();
    await page.goBack();
    await expect(more(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Inventario' })).toBeAttached();
    expect(page.url()).not.toBe('about:blank');
  });

  test('a PIN comes back to the office page it left when the tablet locked', async ({ page }) => {
    await openTabletAs(page, 'Marisol', '1111');
    await openPlace(page, 'Inventario');
    await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
    await lockTablet(page, { sameUser: true });
    await typePin(page, '1111');
    await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
    expect(await places(page)).toEqual(['Reportes', 'Inventario', 'Más', 'Punto de venta']);
  });

  test('"Volver" survives the idle lock', async ({ page }) => {
    await openTabletAs(page, 'Marisol', '1111');
    await openPlace(page, 'Inventario');
    await openPlace(page, 'Mesas');
    // twice: after a PIN the office is not on offer until `GET /v1/me` answers
    for (let lock = 0; lock < 2; lock += 1) {
      await lockTablet(page, { sameUser: true });
      await typePin(page, '1111');
      await expect(
        navigation(page).getByRole('button', { name: 'Volver a administración' }),
      ).toBeVisible();
    }
    await navigation(page).getByRole('button', { name: 'Volver a administración' }).click();
    await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
  });

  test('"Volver" knows the page the tablet locked on, though they go to Caja first', async ({
    page,
  }) => {
    await openTabletAs(page, 'Marisol', '1111');
    await openPlace(page, 'Inventario');
    await lockTablet(page, { sameUser: true });
    let answer: () => void = () => undefined;
    const held = new Promise<void>((go) => {
      answer = go;
    });
    await page.route('**/v1/me', async (route) => {
      await held;
      await route.continue();
    });
    await typePin(page, '1111');
    await navigation(page).getByRole('button', { name: 'Caja', exact: true }).click();
    answer();
    await navigation(page).getByRole('button', { name: 'Volver a administración' }).click();
    await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
  });

  test('"Más" closes when the PIN loses the office', async ({ page }) => {
    test.setTimeout(150_000); // the tablet asks again each minute
    await openTabletAs(page, 'Marisol', '1111');
    await openPlace(page, 'Inventario');
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await expect(more(page)).toBeVisible();
    await page.route('**/v1/me', async (route) => {
      const response = await route.fetch();
      const me = (await response.json()) as { permissions: string[] };
      me.permissions = me.permissions.filter((p) => p.startsWith('pos.'));
      await route.fulfill({ response, json: me });
    });
    await expect(more(page)).toHaveCount(0, { timeout: 80_000 });
    expect(await places(page)).toContain('Mesas');
  });
});

import { AxeBuilder } from '@axe-core/playwright';
import type { Locator, Route } from '@playwright/test';
import { expect, type Page, test } from './scoped';
import { animationsEnded, navigation, openPlace, openTabletAs, signInDemo } from './shell-helpers';

/**
 * Personal and the pages of "Más" (#2071): what the redesign keeps. Who sees each page and what of
 * it, what is typed and not saved, and what is said when an answer never arrives.
 */

const PAGES = ['Personal', 'Salón y mesas', 'Estaciones', 'Dispositivos', 'Impresoras', 'Ajustes'];

/** A manager of one place only (`Me.all_locations: false`). */
async function limited(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/v1/me',
    async (route) => {
      const answer = await route.fetch();
      const me = (await answer.json()) as Record<string, unknown>;
      const places = await page.request.get(new URL('/v1/locations', route.request().url()).href, {
        headers: route.request().headers(),
      });
      const first = ((await places.json()) as { items: { id: string; name: string }[] }).items[0];
      me.all_locations = false;
      me.locations = [{ id: first?.id, name: first?.name }];
      await route.fulfill({ response: answer, json: me });
    },
  );
}

test.describe('who sees what', () => {
  test('a manager of one place has the five pages, with no place to choose and no Ajustes', async ({
    page,
  }) => {
    await limited(page);
    await signInDemo(page, 'gerente');
    for (const name of PAGES.filter((each) => each !== 'Ajustes')) {
      await openPlace(page, name);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
      await expect(page.getByLabel('Sucursal', { exact: true })).toHaveCount(0);
    }
    await navigation(page).getByRole('button', { name: /^Más/ }).click();
    await expect(
      page.getByRole('dialog', { name: 'Más' }).getByRole('button', { name: 'Ajustes' }),
    ).toHaveCount(0);
  });

  test('a tablet opened with a PIN is not offered any of them, only its own printers', async ({
    page,
  }) => {
    await openTabletAs(page, 'Marisol', '1111');
    await navigation(page).getByRole('button', { name: 'Negocio' }).click();
    const more = navigation(page).getByRole('button', { name: /^Más/ });
    if ((await more.count()) > 0) await more.click();
    for (const name of PAGES.filter((each) => each !== 'Impresoras'))
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  });
});

const panel = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const UNKNOWN = 'No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.';

/** The write gets there and its answer does not come back. */
const loseAnswer = async (route: Route) => {
  await route.fetch();
  await route.abort('connectionreset');
};

/** What leaves its card or the screen, and the buttons under 48 px, of what is on screen. */
async function flaws(of: Locator): Promise<string[]> {
  return of.evaluate((box) => {
    const edge = box.getBoundingClientRect();
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      return (
        r.width > 1 &&
        r.height > 1 &&
        el.closest('.sr-only') === null &&
        getComputedStyle(el).visibility !== 'hidden'
      );
    };
    const out = [...box.querySelectorAll('*')].filter((el) => {
      const r = el.getBoundingClientRect();
      return shown(el) && (r.right > edge.right + 0.5 || r.left < edge.left - 0.5);
    });
    const small = [...box.querySelectorAll('button, [role=tab]')].filter(
      (el) => shown(el) && el.getBoundingClientRect().height < 47.5,
    );
    return [
      ...out.map((el) => `leaves: ${el.outerHTML.slice(0, 90)}`),
      ...small.map((el) => `small: ${el.outerHTML.slice(0, 90)}`),
    ];
  });
}

for (const width of [390, 360, 320]) {
  test(`C1 at ${width} px: nothing leaves the screen and every button is 48 px or more`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signInDemo(page, 'dueño');
    const check = async (what: string, of: Locator) => {
      await animationsEnded(page);
      expect(await flaws(of), what).toEqual([]);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(
        violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
        what,
      ).toEqual([]);
    };
    const main = page.locator('main');
    for (const name of PAGES) {
      await openPlace(page, name);
      await expect(page.locator('main .spinner')).toHaveCount(0);
      await check(name, main);
      if (name === 'Personal') {
        await page.getByRole('button', { name: 'Dar de baja a Ana' }).click();
        await check('dar de baja', main);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Agregar persona' }).click();
        await check('Agregar persona', panel(page, 'Agregar persona'));
        await page.keyboard.press('Escape');
      }
      if (name === 'Salón y mesas') {
        await page.getByRole('button', { name: /^Mesa T1/ }).click();
        await expect(page.getByRole('button', { name: /^Generar/ })).toBeVisible();
        await check('Mesa T1', panel(page, 'Mesa T1'));
        await page.keyboard.press('Escape');
      }
      if (name === 'Ajustes') {
        await page.getByRole('button', { name: 'Tipos de gasto y colores' }).click();
        await expect(page.getByRole('button', { name: /Nuevo tipo/ })).toBeInViewport();
        await expect(page.getByRole('button', { name: 'Guardar ajustes' })).toBeHidden();
        await check('Tipos de gasto y colores', main);
      }
    }
  });
}

test('every page takes the focus to its title when it is chosen, Dispositivos too', async ({
  page,
}) => {
  await signInDemo(page, 'dueño');
  for (const name of PAGES) {
    await openPlace(page, name);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      name === 'Ajustes' ? 'Ajustes del restaurante' : name,
    );
  }
});

test.describe('the QR code of a table (C4)', () => {
  /** Own answers: the mock keeps the codes, shared by every test. */
  async function openMesa(page: Page, lose = false): Promise<Locator> {
    let made = 0;
    await page.route('**/v1/locations/*/pay-tokens*', (route) =>
      route.fulfill({ json: { items: [], next_cursor: null } }),
    );
    await page.route('**/v1/locations/*/tables/*/pay-token', async (route) => {
      made += 1;
      if (lose && made > 1) return route.abort('connectionreset');
      const id = /tables\/([^/]+)\/pay-token/.exec(route.request().url())?.[1] ?? '';
      const token = `aaaaaaaaaaaaaaaaaaaaa${String(made)}`;
      return route.fulfill({
        status: 201,
        json: {
          table_id: id,
          token,
          url: `https://tamal.app/m#${token}`,
          created_at: '2026-12-14T10:00:00Z',
        },
      });
    });
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Salón y mesas');
    await page.getByRole('button', { name: /^Mesa 2/ }).click();
    const mesa = panel(page, 'Mesa 2');
    await mesa.getByRole('button', { name: 'Generar código' }).click();
    await expect(mesa.getByRole('img', { name: 'Código QR de mesa 2' })).toBeVisible();
    return mesa;
  }

  test('every way of closing warns first, and opened again it shows the same code', async ({
    page,
  }) => {
    const mesa = await openMesa(page);
    const warning = mesa.getByRole('alert').filter({ hasText: '¿Cerrar el código?' });
    const ways: [string, () => Promise<unknown>][] = [
      ['Cerrar', () => mesa.getByRole('button', { name: 'Cerrar', exact: true }).click()],
      ['Escape', () => page.keyboard.press('Escape')],
      ['outside', () => page.mouse.click(20, 400)],
      [
        'Back',
        () =>
          page.evaluate(() => {
            window.history.back();
          }),
      ],
      [
        'Back again',
        () =>
          page.evaluate(() => {
            window.history.back();
          }),
      ],
    ];
    for (const [way, close] of ways) {
      await close();
      await expect(warning, way).toBeVisible();
      await mesa.getByRole('button', { name: 'Seguir aquí' }).click();
      await expect(warning, way).toHaveCount(0);
      await expect(mesa.getByRole('img', { name: 'Código QR de mesa 2' }), way).toBeVisible();
    }
    // Saving the seats keeps the panel: the code is still there to print.
    await mesa.getByLabel('Lugares (opcional)').fill('5');
    await mesa.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(mesa.getByText('Mesa “2” guardada.')).toBeVisible();
    await expect(mesa.getByRole('img', { name: 'Código QR de mesa 2' })).toBeVisible();

    await page.keyboard.press('Escape');
    await mesa.getByRole('button', { name: 'Cerrar código' }).click();
    await expect(mesa).toHaveCount(0);
    await page.getByRole('button', { name: /^Mesa 2/ }).click();
    await expect(mesa.getByRole('img', { name: 'Código QR de mesa 2' })).toBeVisible();
    await expect(mesa.getByRole('button', { name: 'Imprimir', exact: true })).toBeVisible();
    expect(await page.content()).not.toContain('aaaaaaaaaaaaaaaaaaaaa1');
    await page.keyboard.press('Escape');
    await expect(warning).toBeVisible();
  });

  test('its texts are true: opening the table again prints it, until leaving the page', async ({
    page,
  }) => {
    const mesa = await openMesa(page);
    await expect(mesa).not.toContainText('una vez');
    await expect(
      mesa.getByText(
        'Mientras no salgas de Salón y mesas ni cambies de sucursal, puedes volver a abrir esta mesa para imprimirlo.',
      ),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(mesa.getByRole('alert')).toContainText(
      'Hasta que salgas de Salón y mesas o cambies de sucursal, puedes volver a abrir esta mesa para imprimirlo.',
    );
    await expect(mesa).not.toContainText('Imprimir códigos');
  });

  test('"Imprimir códigos" asks before it closes, every way, and says what can still be done', async ({
    page,
  }) => {
    const mesa = await openMesa(page);
    await page.keyboard.press('Escape');
    await mesa.getByRole('button', { name: 'Cerrar código' }).click();
    const print = page.getByRole('button', { name: 'Imprimir códigos' });
    await print.click();
    const sheet = page.getByRole('dialog', { name: 'Códigos QR para imprimir' });
    const close = sheet.getByRole('button', { name: 'Cerrar', exact: true });
    const warning = sheet.getByRole('alert');
    const ways: [string, () => Promise<unknown>][] = [
      ['Cerrar', () => close.click()],
      ['Escape', () => page.keyboard.press('Escape')],
      ['outside', () => sheet.click({ position: { x: 5, y: 5 } })],
      [
        'Back',
        () =>
          page.evaluate(() => {
            window.history.back();
          }),
      ],
      [
        'Back again',
        () =>
          page.evaluate(() => {
            window.history.back();
          }),
      ],
    ];
    for (const [way, leave] of ways) {
      await leave();
      await expect(warning, way).toContainText(
        'Puedes volver a imprimirlos hasta que salgas de Salón y mesas o cambies de sucursal.',
      );
      await expect(sheet.getByRole('button', { name: 'Seguir aquí' }), way).toBeFocused();
      await page.keyboard.press('Escape'); // the question, not the sheet
      await expect(warning, way).toHaveCount(0);
      await expect(close, way).toBeFocused();
    }
    await close.click();
    await sheet.getByRole('button', { name: 'Cerrar códigos' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(print).toBeFocused();
    // Again: the same codes, and it asks once more.
    await print.click();
    await expect(sheet.getByRole('img', { name: 'Código QR de mesa 2' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(warning).toBeVisible();
  });

  test('saving with the code in sight leaves the keyboard in the panel', async ({ page }) => {
    const mesa = await openMesa(page);
    await mesa.getByLabel('Lugares (opcional)').fill('7');
    await page.keyboard.press('Enter');
    await expect(mesa.getByText('Mesa “2” guardada.')).toBeVisible();
    await expect
      .poll(() => mesa.evaluate((panel) => panel.contains(document.activeElement)))
      .toBe(true);
  });

  test('no new code is made while the table is being saved', async ({ page }) => {
    const mesa = await openMesa(page);
    await page.route('**/v1/floor/tables/*', () => undefined); // never answers
    await mesa.getByRole('button', { name: 'Generar uno nuevo' }).click();
    await mesa.getByLabel('Lugares (opcional)').fill('7');
    await mesa.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(mesa.getByRole('button', { name: 'Sí, generar uno nuevo' })).toBeDisabled();
  });

  test('Imprimir puts only its sticker on paper', async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { printed: number }).printed = 0;
      window.print = () => {
        (window as unknown as { printed: number }).printed += 1;
      };
    });
    const mesa = await openMesa(page);
    await expect(page.locator('.qr-sticker')).toBeHidden();
    await mesa.getByRole('button', { name: 'Imprimir', exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.qr-sticker')).toHaveCount(1);
    await expect(page.locator('.qr-sticker')).toBeVisible();
    await expect(page.locator('.qr-sticker')).toContainText('Mesa 2');
    await expect(page.locator('#root')).toBeHidden();
  });

  test('a new code whose answer is lost: the one on screen is not shown as good', async ({
    page,
  }) => {
    const mesa = await openMesa(page, true);
    await mesa.getByRole('button', { name: 'Generar uno nuevo' }).click();
    await mesa.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    await expect(mesa.getByRole('alert')).toContainText('No sabemos si se generó');
    await expect(mesa.getByRole('img')).toHaveCount(0);
    await closedAndOpened(page, mesa);
    await expect(mesa.getByRole('img')).toHaveCount(0);
  });

  /** With no code on screen it closes at once. */
  async function closedAndOpened(page: Page, mesa: Locator): Promise<void> {
    await page.keyboard.press('Escape');
    await expect(mesa).toHaveCount(0);
    await page.getByRole('button', { name: /^Mesa 2/ }).click();
    await expect(mesa.getByRole('button', { name: /^Generar/ })).toBeEnabled();
  }

  test('a new code with an address that is not good: the earlier one, dead, is not shown', async ({
    page,
  }) => {
    const mesa = await openMesa(page);
    await page.route('**/v1/locations/*/tables/*/pay-token', (route) =>
      route.fulfill({
        status: 201,
        json: {
          table_id: /tables\/([^/]+)\/pay-token/.exec(route.request().url())?.[1] ?? '',
          token: 'bbbbbbbbbbbbbbbbbbbbbb',
          url: 'javascript:alert(1)',
          created_at: '2026-12-14T10:00:00Z',
        },
      }),
    );
    await mesa.getByRole('button', { name: 'Generar uno nuevo' }).click();
    await mesa.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    await expect(mesa.getByRole('alert')).toBeVisible();
    await expect(mesa.getByRole('img')).toHaveCount(0);
    await closedAndOpened(page, mesa);
    await expect(mesa.getByRole('img')).toHaveCount(0);
  });

  for (const how of ['answered', 'with its answer lost'] as const)
    test(`turned off, ${how}: its code is not shown any more`, async ({ page }) => {
      const mesa = await openMesa(page);
      await page.route('**/v1/locations/*/tables/*/pay-token', (route) =>
        how === 'answered' ? route.fulfill({ status: 204 }) : route.abort('connectionreset'),
      );
      await mesa.getByRole('button', { name: 'Desactivar código' }).click();
      await mesa.getByRole('button', { name: 'Sí, desactivar' }).click();
      await expect(
        mesa.getByText(
          how === 'answered' ? 'Código de Mesa 2 desactivado.' : 'No sabemos si se desactivó.',
        ),
      ).toBeVisible();
      await expect(mesa.getByRole('img')).toHaveCount(0);
      await closedAndOpened(page, mesa);
      await expect(mesa.getByRole('img')).toHaveCount(0);
    });

  test('with every table already holding a code, one is printed again without touching the others', async ({
    page,
  }) => {
    const live = new Set<string>();
    const made: string[] = [];
    await page.route(/\/v1\/floor\/tables(\?|$)/, async (route) => {
      const answer = await route.fetch();
      const body = (await answer.json()) as { items: { id: string }[] };
      for (const each of body.items) live.add(each.id);
      await route.fulfill({ response: answer, json: body });
    });
    await page.route('**/v1/locations/*/pay-tokens*', (route) =>
      route.fulfill({
        json: {
          items: [...live].map((table_id) => ({ table_id, created_at: '2026-12-01T10:00:00Z' })),
          next_cursor: null,
        },
      }),
    );
    await page.route('**/v1/locations/*/tables/*/pay-token', (route) => {
      const table_id = /tables\/([^/]+)\/pay-token/.exec(route.request().url())?.[1] ?? '';
      made.push(table_id);
      const token = `aaaaaaaaaaaaaaaaaaaaa${String(made.length)}`;
      return route.fulfill({
        status: 201,
        json: {
          table_id,
          token,
          url: `https://tamal.app/m#${token}`,
          created_at: '2026-12-14T10:00:00Z',
        },
      });
    });
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Salón y mesas');
    await expect(page.getByRole('button', { name: /^Mesa 2/ })).toBeVisible();
    // The tables may be answered after the codes: asked again, every table has one.
    await openPlace(page, 'Estaciones');
    await openPlace(page, 'Salón y mesas');
    // The page opened again reads its tables again: count them once the list is back.
    await expect(page.getByRole('button', { name: /^Mesa 2/ })).toBeVisible();
    const tables = await page.locator('li.table-tile:not(.table-tile-new)').count();
    expect(tables).toBeGreaterThan(2);

    await page.getByRole('button', { name: /^Mesa 2/ }).click();
    const mesa = panel(page, 'Mesa 2');
    await expect(mesa.getByText('Por seguridad no se puede volver a mostrar')).toBeVisible();
    await mesa.getByRole('button', { name: 'Generar uno nuevo' }).click();
    await mesa.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    const qr = mesa.getByRole('img', { name: 'Código QR de mesa 2' });
    const drawn = await qr.locator('path').last().getAttribute('d');
    await page.keyboard.press('Escape');
    await expect(mesa.getByRole('alert')).toContainText('puedes volver a abrir esta mesa');
    await mesa.getByRole('button', { name: 'Cerrar código' }).click();

    await page.getByRole('button', { name: /^Mesa 2/ }).click();
    await expect(qr.locator('path').last()).toHaveAttribute('d', drawn ?? '');
    await expect(mesa.getByRole('button', { name: 'Imprimir', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await mesa.getByRole('button', { name: 'Cerrar código' }).click();

    // The whole sheet is another thing: it says how many codes it would replace.
    await page.getByRole('button', { name: 'Imprimir códigos' }).click();
    await expect(
      page.getByText(
        `Se imprimen todas las mesas de la sucursal. ${String(tables - 1)} ya tienen un código que no se puede volver a mostrar: se generará uno nuevo para cada una y los anteriores dejarán de funcionar. ¿Continuar?`,
      ),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    expect(made).toHaveLength(1);
  });
});

test.describe('a save whose answer is lost', () => {
  test('an edit: the same one goes again and is known to be stored, also if the read fails once', async ({
    page,
  }) => {
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Estaciones');
    let patches = 0;
    let reads = 0;
    let stored: Record<string, unknown> = {};
    await page.route(/\/stations\/[^/?]+$/, async (route) => {
      if (route.request().method() === 'GET') {
        reads += 1;
        if (reads === 1) return route.abort('connectionreset');
        return route.fulfill({ json: stored });
      }
      patches += 1;
      if (patches === 1) {
        const answer = await route.fetch();
        stored = { ...((await answer.json()) as Record<string, unknown>), version: 2 };
        return route.abort('connectionreset');
      }
      return route.fulfill({
        status: 409,
        json: { error: { code: 'version_conflict', message: 'x', message_es: 'Cambió.' } },
      });
    });
    await page.getByRole('button', { name: 'Editar Barra' }).click();
    const form = panel(page, 'Editar Barra');
    const save = form.getByRole('button', { name: 'Guardar', exact: true });
    await form.getByLabel('Nombre de la estación').fill('Barra fría');
    await save.click();
    await expect(form.getByRole('alert')).toHaveText(UNKNOWN);
    await expect(form.getByLabel('Nombre de la estación')).toBeDisabled();
    await save.click();
    await expect.poll(() => reads).toBe(1);
    await expect(form.getByRole('alert')).toHaveText(UNKNOWN);
    await save.click();
    await expect(page.getByText('Estación “Barra fría” guardada.')).toBeVisible();
    await expect(form).toHaveCount(0);
  });

  test('closed without knowing: it asks, says so and reads the list again', async ({ page }) => {
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Personal');
    await page.route(
      (url) => url.pathname === '/v1/staff',
      (route) => (route.request().method() === 'POST' ? loseAnswer(route) : route.fallback()),
    );
    await page.getByRole('button', { name: 'Agregar persona' }).click();
    const form = panel(page, 'Agregar persona');
    await form.getByLabel('Nombre').fill('Lupita');
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(form.getByRole('alert')).toHaveText(UNKNOWN);
    await page.keyboard.press('Escape');
    await form.getByRole('button', { name: 'Salir sin guardar' }).click();
    await expect(page.getByRole('alert')).toHaveText(
      'No sabemos si se guardó. Revísalo en la lista.',
    );
    await expect(page.getByRole('listitem').filter({ hasText: 'Lupita' })).toHaveCount(1);
  });

  test('a PIN: it stays typed, unseen, and the same goes again', async ({ page }) => {
    const said: string[] = [];
    page.on('console', (m) => said.push(m.text()));
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Personal');
    const sent: unknown[] = [];
    await page.route('**/v1/staff/*/pin', (route) => {
      sent.push(route.request().postDataJSON());
      return sent.length === 1 ? loseAnswer(route) : route.fallback();
    });
    await page.getByRole('button', { name: 'Cambiar PIN de Ana' }).click();
    const form = panel(page, 'PIN de Ana');
    await form.getByLabel('PIN nuevo (4 a 6 números)').fill('9753');
    await form.getByLabel('Repite el PIN').fill('9753');
    await form.getByRole('button', { name: 'Guardar PIN' }).dblclick();
    await expect(form.getByRole('alert')).toHaveText(UNKNOWN);
    expect(await page.content()).not.toContain('9753');
    await form.getByRole('button', { name: 'Guardar PIN' }).click();
    await expect(page.getByText('Se guardó el PIN de Ana.')).toBeVisible();
    expect(sent).toEqual([{ pin: '9753' }, { pin: '9753' }]);
    expect(page.url()).not.toContain('9753');
    expect(said.join('\n')).not.toContain('9753');
  });
});

test('a PIN with no answer, then refused for too many tries: still nobody knows', async ({
  page,
}) => {
  await signInDemo(page, 'gerente');
  await openPlace(page, 'Personal');
  let sent = 0;
  await page.route('**/v1/staff/*/pin', (route) => {
    sent += 1;
    if (sent === 1) return loseAnswer(route);
    return route.fulfill({
      status: 429,
      json: { error: { code: 'rate_limited', message: 'x', message_es: 'Espera un momento.' } },
    });
  });
  await page.getByRole('button', { name: 'Cambiar PIN de Ana' }).click();
  const form = panel(page, 'PIN de Ana');
  await form.getByLabel('PIN nuevo (4 a 6 números)').fill('6602');
  await form.getByLabel('Repite el PIN').fill('6602');
  await form.getByRole('button', { name: 'Guardar PIN' }).click();
  await expect(form.getByRole('alert')).toHaveText(UNKNOWN);
  await form.getByRole('button', { name: 'Guardar PIN' }).click();
  await expect(form.getByRole('alert')).toHaveText('No sabemos si se guardó. Espera un momento.');
  await expect(form.getByLabel('Repite el PIN')).toHaveValue('6602');
  await page.keyboard.press('Escape');
  await form.getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(page.getByRole('alert')).toContainText('No sabemos si se guardó el PIN de Ana');
});

test('the copy of the panel that slides out carries no PIN, and looks the same', async ({
  page,
}) => {
  await signInDemo(page, 'gerente');
  await openPlace(page, 'Personal');
  await page.getByRole('button', { name: 'Cambiar PIN de Ana' }).click();
  const form = panel(page, 'PIN de Ana');
  await form.getByLabel('PIN nuevo (4 a 6 números)').fill('583914');
  await form.getByLabel('Repite el PIN').fill('583914');
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver((changes) => {
      for (const node of changes.flatMap((c) => [...c.addedNodes]))
        if (node instanceof HTMLElement && node.classList.contains('slide-panel-out'))
          seen.push(...[...node.querySelectorAll('input')].map((input) => input.value));
    }).observe(document.body, { childList: true });
  });
  await form.getByRole('button', { name: 'Guardar PIN' }).click();
  await expect(form).toHaveCount(0);
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen.map((value) => value.length)).toEqual([6, 6]);
  expect(seen).not.toContain('583914');
});

test('spaces around a name are not a change: nothing to save, and closing does not ask', async ({
  page,
}) => {
  await signInDemo(page, 'gerente');
  for (const [where, opener, name, label] of [
    ['Personal', 'Editar a Ana', 'Editar a Ana', 'Nombre'],
    ['Estaciones', 'Editar Barra', 'Editar Barra', 'Nombre de la estación'],
    ['Salón y mesas', 'Editar Salón', 'Editar Salón', 'Nombre del área'],
    ['Salón y mesas', /^Mesa T2/, 'Mesa T2', 'Número o nombre de la mesa'],
  ] as const) {
    await openPlace(page, where);
    await page.getByRole('button', { name: opener }).click();
    const form = panel(page, name);
    const field = form.getByLabel(label, { exact: true });
    await field.fill(`${await field.inputValue()}   `);
    await expect(form.getByRole('button', { name: 'Guardar', exact: true }), name).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(form, name).toHaveCount(0);
  }
});

test('a new name that moves the row in the list leaves the focus on its own button', async ({
  page,
}) => {
  await signInDemo(page, 'gerente');
  await openPlace(page, 'Estaciones');
  await page.getByRole('button', { name: 'Editar Barra' }).click();
  await panel(page, 'Editar Barra').getByLabel('Nombre de la estación').fill('Zona fría');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Editar Zona fría' })).toBeFocused();

  await openPlace(page, 'Personal');
  await page.getByRole('button', { name: 'Editar a Ana' }).click();
  await panel(page, 'Editar a Ana').getByLabel('Nombre', { exact: true }).fill('Zoila');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Editar a Zoila' })).toBeFocused();
});

test.describe('someone else renames it while its panel is open', () => {
  for (const [where, list, was, archive, yes, opener, name, label] of [
    [
      'Salón y mesas',
      'tables',
      'T3',
      'Archivar mesa',
      'Sí, archivar',
      /^Mesa T3/,
      /^Mesa /,
      'Número o nombre de la mesa',
    ],
    [
      'Salón y mesas',
      'areas',
      'Terraza',
      'Archivar Terraza',
      'Sí, archivar',
      'Editar Terraza',
      /^Editar /,
      'Nombre del área',
    ],
    [
      'Estaciones',
      'stations',
      'Barra',
      'Archivar Barra',
      'Sí, archivar',
      'Editar Barra',
      /^Editar /,
      'Nombre de la estación',
    ],
    [
      'Personal',
      'staff',
      'Ana',
      'Dar de baja a Ana',
      'Sí, dar de baja',
      'Editar a Ana',
      /^Editar /,
      'Nombre',
    ],
  ] as const)
    test(`${list}: a refused archive reads it again, and saving over it says so first`, async ({
      page,
    }) => {
      let renamed = false;
      let release: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const versions: unknown[] = [];
      const refuse = (route: Route, code: string, message_es: string) =>
        route.fulfill({ status: 409, json: { error: { code, message: 'x', message_es } } });
      await page.route(
        (url) => new RegExp(`/v1/(floor/)?${list}(/|$)`).test(url.pathname),
        async (route) => {
          const method = route.request().method();
          if (method === 'DELETE') {
            renamed = true;
            return refuse(route, 'conflict', 'Está en uso.');
          }
          if (method === 'PATCH') {
            const body = route.request().postDataJSON() as { version: number };
            versions.push(body.version);
            if (body.version !== 50) return refuse(route, 'version_conflict', 'Cambió.');
            return route.fallback();
          }
          if (!renamed) return route.fallback();
          const answer = await route.fetch();
          const json = (await answer.json()) as { items: Record<string, unknown>[] };
          for (const row of json.items)
            for (const key of ['label', 'name', 'display_name'])
              if (row[key] === was) Object.assign(row, { [key]: 'Privado', version: 50 });
          await wait;
          return route.fulfill({ response: answer, json });
        },
      );
      await signInDemo(page, 'gerente');
      await openPlace(page, where);
      const form = page.getByRole('dialog', { name });
      const inPanel = list === 'tables';
      if (inPanel) await page.getByRole('button', { name: opener }).click();
      await page.getByRole('button', { name: archive, exact: true }).click();
      await page.getByRole('button', { name: yes }).click();
      await expect(page.getByText('Está en uso.')).toBeVisible();
      if (!inPanel) {
        await page.getByRole('button', { name: 'Cancelar' }).click();
        await page.getByRole('button', { name: opener }).click();
      }
      const field = form.getByLabel(label, { exact: true });
      await field.fill('Rincón');
      const read = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/${list}`));
      release();
      await read;
      await page.waitForTimeout(300); // the list is on screen under the panel
      const save = form.getByRole('button', { name: 'Guardar', exact: true });
      await save.click();
      await expect(form.getByRole('alert').filter({ hasText: 'Cambió.' })).toBeVisible();
      await expect(field).toHaveValue('Rincón');
      await expect(form.getByRole('heading', { level: 2 })).toContainText('Privado');
      await save.click();
      await expect.poll(() => versions.length).toBe(2);
      expect(versions[0]).not.toBe(50);
      expect(versions[1]).toBe(50);
    });
});

test.describe('an archive that is slow or gets no answer', () => {
  /** Holds the DELETE until `answer` is called with what becomes of it. */
  async function held(page: Page) {
    let answer: (how: 'refused' | 'lost') => void = () => undefined;
    const how = new Promise<'refused' | 'lost'>((resolve) => {
      answer = resolve;
    });
    await page.route(
      () => true,
      async (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        if ((await how) === 'lost') return route.abort('connectionreset');
        return route.fulfill({
          status: 409,
          json: { error: { code: 'in_use', message: 'x', message_es: 'Tiene mesas activas.' } },
        });
      },
    );
    return (value: 'refused' | 'lost') => {
      answer(value);
    };
  }

  test('a table: its panel cannot be closed meanwhile, and closed later it says nobody knows', async ({
    page,
  }) => {
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Salón y mesas');
    const answer = await held(page);
    await page.getByRole('button', { name: /^Mesa T1/ }).click();
    const mesa = panel(page, 'Mesa T1');
    await mesa.getByRole('button', { name: 'Archivar mesa' }).click();
    await mesa.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(mesa.getByLabel('Lugares (opcional)')).toBeDisabled();
    await mesa.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.mouse.click(20, 400);
    await expect(mesa).toBeVisible();
    await expect(mesa.getByRole('alert')).toHaveCount(0);
    answer('lost');
    await expect(mesa.getByRole('alert')).toHaveText(UNKNOWN);
    await mesa.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await expect(mesa).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveText(
      'No sabemos si se guardó. Revísalo en la lista.',
    );
  });

  test('one request at a time: nothing is archived while something is being saved', async ({
    page,
  }) => {
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Salón y mesas');
    let release: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/v1\/floor\/(tables|areas)\/[^/?]+$/, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await wait;
      return route.fulfill({
        status: 422,
        json: { error: { code: 'validation_error', message: 'x', message_es: 'No se puede.' } },
      });
    });
    await page.getByRole('button', { name: /^Mesa T1/ }).click();
    const mesa = panel(page, 'Mesa T1');
    await mesa.getByRole('button', { name: 'Archivar mesa' }).click();
    await mesa.getByLabel('Lugares (opcional)').fill('8');
    await mesa.getByRole('button', { name: 'Guardar', exact: true }).click();
    const yes = page.getByRole('button', { name: 'Sí, archivar' });
    await expect(yes).toBeDisabled();
    release();
    await expect(mesa.getByRole('alert')).toHaveText('No se puede.');
    await expect(yes).toBeEnabled();
    await page.keyboard.press('Escape');
    await mesa.getByRole('button', { name: 'Salir sin guardar' }).click();
    // An area, while another one moves.
    await page.route(/\/v1\/floor\/areas\/[^/?]+$/, () => undefined);
    await page.getByRole('button', { name: 'Archivar Salón' }).click();
    await page.getByRole('button', { name: 'Subir Terraza' }).click();
    await expect(yes).toBeDisabled();
  });

  test('a station: the page waits for the answer, and shows it', async ({ page }) => {
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Estaciones');
    const answer = await held(page);
    await page.getByRole('button', { name: 'Archivar Barra' }).click();
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(page.getByRole('button', { name: 'Agregar estación' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Editar Cocina' })).toBeDisabled();
    answer('refused');
    await expect(page.getByRole('alert')).toHaveText('Tiene mesas activas.');
    await expect(page.getByRole('button', { name: 'Agregar estación' })).toBeEnabled();
  });

  test('a person: changing the tab after a lost answer says nobody knows', async ({ page }) => {
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Personal');
    const answer = await held(page);
    await page.getByRole('button', { name: 'Dar de baja a Ana' }).click();
    await page.getByRole('button', { name: 'Sí, dar de baja' }).click();
    await expect(page.getByRole('button', { name: 'Agregar persona' })).toBeDisabled();
    answer('lost');
    await expect(page.getByRole('alert')).toHaveText(UNKNOWN);
    await page.getByRole('tab', { name: 'Dados de baja' }).click();
    await expect(page.getByRole('alert')).toHaveText(
      'No sabemos si se guardó. Revísalo en la lista.',
    );
  });
});

test.describe('Ajustes with something typed (C5)', () => {
  const tips = (page: Page) => page.getByLabel('Propinas sugeridas (%)');
  const question = (page: Page) => panel(page, '¿Salir sin guardar?');

  async function typed(page: Page): Promise<void> {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Ajustes');
    await tips(page).fill('10, 12');
  }

  test('every way out asks first; "Seguir aquí" keeps it all', async ({ page }) => {
    await typed(page);
    const stays = async (way: string, leave: () => Promise<unknown>) => {
      await leave();
      await expect(question(page), way).toBeVisible();
      await question(page).getByRole('button', { name: 'Seguir aquí' }).click();
      await expect(question(page), way).toHaveCount(0);
      await expect(tips(page), way).toHaveValue('10, 12');
    };
    await stays('another page', () =>
      navigation(page).getByRole('button', { name: 'Personal' }).click(),
    );
    await stays('a page of Más', () => openPlace(page, 'Estaciones'));
    await stays('Back', () =>
      page.evaluate(() => {
        window.history.back();
      }),
    );
    await stays('Back again', () =>
      page.evaluate(() => {
        window.history.back();
      }),
    );
    await stays('Salir', () =>
      page.locator('.shell-bar').getByRole('button', { name: 'Salir' }).click(),
    );
    // A reload or a closed tab: the browser asks.
    const asked: string[] = [];
    page.on('dialog', (dialog) => {
      asked.push(dialog.type());
      void dialog.dismiss();
    });
    await page.evaluate(() => {
      window.location.reload();
    });
    await expect.poll(() => asked).toEqual(['beforeunload']);
    await expect(tips(page)).toHaveValue('10, 12');

    await navigation(page).getByRole('button', { name: 'Personal' }).click();
    await question(page).getByRole('button', { name: 'Salir sin guardar' }).click();
    await expect(page.getByRole('heading', { name: 'Personal', level: 1 })).toBeVisible();
  });

  test('nothing typed, or typed and put back: it leaves at once', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Ajustes');
    const was = await tips(page).inputValue();
    await tips(page).fill('1');
    await tips(page).fill(was);
    await openPlace(page, 'Estaciones');
    await expect(page.getByRole('heading', { name: 'Estaciones', level: 1 })).toBeVisible();
    await expect(question(page)).toHaveCount(0);
  });

  /** Own answers: the mock's settings are shared by every test. */
  async function ownSettings(page: Page, on: (route: Route, now: Settings) => Promise<unknown>) {
    let now: Settings | null = null;
    await page.route('**/v1/settings', async (route) => {
      now ??= (await (await route.fetch({ method: 'GET' })).json()) as Settings;
      if (route.request().method() === 'GET') return route.fulfill({ json: now });
      return on(route, now);
    });
  }
  type Settings = Record<string, unknown> & { version: number };

  test('a lost answer is not said to have failed, and the same save goes again', async ({
    page,
  }) => {
    let saves = 0;
    // The lost answer waits until the double tap is over: an instant one let the tap's second
    // click land after it and save again (Firefox, main run 53115053542).
    let tapped: () => void = () => undefined;
    const doubleTap = new Promise<void>((resolve) => (tapped = resolve));
    await ownSettings(page, async (route, now) => {
      saves += 1;
      if (saves > 1)
        return route.fulfill({
          status: 409,
          json: { error: { code: 'version_conflict', message: 'x', message_es: 'Cambiaron.' } },
        });
      Object.assign(now, route.request().postDataJSON(), { version: now.version + 1 });
      await doubleTap;
      return route.abort('connectionreset');
    });
    await typed(page);
    const save = page.getByRole('button', { name: 'Guardar ajustes' });
    await save.dblclick();
    tapped();
    await expect(page.getByRole('alert')).toHaveText(
      'No sabemos si se guardaron los ajustes. Revisa tu conexión e intenta de nuevo.',
    );
    expect(saves).toBe(1);
    await expect(tips(page)).toBeDisabled();
    await save.click();
    await expect(page.getByText('Ajustes guardados. Ya puedes crear el QR.')).toBeVisible();
  });

  test('leaving while it is being saved: it says it went out, and the answer moves nobody', async ({
    page,
  }) => {
    let release: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await ownSettings(page, async (route, now) => {
      await wait;
      return route.fulfill({ json: now });
    });
    await typed(page);
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await navigation(page).getByRole('button', { name: 'Personal' }).click();
    await expect(question(page)).toContainText('ya se envió');
    await question(page).getByRole('button', { name: 'Salir sin guardar' }).click();
    await page.getByRole('button', { name: 'Agregar persona' }).click();
    await panel(page, 'Agregar persona').getByLabel('Nombre').fill('Lupita');
    release();
    await expect(page.getByText('Ajustes guardados.', { exact: true })).toBeAttached();
    await expect(panel(page, 'Agregar persona').getByLabel('Nombre')).toHaveValue('Lupita');
  });

  for (const how of ['lost', 'refused'] as const)
    test(`on a phone, a save ${how} while the other view is on screen is said there`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      let release: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      await ownSettings(page, async (route) => {
        await wait;
        if (how === 'lost') return route.abort('connectionreset');
        return route.fulfill({
          status: 409,
          json: { error: { code: 'version_conflict', message: 'x', message_es: 'Cambiaron.' } },
        });
      });
      await typed(page);
      await page.getByRole('button', { name: 'Guardar ajustes' }).click();
      await page.getByRole('button', { name: 'Tipos de gasto y colores' }).click();
      release();
      await expect(page.getByRole('alert').filter({ visible: true })).toContainText(
        how === 'lost' ? 'No sabemos si se guardaron los ajustes.' : 'Cambiaron.',
      );
    });

  test('a slow save that lands does not close a type of expense being typed', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let release: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await ownSettings(page, async (route, now) => {
      await wait;
      Object.assign(now, route.request().postDataJSON(), { version: now.version + 1 });
      return route.fulfill({ json: now });
    });
    await typed(page);
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await page.getByRole('button', { name: /Nuevo tipo/ }).click();
    const type = panel(page, 'Nuevo tipo de gasto');
    await type.getByRole('textbox').first().fill('Propaganda');
    release();
    await expect(page.getByText('Ajustes guardados.', { exact: true })).toBeAttached();
    await expect(type.getByRole('textbox').first()).toHaveValue('Propaganda');
    await page.keyboard.press('Escape');
    await type.getByRole('button', { name: 'Salir sin guardar' }).click();
    // Still in Ajustes, with what was saved: nothing to ask about.
    await expect(tips(page)).toHaveValue('10, 12');
    await openPlace(page, 'Estaciones');
    await expect(page.getByRole('heading', { name: 'Estaciones', level: 1 })).toBeVisible();
  });

  for (const other of [false, true])
    test(`a colour open while the form's save lands ${other ? 'with a colour someone else changed: it is told' : 'saves at the first try'}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      let release: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const sent: Record<string, unknown>[] = [];
      await ownSettings(page, async (route, now) => {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        if ('chart_colors' in body) {
          sent.push(body);
          if (body.version !== now.version)
            return route.fulfill({
              status: 409,
              json: { error: { code: 'version_conflict', message: 'x', message_es: 'Cambiaron.' } },
            });
        } else {
          await wait;
          if (other) now.chart_colors = { ...(now.chart_colors as object), supplies: 'lima' };
        }
        Object.assign(now, body, { version: now.version + 1 });
        return route.fulfill({ json: now });
      });
      await typed(page);
      await page.getByRole('button', { name: 'Guardar ajustes' }).click();
      await page
        .getByRole('list', { name: 'Colores de las gráficas' })
        .getByRole('button', { name: 'Nómina' })
        .click();
      const color = panel(page, 'Nómina');
      await color.getByText('Azul').click();
      release();
      await expect(page.getByText('Ajustes guardados.', { exact: true })).toBeAttached();
      await color.getByRole('button', { name: 'Guardar', exact: true }).click();
      if (other) {
        await expect(color.getByRole('alert')).toHaveText('Cambiaron.');
        await color.getByRole('button', { name: 'Guardar', exact: true }).click();
      }
      await expect(color).toHaveCount(0);
      expect(sent).toHaveLength(other ? 2 : 1);
      expect(sent.at(-1)?.chart_colors).toMatchObject({
        payroll: 'azul',
        ...(other && { supplies: 'lima' }),
      });
    });

  test('a save that did not go through leaves the keyboard in the form', async ({ page }) => {
    const plan = [409, 422, 0];
    await ownSettings(page, (route) => {
      const status = plan.shift() ?? 0;
      if (status === 0) return route.abort('connectionreset');
      return route.fulfill({
        status,
        json: {
          error: {
            code: status === 409 ? 'version_conflict' : 'validation_error',
            message: 'x',
            message_es: `Fallo ${String(status)}.`,
          },
        },
      });
    });
    await typed(page);
    const save = page.getByRole('button', { name: 'Guardar ajustes' });
    for (const said of ['Fallo 409.', 'Fallo 422.', 'No sabemos si se guardaron']) {
      await save.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert')).toContainText(said);
      await expect(save).toBeFocused();
    }
  });

  test('a reason left blank is not a change', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Ajustes');
    await page.getByRole('button', { name: '+ Agregar motivo' }).first().click();
    await openPlace(page, 'Estaciones');
    await expect(page.getByRole('heading', { name: 'Estaciones', level: 1 })).toBeVisible();
    await expect(question(page)).toHaveCount(0);
  });

  test('someone else saved first: what was typed stays, and it says what they changed too', async ({
    page,
  }) => {
    const bodies: Record<string, unknown>[] = [];
    await ownSettings(page, (route, now) => {
      bodies.push(route.request().postDataJSON() as Record<string, unknown>);
      if (bodies.length > 1) return route.fulfill({ json: now });
      Object.assign(now, {
        version: now.version + 1,
        default_tax_rate: '0.08',
        tip_presets_pct: ['5'],
      });
      return route.fulfill({
        status: 409,
        json: { error: { code: 'version_conflict', message: 'x', message_es: 'Cambiaron.' } },
      });
    });
    await typed(page);
    const save = page.getByRole('button', { name: 'Guardar ajustes' });
    await save.click();
    await expect(page.getByRole('alert')).toContainText('También cambió: Propinas sugeridas (%).');
    await expect(tips(page)).toHaveValue('10, 12');
    await expect(page.getByLabel('8 % (zona fronteriza)')).toBeChecked();
    await save.click();
    await expect(page.getByText('Ajustes guardados. Ya puedes crear el QR.')).toBeVisible();
    expect(bodies[1]).toMatchObject({ default_tax_rate: '0.08', tip_presets_pct: ['10', '12'] });
    expect(bodies[1]?.version).toBe((bodies[0]?.version as number) + 1);
  });
});

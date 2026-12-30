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

  test('every way of closing warns first, and closed it is not shown again', async ({ page }) => {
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
    await expect(mesa.getByText('Por seguridad no se puede volver a mostrar')).toBeVisible();
    await expect(mesa.getByRole('img')).toHaveCount(0);
    expect(await page.content()).not.toContain('aaaaaaaaaaaaaaaaaaaaa1');
    // Nothing to lose now: it closes at once.
    await page.keyboard.press('Escape');
    await expect(mesa).toHaveCount(0);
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
    await ownSettings(page, (route, now) => {
      saves += 1;
      if (saves > 1)
        return route.fulfill({
          status: 409,
          json: { error: { code: 'version_conflict', message: 'x', message_es: 'Cambiaron.' } },
        });
      Object.assign(now, route.request().postDataJSON(), { version: now.version + 1 });
      return route.abort('connectionreset');
    });
    await typed(page);
    const save = page.getByRole('button', { name: 'Guardar ajustes' });
    await save.dblclick();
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

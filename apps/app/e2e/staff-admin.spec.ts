import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, type Request } from './base';
import { test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/**
 * The manager's team (#159): people, roles and PINs, against the mock API. The mock echoes a
 * change to a demo person (an update answers with the change) and, since #1764, keeps the people
 * a test adds, in that test's own `X-Mock-Scope` (`./scoped`), so no other test sees them. These
 * tests check what the screen shows from each answer and what it sent. The demo place has
 * Marisol (manager, the "gerente" account's own person), Beto (cashier), Ana (waiter) and Chuy
 * (kitchen), all with a PIN.
 */

async function openTeam(page: Page, who: 'gerente' | 'dueño' = 'gerente'): Promise<void> {
  await signInDemo(page, who);
  await navigation(page).getByRole('button', { name: 'Personal' }).click();
  await page.getByRole('button', { name: 'Equipo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Equipo', level: 2 })).toBeVisible();
  await expect(page.getByText('Cargando el equipo…')).toHaveCount(0);
}

const team = (page: Page) => page.getByRole('list', { name: 'Equipo de la sucursal' });
/** The row whose name is `name` (its "Tú" mark aside). */
const row = (page: Page, name: string) =>
  team(page)
    .getByRole('listitem')
    .filter({ has: page.locator('.tablet-name', { hasText: new RegExp(`^${name}(\\s|Tú|$)`) }) });

const isStaffWrite = (method: string, suffix: RegExp) => (r: Request) =>
  r.method() === method && suffix.test(new URL(r.url()).pathname);

test.describe('the team (#159)', () => {
  test('lists the people of the place by name, with role and PIN, and only what a manager may change', async ({
    page,
  }) => {
    await openTeam(page);
    await expect(team(page).getByRole('listitem')).toHaveCount(4);
    const names = await team(page).locator('.tablet-name').allInnerTexts();
    expect(names.map((n) => n.replace(/\s+/g, ' ').trim())).toEqual([
      'Ana',
      'Beto',
      'Chuy',
      'Marisol Tú',
    ]);
    await expect(row(page, 'Beto')).toContainText('Caja');
    await expect(row(page, 'Beto')).toContainText('Con PIN');
    await expect(row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' })).toBeVisible();
    await expect(
      row(page, 'Beto').getByRole('button', { name: 'Cambiar PIN de Beto' }),
    ).toBeVisible();
    await expect(
      row(page, 'Beto').getByRole('button', { name: 'Dar de baja a Beto' }),
    ).toBeVisible();
    // A manager does not change another manager, not even their own row.
    await expect(row(page, 'Marisol')).toHaveCount(1);
    await expect(row(page, 'Marisol')).toContainText('Gerente');
    await expect(row(page, 'Marisol').getByRole('button')).toHaveCount(0);
  });

  test('a person whose role a manager may not give shows why, and no buttons', async ({ page }) => {
    await page.route(
      (url) => url.pathname === '/v1/staff',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: Record<string, unknown>[] };
        const first = body.items[0] ?? {};
        body.items.push({
          ...first,
          id: '00000000-0000-4000-8000-0000000000a1',
          display_name: 'Rosa',
          role: 'admin',
          editable: false,
        });
        await route.fulfill({ response: answer, json: body });
      },
    );
    await openTeam(page);
    await expect(row(page, 'Rosa')).toContainText('Admin');
    await expect(row(page, 'Rosa')).toContainText('No puedes cambiar a esta persona');
    await expect(row(page, 'Rosa').getByRole('button')).toHaveCount(0);
  });

  test('adds a person with a role and a PIN; the PIN is never shown back', async ({ page }) => {
    await openTeam(page);
    const form = page.getByRole('form', { name: 'Agregar persona' });
    // A manager gives only the POS roles.
    await expect(form.getByLabel('Rol').locator('option')).toHaveText(['Caja', 'Mesero', 'Cocina']);
    const pin = form.getByLabel('PIN (opcional, 4 a 6 números)');
    await expect(pin).toHaveAttribute('type', 'password');
    // No saved password is filled in, and the browser does not offer to save the PIN as one.
    await expect(pin).toHaveAttribute('autocomplete', 'one-time-code');

    const sent = page.waitForRequest(isStaffWrite('POST', /\/v1\/staff$/));
    await form.getByLabel('Nombre').fill('Lupita');
    await form.getByLabel('Rol').selectOption({ label: 'Mesero' });
    await pin.fill('5678');
    await form.getByLabel('Repite el PIN').fill('5678');
    // Typed, the PIN is in the inputs only: not in any attribute of the page's HTML.
    await expect(pin).not.toHaveAttribute('value', /./);
    expect(await page.content()).not.toContain('5678');
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    const request = await sent;
    const body = request.postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ display_name: 'Lupita', role: 'waiter', pin: '5678' });
    expect(body.location_ids).toHaveLength(1);
    expect(request.headers()['idempotency-key']).toBeTruthy();

    await expect(page.getByText('Se agregó a Lupita al equipo.')).toBeVisible();
    await expect(row(page, 'Lupita')).toContainText('Mesero');
    await expect(row(page, 'Lupita')).toContainText('Con PIN');
    await expect(form.getByLabel('Nombre')).toHaveValue('');
    await expect(pin).toHaveValue('');
    await expect(form.getByLabel('Repite el PIN')).toHaveValue('');
    await expect(page.locator('body')).not.toContainText('5678');
  });

  test('adds a person with no PIN, and refuses a PIN typed wrong before asking the server', async ({
    page,
  }) => {
    await openTeam(page);
    const form = page.getByRole('form', { name: 'Agregar persona' });
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') posts.push(r.url());
    });
    await form.getByLabel('Nombre').fill('Toño');
    await form.getByLabel('PIN (opcional, 4 a 6 números)').fill('123');
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(form.getByText('El PIN lleva de 4 a 6 números.')).toBeVisible();
    await form.getByLabel('PIN (opcional, 4 a 6 números)').fill('1234');
    await form.getByLabel('Repite el PIN').fill('1243');
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(form.getByText('Los dos PIN no son iguales. Escríbelos otra vez.')).toBeVisible();
    expect(posts).toEqual([]);

    await form.getByLabel('PIN (opcional, 4 a 6 números)').fill('');
    await form.getByLabel('Repite el PIN').fill('');
    const sent = page.waitForRequest(isStaffWrite('POST', /\/v1\/staff$/));
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    const body = (await sent).postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ display_name: 'Toño', role: 'cashier' });
    expect(body).not.toHaveProperty('pin');
    await expect(row(page, 'Toño')).toContainText('Sin PIN');
  });

  test('changes a person’s role', async ({ page }) => {
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await expect(form.getByLabel('Nombre')).toBeFocused();
    const sent = page.waitForRequest(isStaffWrite('PATCH', /\/v1\/staff\/[^/]+$/));
    await form.getByLabel('Rol').selectOption({ label: 'Mesero' });
    await form.getByRole('button', { name: 'Guardar' }).click();
    expect((await sent).postDataJSON()).toEqual({
      display_name: 'Beto',
      role: 'waiter',
      version: 1,
    });
    await expect(page.getByText('Se guardaron los cambios de Beto.')).toBeVisible();
    await expect(row(page, 'Beto')).toContainText('Mesero');
    await expect(row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' })).toBeFocused();
  });

  test('sets a PIN, write-only, and clears it from the screen', async ({ page }) => {
    await openTeam(page);
    await row(page, 'Ana').getByRole('button', { name: 'Cambiar PIN de Ana' }).click();
    const form = page.getByRole('form', { name: 'PIN de Ana' });
    const pin = form.getByLabel('PIN nuevo (4 a 6 números)');
    await expect(pin).toBeFocused();
    await expect(pin).toHaveAttribute('type', 'password');
    const sent = page.waitForRequest(isStaffWrite('PUT', /\/v1\/staff\/[^/]+\/pin$/));
    await pin.fill('9876');
    await form.getByLabel('Repite el PIN').fill('9876');
    expect(await page.content()).not.toContain('9876');
    await form.getByRole('button', { name: 'Guardar PIN' }).click();
    expect((await sent).postDataJSON()).toEqual({ pin: '9876' });
    await expect(page.getByText('Se guardó el PIN de Ana.')).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('9876');
  });

  test('a PIN a colleague uses is refused at the PIN, and the PIN is cleared', async ({ page }) => {
    await openTeam(page);
    await page.route('**/v1/staff/*/pin', async (route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'conflict',
            message: 'A colleague uses this PIN.',
            message_es: 'Otra persona activa de esta sucursal ya usa ese PIN. Elige otro.',
            details: [{ field: 'pin', message: 'taken' }],
          },
        }),
      });
    });
    await row(page, 'Chuy').getByRole('button', { name: 'Cambiar PIN de Chuy' }).click();
    const form = page.getByRole('form', { name: 'PIN de Chuy' });
    const pin = form.getByLabel('PIN nuevo (4 a 6 números)');
    await pin.fill('3333');
    await form.getByLabel('Repite el PIN').fill('3333');
    await form.getByRole('button', { name: 'Guardar PIN' }).click();
    const error = form.getByText(
      'Otra persona activa de esta sucursal ya usa ese PIN. Elige otro.',
    );
    await expect(error).toBeVisible();
    await expect(pin).toHaveAttribute('aria-invalid', 'true');
    await expect(pin).toHaveValue('');
    await expect(form.getByLabel('Repite el PIN')).toHaveValue('');
  });

  test('a create that got no answer keeps the PIN and is retried as the same request', async ({
    page,
  }) => {
    await openTeam(page);
    const sent: { key: string | undefined; pin: unknown }[] = [];
    let first = true;
    await page.route(
      (url) => url.pathname === '/v1/staff',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        const body = route.request().postDataJSON() as { pin?: unknown };
        sent.push({ key: route.request().headers()['idempotency-key'], pin: body.pin });
        if (first) {
          first = false;
          return route.abort('connectionreset');
        }
        return route.fallback();
      },
    );
    const form = page.getByRole('form', { name: 'Agregar persona' });
    const pin = form.getByLabel('PIN (opcional, 4 a 6 números)');
    await form.getByLabel('Nombre').fill('Paco');
    await pin.fill('2468');
    await form.getByLabel('Repite el PIN').fill('2468');
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(
      form.getByText('No se pudo guardar. Revisa tu conexión e intenta de nuevo.'),
    ).toBeVisible();
    await expect(pin).toHaveValue('2468');
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(page.getByText('Se agregó a Paco al equipo.')).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]?.key).toBeTruthy();
    await expect(pin).toHaveValue('');
  });

  test('a create refused for a taken PIN clears it, and the next try is a new request', async ({
    page,
  }) => {
    await openTeam(page);
    const keys: (string | undefined)[] = [];
    await page.route(
      (url) => url.pathname === '/v1/staff',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        keys.push(route.request().headers()['idempotency-key']);
        if (keys.length > 1) return route.fallback();
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'conflict',
              message: 'A colleague uses this PIN.',
              message_es: 'Otra persona activa de esta sucursal ya usa ese PIN. Elige otro.',
              details: [{ field: 'pin', message: 'taken' }],
            },
          }),
        });
      },
    );
    const form = page.getByRole('form', { name: 'Agregar persona' });
    const pin = form.getByLabel('PIN (opcional, 4 a 6 números)');
    await form.getByLabel('Nombre').fill('Paco');
    await pin.fill('3333');
    await form.getByLabel('Repite el PIN').fill('3333');
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(
      form.getByText('Otra persona activa de esta sucursal ya usa ese PIN. Elige otro.'),
    ).toBeVisible();
    await expect(pin).toHaveAttribute('aria-invalid', 'true');
    await expect(pin).toHaveValue('');
    // Sent again with no PIN (it is optional) and nothing typed: a different request, a new key.
    await form.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(page.getByText('Se agregó a Paco al equipo.')).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toEqual(keys[0]);
  });

  test('a sign-in that ends while reading the person again after a PIN goes back to the sign-in', async ({
    page,
  }) => {
    await openTeam(page);
    await page.route(
      (url) => /^\/v1\/staff\/[^/]+$/.test(url.pathname),
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'unauthenticated',
              message: 'expired',
              message_es: 'Tu sesión terminó.',
              details: [],
            },
          }),
        });
      },
    );
    const sent = page.waitForRequest(isStaffWrite('PUT', /\/v1\/staff\/[^/]+\/pin$/));
    await row(page, 'Beto').getByRole('button', { name: 'Cambiar PIN de Beto' }).click();
    const form = page.getByRole('form', { name: 'PIN de Beto' });
    await form.getByLabel('PIN nuevo (4 a 6 números)').fill('8642');
    await form.getByLabel('Repite el PIN').fill('8642');
    await form.getByRole('button', { name: 'Guardar PIN' }).click();
    await sent;
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible();
  });

  test('after a PIN is set, the next change sends the version the server has now', async ({
    page,
  }) => {
    await openTeam(page);
    // Setting a PIN raises the person's version on the real API; the mock keeps 1.
    await page.route(
      (url) => /^\/v1\/staff\/[^/]+$/.test(url.pathname),
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const answer = await route.fetch();
        const body = (await answer.json()) as Record<string, unknown>;
        await route.fulfill({ response: answer, json: { ...body, version: 2 } });
      },
    );
    await row(page, 'Beto').getByRole('button', { name: 'Cambiar PIN de Beto' }).click();
    const pinForm = page.getByRole('form', { name: 'PIN de Beto' });
    await pinForm.getByLabel('PIN nuevo (4 a 6 números)').fill('8642');
    await pinForm.getByLabel('Repite el PIN').fill('8642');
    await pinForm.getByRole('button', { name: 'Guardar PIN' }).click();
    await expect(page.getByText('Se guardó el PIN de Beto.')).toBeVisible();

    const sent = page.waitForRequest(isStaffWrite('PATCH', /\/v1\/staff\/[^/]+$/));
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await form.getByLabel('Rol').selectOption({ label: 'Cocina' });
    await form.getByRole('button', { name: 'Guardar' }).click();
    expect((await sent).postDataJSON()).toMatchObject({ role: 'kitchen', version: 2 });
  });

  test('an edit refused because the person changed meanwhile says so on the screen', async ({
    page,
  }) => {
    await openTeam(page);
    await page.route(
      (url) => /^\/v1\/staff\/[^/]+$/.test(url.pathname),
      async (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'version_conflict',
              message: 'The staff member is at version 2.',
              message_es: 'Esta persona cambió desde que la viste. Revísala otra vez.',
              details: [],
            },
          }),
        });
      },
    );
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await form.getByLabel('Rol').selectOption({ label: 'Mesero' });
    await form.getByRole('button', { name: 'Guardar' }).click();
    // The list is read again and the row may leave it: the words stay on the screen.
    await expect(form).toHaveCount(0);
    await expect(
      page.getByRole('alert').filter({ hasText: 'Esta persona cambió desde que la viste.' }),
    ).toBeVisible();
    await expect(page.locator('.admin-screen')).toBeFocused();
  });

  test('an edit form refused with a PIN detail shows the words in its alert, not under a PIN field', async ({
    page,
  }) => {
    await openTeam(page);
    await page.route(
      (url) => /^\/v1\/staff\/[^/]+$/.test(url.pathname),
      async (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'conflict',
              message: 'The PIN is used by another person of the location.',
              message_es: 'Ese PIN ya lo usa otra persona de la sucursal.',
              details: [{ field: 'pin', message: 'taken' }],
            },
          }),
        });
      },
    );
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await expect(form.getByLabel('PIN', { exact: true })).toHaveCount(0);
    await form.getByLabel('Rol').selectOption({ label: 'Mesero' });
    await form.getByRole('button', { name: 'Guardar' }).click();
    await expect(form.getByRole('alert')).toContainText('Ese PIN ya lo usa otra persona');
    // The form stays open for another try.
    await expect(form).toBeVisible();
  });

  test('deactivates a person after asking', async ({ page }) => {
    await openTeam(page);
    await row(page, 'Ana').getByRole('button', { name: 'Dar de baja a Ana' }).click();
    await expect(page.getByText('¿Dar de baja a Ana?')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancelar' })).toBeFocused();
    const sent = page.waitForRequest(isStaffWrite('DELETE', /\/v1\/staff\/[^/]+$/));
    await page.getByRole('button', { name: 'Sí, dar de baja' }).click();
    await sent;
    await expect(page.getByText('Se dio de baja a Ana.')).toBeVisible();
    await expect(row(page, 'Ana')).toHaveCount(0);
    await expect(team(page).getByRole('listitem')).toHaveCount(3);
  });

  test('an owner gives every role but support and changes a manager', async ({ page }) => {
    await openTeam(page, 'dueño');
    const form = page.getByRole('form', { name: 'Agregar persona' });
    await expect(form.getByLabel('Rol').locator('option')).toHaveText([
      'Dueño',
      'Admin',
      'Gerente',
      'Caja',
      'Mesero',
      'Cocina',
    ]);
    await expect(
      row(page, 'Marisol').getByRole('button', { name: 'Editar a Marisol' }),
    ).toBeVisible();
  });

  test('hides the buttons of a person the server says is not editable, whatever their role (TM-694)', async ({
    page,
  }) => {
    await page.route(
      (url) => url.pathname === '/v1/staff',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: Record<string, unknown>[] };
        body.items.push({
          ...(body.items[0] ?? {}),
          id: '00000000-0000-4000-8000-0000000000b2',
          display_name: 'Nora',
          role: 'cashier',
          editable: false, // also works at a place this manager does not have
        });
        await route.fulfill({ response: answer, json: body });
      },
    );
    await openTeam(page);
    await expect(row(page, 'Nora')).toContainText('Caja');
    await expect(row(page, 'Nora').getByRole('button')).toHaveCount(0);
    await expect(row(page, 'Nora')).toContainText('No puedes cambiar a esta persona');
    await expect(row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' })).toBeVisible();
  });

  const ROSA = '00000000-0000-4000-8000-0000000000c3';
  const ZETA = '00000000-0000-4000-8000-0000000000c4';

  /** Two inactive people (Rosa the manager may bring back, Zeta not) on top of the demo team. */
  let placeIds: unknown = [];
  async function withInactive(page: Page): Promise<void> {
    await page.route(
      (url) => url.pathname === '/v1/staff',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: Record<string, unknown>[] };
        const base = body.items.find((p) => p.display_name === 'Beto') ?? {};
        placeIds = base.location_ids;
        body.items.push(
          { ...base, id: ROSA, display_name: 'Rosa', is_active: false, editable: true, version: 4 },
          { ...base, id: ZETA, display_name: 'Zeta', is_active: false, editable: false },
        );
        await route.fulfill({ response: answer, json: body });
      },
    );
  }

  test('lists the people given up in their own view and brings one back with no PIN (TM-694)', async ({
    page,
  }) => {
    await withInactive(page);
    await openTeam(page);
    await expect(row(page, 'Rosa')).toHaveCount(0);
    await page.getByRole('button', { name: 'Dados de baja' }).click();
    await expect(team(page).getByRole('listitem')).toHaveCount(2);
    await expect(row(page, 'Rosa')).toContainText('Dado de baja');
    await expect(row(page, 'Rosa').getByRole('button')).toHaveCount(1);
    await expect(row(page, 'Zeta').getByRole('button')).toHaveCount(0);

    let sent: Record<string, unknown> = {};
    await page.route(`**/v1/staff/${ROSA}`, async (route) => {
      sent = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        json: {
          id: ROSA,
          display_name: 'Rosa',
          role: 'cashier',
          location_ids: placeIds,
          is_active: true,
          has_pin: false,
          version: 5,
          editable: true,
        },
      });
    });
    await row(page, 'Rosa').getByRole('button', { name: 'Reactivar a Rosa' }).click();
    expect(sent).toEqual({ is_active: true, version: 4 });
    await expect(
      page.getByText('Se reactivó a Rosa. Su PIN anterior no se conserva: ponle uno nuevo.'),
    ).toBeVisible();
    // Back among the active people, with the form for a new PIN open (no PIN is shown or kept).
    await page.getByRole('button', { name: 'Activos' }).waitFor();
    await expect(page.getByRole('form', { name: 'PIN de Rosa' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reactivar a Rosa' })).toHaveCount(0);
  });

  test('says there is nobody given up when that is so', async ({ page }) => {
    await openTeam(page);
    await page.getByRole('button', { name: 'Dados de baja' }).click();
    await expect(page.getByText('Nadie está dado de baja en esta sucursal.')).toBeVisible();
  });

  /** The manager has two places, so the edit form offers them. */
  async function twoPlaces(page: Page): Promise<string> {
    let first = '';
    await page.route(
      (url) => url.pathname === '/v1/me',
      async (route) => {
        const answer = await route.fetch();
        const me = (await answer.json()) as Record<string, unknown>;
        const staff = await page.request.get(new URL('/v1/staff', route.request().url()).href, {
          headers: route.request().headers(),
        });
        const items = ((await staff.json()) as { items: { location_ids: string[] }[] }).items;
        first = items[0]?.location_ids[0] ?? '';
        me.all_locations = false;
        me.locations = [
          { id: first, name: 'Centro' },
          { id: '00000000-0000-4000-8000-0000000000d5', name: 'Polanco' },
        ];
        await route.fulfill({ response: answer, json: me });
      },
    );
    return first;
  }

  test('adding a place to a person with a PIN asks first and then asks for a new PIN (TM-694)', async ({
    page,
  }) => {
    await twoPlaces(page);
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await expect(form.getByRole('checkbox', { name: 'Centro' })).toBeChecked();
    await form.getByRole('checkbox', { name: 'Polanco' }).check();
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH') writes.push(r.url());
    });
    await form.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('¿Agregar otra sucursal a Beto?')).toBeVisible();
    await expect(
      page.getByText(
        'Al agregar una sucursal se borra su PIN actual. Al guardar, te pediremos uno nuevo.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancelar' })).toBeFocused();
    expect(writes).toEqual([]);

    // Cancel: back to the form with what was picked, and still nothing sent.
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(
      page.getByRole('form', { name: 'Editar a Beto' }).getByRole('checkbox', { name: 'Polanco' }),
    ).toBeChecked();
    expect(writes).toEqual([]);

    await page.route(/\/v1\/staff\/[^/]+$/, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      const body = route.request().postDataJSON() as { location_ids: string[] };
      await route.fulfill({
        json: {
          id: '1',
          display_name: 'Beto',
          role: 'cashier',
          location_ids: body.location_ids,
          is_active: true,
          has_pin: false,
          version: 9,
          editable: true,
        },
      });
    });
    const sent = page.waitForRequest(isStaffWrite('PATCH', /\/v1\/staff\/[^/]+$/));
    await page
      .getByRole('form', { name: 'Editar a Beto' })
      .getByRole('button', { name: 'Guardar' })
      .click();
    await page.getByRole('button', { name: 'Sí, guardar y borrar el PIN' }).click();
    const body = (await sent).postDataJSON() as { location_ids: string[] };
    expect(body.location_ids).toHaveLength(2);
    await expect(
      page.getByText('Se guardaron los cambios de Beto. Su PIN se borró: ponle uno nuevo.'),
    ).toBeVisible();
    await expect(page.getByRole('form', { name: 'PIN de Beto' })).toBeVisible();
  });

  test('moving a person with a PIN to another place says their PIN is gone and where to set it (TM-717)', async ({
    page,
  }) => {
    await twoPlaces(page);
    await page.route(/\/v1\/staff\/[^/]+$/, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      const body = route.request().postDataJSON() as { location_ids: string[] };
      await route.fulfill({
        json: {
          id: '1',
          display_name: 'Beto',
          role: 'cashier',
          location_ids: body.location_ids,
          is_active: true,
          has_pin: false,
          version: 9,
          editable: true,
        },
      });
    });
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await form.getByRole('checkbox', { name: 'Polanco' }).check();
    await form.getByRole('checkbox', { name: 'Centro' }).uncheck();
    await form.getByRole('button', { name: 'Guardar' }).click();
    await page.getByRole('button', { name: 'Sí, guardar y borrar el PIN' }).click();
    await expect(
      page.getByText(
        'Se guardaron los cambios de Beto, que ya no está en esta sucursal. Su PIN se borró: ponle uno nuevo desde su otra sucursal.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('form', { name: 'PIN de Beto' })).toHaveCount(0);
    // The row is gone from this list: focus is on the screen, not lost (TM-737).
    await expect(page.locator('.admin-screen')).toBeFocused();
  });

  test('a place change refused as stale closes the form, says so, and does not come back (TM-737)', async ({
    page,
  }) => {
    await twoPlaces(page);
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await form.getByRole('checkbox', { name: 'Polanco' }).check();
    await form.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('¿Agregar otra sucursal a Beto?')).toBeVisible();
    await page.route(/\/v1\/staff\/[^/]+$/, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'conflict',
            message: 'Changed meanwhile.',
            message_es: 'Esta persona cambió mientras la editabas. Revisa y vuelve a intentar.',
          },
        }),
      });
    });
    await page.getByRole('button', { name: 'Sí, guardar y borrar el PIN' }).click();
    await expect(page.getByText('Esta persona cambió mientras la editabas.')).toBeVisible();
    await expect(page.getByText('¿Agregar otra sucursal a Beto?')).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Editar a Beto' })).toHaveCount(0);
    await expect(page.locator('.admin-screen')).toBeFocused();
    // Editing again starts from what the list says, not from the refused change.
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const again = page.getByRole('form', { name: 'Editar a Beto' });
    await expect(again.getByRole('checkbox', { name: 'Centro' })).toBeChecked();
    await expect(again.getByRole('checkbox', { name: 'Polanco' })).not.toBeChecked();
  });

  test('an abandoned place change does not come back in the next edit (TM-717)', async ({
    page,
  }) => {
    await twoPlaces(page);
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    await page
      .getByRole('form', { name: 'Editar a Beto' })
      .getByRole('checkbox', { name: 'Polanco' })
      .check();
    await page
      .getByRole('form', { name: 'Editar a Beto' })
      .getByRole('button', { name: 'Guardar' })
      .click();
    await expect(page.getByText('¿Agregar otra sucursal a Beto?')).toBeVisible();
    // Leave through the place picker, come back, and open the edit again.
    await page.getByLabel('Sucursal', { exact: true }).selectOption({ label: 'Polanco' });
    await page.getByLabel('Sucursal', { exact: true }).selectOption({ label: 'Centro' });
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await expect(form.getByRole('checkbox', { name: 'Centro' })).toBeChecked();
    await expect(form.getByRole('checkbox', { name: 'Polanco' })).not.toBeChecked();
  });

  test('adding a place to a person with no PIN, or only renaming, asks nothing', async ({
    page,
  }) => {
    await twoPlaces(page);
    await page.route(
      (url) => url.pathname === '/v1/staff',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: Record<string, unknown>[] };
        for (const p of body.items) if (p.display_name === 'Beto') p.has_pin = false;
        await route.fulfill({ response: answer, json: body });
      },
    );
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await form.getByRole('checkbox', { name: 'Polanco' }).check();
    const sent = page.waitForRequest(isStaffWrite('PATCH', /\/v1\/staff\/[^/]+$/));
    await form.getByRole('button', { name: 'Guardar' }).click();
    expect(((await sent).postDataJSON() as { location_ids: string[] }).location_ids).toHaveLength(
      2,
    );
    await expect(page.getByText('¿Agregar otra sucursal a Beto?')).toHaveCount(0);
  });

  test('a person must keep at least one place', async ({ page }) => {
    await twoPlaces(page);
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Editar a Beto' }).click();
    const form = page.getByRole('form', { name: 'Editar a Beto' });
    await form.getByRole('checkbox', { name: 'Centro' }).uncheck();
    await form.getByRole('button', { name: 'Guardar' }).click();
    await expect(form.getByText('Elige al menos una sucursal.')).toBeVisible();
  });

  test('has no accessibility problems', async ({ page }) => {
    await openTeam(page);
    await row(page, 'Beto').getByRole('button', { name: 'Cambiar PIN de Beto' }).click();
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    expect(
      violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    ).toEqual([]);
  });
});

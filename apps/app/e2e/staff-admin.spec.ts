import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, type Request, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * The manager's team (#159): people, roles and PINs, against the mock API. The mock does not
 * remember what is written to it (a create echoes, an update answers with the change), so these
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
        });
        await route.fulfill({ response: answer, json: body });
      },
    );
    await openTeam(page);
    await expect(row(page, 'Rosa')).toContainText('Admin');
    await expect(row(page, 'Rosa')).toContainText('Tu rol no puede cambiar a esta persona.');
    await expect(row(page, 'Rosa').getByRole('button')).toHaveCount(0);
  });

  test('adds a person with a role and a PIN; the PIN is never shown back', async ({ page }) => {
    await openTeam(page);
    const form = page.getByRole('form', { name: 'Agregar persona' });
    // A manager gives only the POS roles.
    await expect(form.getByLabel('Rol').locator('option')).toHaveText(['Caja', 'Mesero', 'Cocina']);
    const pin = form.getByLabel('PIN (opcional, 4 a 6 números)');
    await expect(pin).toHaveAttribute('type', 'password');
    await expect(pin).toHaveAttribute('autocomplete', 'off');

    const sent = page.waitForRequest(isStaffWrite('POST', /\/v1\/staff$/));
    await form.getByLabel('Nombre').fill('Lupita');
    await form.getByLabel('Rol').selectOption({ label: 'Mesero' });
    await pin.fill('5678');
    await form.getByLabel('Repite el PIN').fill('5678');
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

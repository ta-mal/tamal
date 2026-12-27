import { expect, type Page, test } from './base';

/**
 * The manager's own account (#140): stays signed in across a restart, asks for the location when
 * there are two, and sends a session the server turned down back to the sign-in.
 *
 * These run against a dev server made WITH a Supabase sign-in address (`TAMAL_AUTH_TARGET`,
 * `TAMAL_AUTH_ANON_KEY`), so the password form shows; the browser's calls to `/auth/v1` are
 * answered here, so no real project is involved. The access token is the mock API's `mock-manager`.
 */
const LOGIN_URL = process.env.TAMAL_E2E_LOGIN_URL ?? 'http://127.0.0.1:5183';
test.use({ baseURL: LOGIN_URL });
// #1754: the config starts that server (port 5183) only when it starts the others (CI). Against an
// app already running (`TAMAL_E2E_BASE_URL`) there is none unless you start one and name it.
test.skip(
  process.env.TAMAL_E2E_BASE_URL !== undefined && process.env.TAMAL_E2E_LOGIN_URL === undefined,
  'Needs its own dev server with the sign-in on: start one (TAMAL_AUTH_TARGET, ' +
    'TAMAL_AUTH_ANON_KEY) and set TAMAL_E2E_LOGIN_URL to it.',
);

interface Grants {
  refreshed: string[];
}

/** A stand-in for Supabase Auth: a password sign-in and a refresh that rotates the token. */
async function fakeAuth(page: Page, opts: { refuse?: boolean } = {}): Promise<Grants> {
  const grants: Grants = { refreshed: [] };
  let n = 0;
  // The cancel of a session at the server: answered, so nothing waits for a real project.
  await page.route('**/auth/v1/logout*', (route) => route.fulfill({ status: 204 }));
  await page.route('**/auth/v1/token*', async (route) => {
    const request = route.request();
    const kind = new URL(request.url()).searchParams.get('grant_type');
    if (kind === 'refresh_token') {
      const sent = (request.postDataJSON() as { refresh_token: string }).refresh_token;
      grants.refreshed.push(sent);
      if (opts.refuse) {
        return route.fulfill({ status: 400, json: { error: 'invalid_grant' } });
      }
    }
    n += 1;
    return route.fulfill({
      json: { access_token: 'mock-manager', expires_in: 3600, refresh_token: `r${n}` },
    });
  });
  return grants;
}

async function signIn(page: Page) {
  await page.goto('/gerente');
  await page.getByLabel('Correo').fill('marisol@example.test');
  await page.getByLabel('Contraseña').fill('not-a-real-password');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}

/** The mock's /v1/me, but with a second location the account may use. */
async function twoLocations(page: Page) {
  await page.route('**/v1/me', async (route) => {
    const real = await route.fetch();
    const me = (await real.json()) as { locations: { id: string; name: string }[] };
    me.locations = [
      ...me.locations,
      { id: '00000000-0000-4000-8000-0000000000a2', name: 'Sucursal Providencia' },
    ];
    await route.fulfill({ response: real, json: me });
  });
}

test.describe('the manager signs in with their account', () => {
  test('closing the app and opening it again keeps them signed in', async ({ page }) => {
    const grants = await fakeAuth(page);
    await signIn(page);
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();

    await page.reload();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    expect(grants.refreshed).toEqual(['r1']);

    // Only the refresh token is on the device, never the access token or the password.
    const kept = await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)));
    expect(kept).toContain('r2');
    expect(kept).not.toContain('mock-manager');
    expect(kept).not.toContain('not-a-real-password');
    expect(page.url()).not.toContain('r2');
  });

  test('Salir forgets the session: the next opening asks for the password', async ({ page }) => {
    const grants = await fakeAuth(page);
    const logouts: string[] = [];
    await page.route('**/auth/v1/logout*', (route) => {
      logouts.push(route.request().url());
      return route.fulfill({ status: 204 });
    });
    await signIn(page);
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    const cancelled = page.waitForResponse('**/auth/v1/logout*');
    await page.getByRole('button', { name: 'Salir' }).click();
    // The session is cancelled at the server too, for this device only.
    await expect.poll(() => logouts).toHaveLength(1);
    expect(logouts[0]).toContain('scope=local');
    await cancelled;
    // The page has taken the answer in (a reload before that would count as "not cancelled").
    await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Entra con tu cuenta' })).toBeVisible();
    expect(grants.refreshed).toEqual([]);
  });

  test('an account with two locations is asked which one, and can change it', async ({ page }) => {
    await fakeAuth(page);
    await twoLocations(page);
    await signIn(page);
    await expect(page.getByRole('heading', { name: '¿En qué sucursal trabajas?' })).toBeVisible();
    await page.getByRole('button', { name: 'Sucursal Providencia' }).click();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    // the bar says it once, and on a phone it all fits (#1398)
    await expect(page.locator('.shell-branch')).toHaveText('Sucursal Providencia');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.shell-branch')).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);

    // The pick is kept across a restart.
    await page.reload();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();

    await page.getByRole('button', { name: 'Cambiar sucursal' }).click();
    await expect(page.getByRole('heading', { name: '¿En qué sucursal trabajas?' })).toBeVisible();
  });

  test('a session the server turned down goes back to the sign-in and keeps the unsent work', async ({
    page,
  }) => {
    await fakeAuth(page, { refuse: true });
    await signIn(page);
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    // Something the tablet side keeps for its own sync (not the manager's to touch).
    await page.evaluate(() => {
      window.localStorage.setItem('tamal.test.unsent', 'a sale not yet sent');
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Entra con tu cuenta' })).toBeVisible();
    await expect(page.getByText('Tu sesión terminó.')).toBeVisible();
    const left = await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)));
    expect(left).toContain('a sale not yet sent');
    expect(left).not.toContain('tamal.manager.session');
  });

  test('no internet when opening keeps the session and offers to try again', async ({ page }) => {
    await fakeAuth(page);
    await signIn(page);
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();

    await page.unroute('**/auth/v1/token*');
    await page.route('**/auth/v1/token*', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await expect(
      page.getByText('No pudimos abrir tu sesión porque no hay internet.'),
    ).toBeVisible();

    await page.unroute('**/auth/v1/token*');
    await fakeAuth(page);
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
  });

  test('entering with the password while offline still cancels the old session later', async ({
    page,
  }) => {
    await fakeAuth(page);
    await signIn(page);
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();

    await page.unroute('**/auth/v1/token*');
    await page.route('**/auth/v1/token*', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await page.getByRole('button', { name: 'Entrar con mi contraseña' }).click();
    await expect(page.getByRole('heading', { name: 'Entra con tu cuenta' })).toBeVisible();
    const left = await page.evaluate(() => Object.keys(window.localStorage));
    expect(left).not.toContain('tamal.manager.session');
    expect(left).toContain('tamal.manager.cancel');

    // Back online: the next sign-in cancels the old session first, then forgets it.
    await page.unroute('**/auth/v1/token*');
    const grants = await fakeAuth(page);
    await page.getByLabel('Correo').fill('marisol@example.test');
    await page.getByLabel('Contraseña').fill('not-a-real-password');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    await expect.poll(() => grants.refreshed.length).toBe(1);
    await expect
      .poll(() => page.evaluate(() => Object.keys(window.localStorage)))
      .not.toContain('tamal.manager.cancel');
  });
});

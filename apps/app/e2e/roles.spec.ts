import { type Role, ROLES } from '@tamal/api-client';
import { es } from '../src/strings';
import { expect, navigation, PLACES, signInAs, SIZES, test } from './fixtures';

/**
 * Each demo role signs in against the real mock API (`Bearer mock-<role>`, `GET /v1/me`) and
 * sees exactly its part of the app: no more, no less.
 */

const HOME: Record<Role, string> = {
  owner: '/venta/mesas',
  admin: '/venta/mesas',
  manager: '/venta/mesas',
  cashier: '/venta/mesas',
  waiter: '/venta/mesas',
  kitchen: '/inventario',
  support: '/reportes',
};

test.describe('on a desktop, where the rail shows everything', () => {
  test.use({ viewport: SIZES.desktop });

  for (const role of ROLES) {
    test(`${role} sees exactly its places and starts at home`, async ({ page }) => {
      await signInAs(page, role);
      await expect(page).toHaveURL(HOME[role]);
      await expect(navigation(page).getByRole('link')).toHaveText(PLACES[role]);
      // Nothing waits behind "Más" on a desktop.
      await expect(navigation(page).getByRole('button', { name: es.nav.more })).toBeHidden();
    });
  }

  test('the owner sees the three families: POS, business and administration', async ({ page }) => {
    await signInAs(page, 'owner');
    for (const group of Object.values(es.groups)) {
      await expect(navigation(page).getByText(group, { exact: true })).toBeVisible();
    }
  });

  test('the waiter sees only the POS, with no family names to tell apart', async ({ page }) => {
    await signInAs(page, 'waiter');
    await expect(navigation(page).getByText(es.groups.pos, { exact: true })).toHaveCount(0);
  });
});

test.describe('on a phone, where the bar holds a few and "Más" the rest', () => {
  test.use({ viewport: SIZES.phone });

  for (const role of ROLES) {
    test(`${role} reaches exactly its places`, async ({ page }) => {
      await signInAs(page, role);
      const bar = navigation(page);
      const inBar = await bar.getByRole('link').allInnerTexts();
      const more = bar.getByRole('button', { name: es.nav.more });

      let behindMore: string[] = [];
      if (PLACES[role].length > 4) {
        await more.click();
        const sheet = page.getByRole('dialog', { name: es.nav.moreTitle });
        behindMore = await sheet.getByRole('link').locator('b').allInnerTexts();
      } else {
        await expect(more).toHaveCount(0);
      }
      expect([...inBar, ...behindMore]).toEqual(PLACES[role]);
      // Five things at most in the bar: the places, "Más" and the account.
      expect(inBar.length).toBeLessThanOrEqual(4);
    });
  }
});

test.describe('an address that is not yours', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('a waiter who types the address of finance is told, and keeps the navigation', async ({
    page,
  }) => {
    await signInAs(page, 'waiter');
    await page.goto('/finanzas');
    await expect(page.getByRole('heading', { name: es.states.forbiddenTitle })).toBeVisible();
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.waiter);
    await page.getByRole('link', { name: es.states.goHome }).click();
    await expect(page).toHaveURL('/venta/mesas');
  });

  test('a section of a module you may see, but not that section, does not exist for you', async ({
    page,
  }) => {
    // Support reads the storeroom but does not count it.
    await signInAs(page, 'support');
    await page.goto('/inventario/conteos');
    await expect(page.getByRole('heading', { name: es.states.notFoundTitle })).toBeVisible();
    await page.goto('/inventario/existencias');
    await expect(page.getByRole('heading', { name: 'Existencias' })).toBeVisible();
  });

  test('an address of nothing says so', async ({ page }) => {
    await signInAs(page, 'owner');
    await page.goto('/no-existe');
    await expect(page.getByRole('heading', { name: es.states.notFoundTitle })).toBeVisible();
  });

  test('nobody signed in is sent to the sign-in, and then to where they were going', async ({
    page,
  }) => {
    await page.goto('/inventario/merma');
    await expect(page).toHaveURL('/entrar');
    await page.getByRole('button', { name: new RegExp(`^${es.roles.kitchen}`) }).click();
    await expect(page).toHaveURL('/inventario/merma');
  });

  test('a role that may not see where it was going starts at its own home', async ({ page }) => {
    await page.goto('/finanzas/gastos');
    await expect(page).toHaveURL('/entrar');
    await page.getByRole('button', { name: new RegExp(`^${es.roles.waiter}`) }).click();
    await expect(page).toHaveURL('/venta/mesas');
  });
});

test.describe('the session', () => {
  test.use({ viewport: SIZES.phone });

  test('survives closing the app, even with no server to ask', async ({ page }) => {
    await signInAs(page, 'cashier');
    // No API from here on: what the device kept must be enough to open.
    await page.route(/\/v1\//, (route) => route.abort());
    await page.reload();
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.cashier);
    await expect(page.getByText(es.connection.serverUnreachable)).toBeVisible();
  });

  test('ends when the person changes user, and the next one starts clean', async ({ page }) => {
    await signInAs(page, 'owner');
    await page.goto('/finanzas');
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    await page.getByRole('button', { name: es.account.signOut }).click();
    await expect(page).toHaveURL('/entrar');
    // The waiter is not sent to the finance screen the owner was on.
    await page.getByRole('button', { name: new RegExp(`^${es.roles.waiter}`) }).click();
    await expect(page).toHaveURL('/venta/mesas');
    await page.reload();
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.waiter);
  });
});

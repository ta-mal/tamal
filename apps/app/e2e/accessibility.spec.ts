import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { es } from '../src/strings';
import { expect, navigation, signInAs, SIZE_NAMES, SIZES, test } from './fixtures';

/**
 * Automated accessibility checks (axe-core) of every kind of screen the shell has, at the
 * four sizes and in both themes: names and roles, landmarks, heading order, and the contrast
 * of every text against what is behind it (WCAG 2.2 AA plus axe's best practices).
 *
 * A machine finds about a third of the problems people have. What it cannot judge (does the
 * order make sense, is the wording clear) is in docs/tamal/05-app-shell.md.
 */

const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function expectNoViolations(page: Page, where: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  const summary = violations.map(
    ({ id, help, nodes }) =>
      `${id}: ${help}\n  ${nodes.map((node) => node.target.join(' ')).join('\n  ')}`,
  );
  expect(summary, where).toEqual([]);
}

const openAccount = async (page: Page) => {
  await navigation(page)
    .getByRole('button', { name: /^Cuenta de/ })
    .click();
  await expect(page.getByRole('dialog')).toBeVisible();
};

/** One of each kind of screen. `go` leaves the page ready to be checked. */
const SCREENS: { name: string; go: (page: Page) => Promise<void> }[] = [
  {
    name: 'sign-in',
    go: async (page) => {
      await page.goto('/entrar');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    },
  },
  { name: 'a POS section', go: (page) => signInAs(page, 'cashier') },
  {
    name: 'a module with its sections',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/inventario');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    },
  },
  {
    name: 'a section of a module',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/inventario/conteos');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    },
  },
  {
    name: 'the account menu',
    go: async (page) => {
      await signInAs(page, 'owner');
      await openAccount(page);
    },
  },
  {
    name: 'no access',
    go: async (page) => {
      await signInAs(page, 'waiter');
      await page.goto('/finanzas');
      await expect(page.getByRole('heading', { name: es.states.forbiddenTitle })).toBeVisible();
    },
  },
  {
    name: 'no connection',
    go: async (page) => {
      await signInAs(page, 'kitchen');
      await page.context().setOffline(true);
      await expect(page.locator('.conn')).toBeVisible();
    },
  },
  {
    name: 'diagnostics',
    go: async (page) => {
      await page.goto('/diagnostico');
      await expect(page.getByText(es.status.upToDate)).toBeVisible();
      await page.locator('.diag-item').first().click();
      await page.getByText(es.settings.title).click();
      await page.getByText(es.local.title).click();
      await page.getByRole('button', { name: es.local.check }).click();
      await expect(page.getByText(/Base de datos íntegra/)).toBeVisible();
    },
  },
];

for (const size of SIZE_NAMES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      // No animation: contrast is measured on the final colours, not halfway through a fade.
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });

      for (const screen of SCREENS) {
        test(`${screen.name} has no accessibility violation`, async ({ page }) => {
          await screen.go(page);
          await expectNoViolations(page, `${screen.name}, ${size}, ${colorScheme}`);
        });
      }
    });
  }
}

test.describe('"Más"', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    for (const size of ['phone', 'tabletPortrait'] as const) {
      test(`the sheet of more places has no violation (${size}, ${colorScheme})`, async ({
        page,
      }) => {
        await page.setViewportSize(SIZES[size]);
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await signInAs(page, 'owner');
        await navigation(page).getByRole('button', { name: es.nav.more }).click();
        await expect(page.getByRole('dialog', { name: es.nav.moreTitle })).toBeVisible();
        await expectNoViolations(page, `more, ${size}, ${colorScheme}`);
      });
    }
  }
});

test('a chosen theme passes too, not only the system one', async ({ page }) => {
  await page.setViewportSize(SIZES.tabletLandscape);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('tamal.theme', 'dark');
  });
  await signInAs(page, 'owner');
  await page.goto('/inventario/conteos');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expectNoViolations(page, 'dark chosen while the system is light');
});

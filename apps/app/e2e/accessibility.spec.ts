import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, openTabletAs, signInDemo, SIZE_NAMES, SIZES } from './shell-helpers';

/**
 * Automated accessibility checks (axe-core) of every kind of screen the shell has, at the four
 * sizes: names and roles, landmarks, heading order, and the contrast of every text against what
 * is behind it (WCAG 2.2 AA plus axe's best practices).
 *
 * A machine finds about a third of the problems people have. What it cannot judge (does the
 * order make sense, is the wording clear) is for the people who review the screens.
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

/** One of each kind of screen. `go` leaves the page ready to be checked. */
const SCREENS: { name: string; go: (page: Page) => Promise<void> }[] = [
  {
    name: 'a tablet opened by a waiter',
    go: async (page) => {
      await openTabletAs(page, 'Ana', '3333');
      await expect(page.getByText('Con internet', { exact: true })).toBeVisible();
      await expect(navigation(page).getByRole('button', { name: 'Mesas' })).toBeVisible();
    },
  },
  {
    name: 'a tablet opened by the manager',
    go: async (page) => {
      await openTabletAs(page, 'Marisol', '1111');
      // The whole navigation, once the server answered for this PIN.
      await expect(navigation(page).getByRole('button', { name: 'Reportes' })).toBeVisible();
    },
  },
  {
    name: 'the owner on a module with its sections',
    go: async (page) => {
      await signInDemo(page, 'dueño');
      await navigation(page).getByRole('button', { name: 'Inventario' }).click();
      await expect(page.getByRole('heading', { name: 'Inventario', level: 1 })).toBeVisible();
    },
  },
  {
    name: 'the owner pairing a tablet',
    go: async (page) => {
      await signInDemo(page, 'dueño');
      await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
    },
  },
  {
    name: 'a module that could not download',
    go: async (page) => {
      await page.route('**/modules/erp/**', (route) => route.abort('internetdisconnected'));
      await signInDemo(page, 'gerente');
      await navigation(page).getByRole('button', { name: 'Reportes' }).click();
      await expect(page.getByRole('button', { name: 'Recargar la app' })).toBeVisible();
    },
  },
];

for (const size of SIZE_NAMES) {
  test.describe(size, () => {
    // No animation: contrast is measured on the final colours, not halfway through a fade.
    test.use({ viewport: SIZES[size], reducedMotion: 'reduce' });

    for (const screen of SCREENS) {
      test(`${screen.name} has no accessibility violation`, async ({ page }) => {
        await screen.go(page);
        await expectNoViolations(page, `${screen.name}, ${size}`);
      });
    }
  });
}

test('the sheet of more places has no accessibility violation', async ({ page }) => {
  await page.setViewportSize(SIZES.phone);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signInDemo(page, 'dueño');
  await navigation(page).getByRole('button', { name: 'Más' }).click();
  await expect(page.getByRole('dialog', { name: 'Más secciones' })).toBeVisible();
  await expectNoViolations(page, 'more, phone');
});

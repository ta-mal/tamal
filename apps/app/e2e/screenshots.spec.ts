import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { es } from '../src/strings';
import { expect, navigation, signInAs, SIZE_NAMES, SIZES, test } from './fixtures';

/**
 * Pictures of the shell at the four sizes, in light and dark, for people to look at: CI keeps
 * them with each run ("app-shell-screenshots"). Not a comparison against saved images: the
 * look is provisional until the design system exists, so there is nothing to compare with yet.
 */

const OUT = path.join(import.meta.dirname, '.screenshots');
mkdirSync(OUT, { recursive: true });

const account = async (page: Page) => {
  await navigation(page)
    .getByRole('button', { name: /^Cuenta de/ })
    .click();
  await expect(page.getByRole('dialog')).toBeVisible();
};

const SHOTS: { name: string; go: (page: Page) => Promise<void> }[] = [
  { name: '01-sign-in', go: (page) => page.goto('/entrar').then(() => undefined) },
  { name: '02-waiter-pos', go: (page) => signInAs(page, 'waiter') },
  { name: '03-cashier-pos', go: (page) => signInAs(page, 'cashier') },
  { name: '04-owner-pos', go: (page) => signInAs(page, 'owner') },
  {
    name: '05-owner-module',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/inventario');
    },
  },
  {
    name: '06-owner-section',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/inventario/conteos');
    },
  },
  {
    name: '07-owner-more',
    go: async (page) => {
      await signInAs(page, 'owner');
      const more = navigation(page).getByRole('button', { name: es.nav.more });
      // A desktop has no "Más": the rail shows everything.
      if (await more.isVisible()) await more.click();
    },
  },
  {
    name: '08-owner-account',
    go: async (page) => {
      await signInAs(page, 'owner');
      await account(page);
    },
  },
  { name: '09-kitchen-inventory', go: (page) => signInAs(page, 'kitchen') },
  { name: '10-support-reports', go: (page) => signInAs(page, 'support') },
  {
    name: '11-offline',
    go: async (page) => {
      await signInAs(page, 'cashier');
      await page.context().setOffline(true);
      await expect(page.locator('.conn')).toBeVisible();
    },
  },
  {
    name: '12-no-access',
    go: async (page) => {
      await signInAs(page, 'waiter');
      await page.goto('/finanzas');
    },
  },
  {
    name: '13-diagnostics',
    go: async (page) => {
      await page.goto('/diagnostico');
      await expect(page.getByText(es.status.upToDate)).toBeVisible();
      await page.locator('.diag-item').first().click();
    },
  },
];

for (const size of SIZE_NAMES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });

      for (const shot of SHOTS) {
        test(shot.name, async ({ page }) => {
          await shot.go(page);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          await page.evaluate(() => document.fonts.ready);
          // The pointer is wherever the last click left it: move it off the content.
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: path.join(OUT, `${size}-${colorScheme}-${shot.name}.png`),
          });
        });
      }
    });
  }
}

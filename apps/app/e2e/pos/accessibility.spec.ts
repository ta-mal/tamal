import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, navigation, SIZE_NAMES, SIZES, test } from '../fixtures';
import { expectNoViolations, openFloor, openTable, settled, table } from './pos';

/**
 * Automated accessibility checks (axe-core: WCAG 2.2 AA and best practices) of the POS
 * screens, at the four sizes and in both themes: names and roles, heading order, and the
 * contrast of every text against what is behind it, in every state a table can be in.
 */

const toFloor = (page: Page) => navigation(page).getByRole('link', { name: 'Mesas' }).click();

/** A floor with free tables, tables of two waiters, and orders with no table. */
async function busyFloor(page: Page): Promise<void> {
  await openFloor(page);
  await openTable(page, '2', 4);
  await toFloor(page);
  await page.getByRole('button', { name: es.pos.floor.takeout }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: es.pos.orderTitle.takeout }),
  ).toBeVisible();
  await toFloor(page);
  await expect(table(page, '2')).toContainText(es.pos.stage.open);
}

/** One of each state of the POS screens. `go` leaves the page ready to be checked. */
const SCREENS: { name: string; go: (page: Page) => Promise<void> }[] = [
  { name: 'the floor', go: busyFloor },
  {
    name: 'the floor, only my orders',
    go: async (page) => {
      await busyFloor(page);
      await page.getByRole('button', { name: new RegExp(`^${es.pos.floor.mine}`) }).click();
    },
  },
  {
    name: 'opening a table',
    go: async (page) => {
      await busyFloor(page);
      await table(page, '5').click();
      await settled(page.getByRole('dialog'));
    },
  },
  {
    name: 'an order just opened',
    go: async (page) => {
      await openFloor(page);
      await openTable(page, '3', 2);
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

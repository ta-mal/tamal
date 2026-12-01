import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, SIZE_NAMES, SIZES, test } from '../fixtures';
import {
  addPrinter,
  fakeDesktopShell,
  openPrinters,
  openPrintersInBrowser,
  printerCard,
} from './shell';

/**
 * Automated accessibility checks (axe-core: WCAG 2.2 AA and best practices) of every state
 * of the printers screen and of the print jobs, at the four sizes and in both themes: names
 * and roles, labels of every field, heading order, and the contrast of every text, including
 * the ink on the paper of a ticket.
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

const KITCHEN = '192.168.1.50:9100';
const BAR = '192.168.1.51:9100';

/** Two printers, one of them off, with stations assigned and one ticket that did not print. */
async function withTrouble(page: Page): Promise<void> {
  await fakeDesktopShell(page, [
    { address: KITCHEN, mode: 'ok' },
    { address: BAR, mode: 'off' },
  ]);
  await openPrinters(page);
  await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
  await addPrinter(page, { name: 'Barra', host: '192.168.1.51', paper: 58 });
  const routes = page.getByRole('region', { name: es.printers.routes.title });
  await routes.getByLabel(/^Cocina/).selectOption({ label: 'Cocina' });
  await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
  await printerCard(page, 'Barra').getByRole('button', { name: es.printers.test }).click();
  await expect(page.locator('.print-bar')).toBeVisible();
  // The message that announced it has gone: it is checked on its own below.
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 12_000 });
}

const STATES: { name: string; go: (page: Page) => Promise<void> }[] = [
  {
    name: 'no printers yet',
    go: async (page) => {
      await fakeDesktopShell(page, []);
      await openPrinters(page);
    },
  },
  { name: 'printers, one of them off, and a ticket that did not print', go: withTrouble },
  {
    name: 'the form, with its fine settings open',
    go: async (page) => {
      await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'ok' }]);
      await openPrinters(page);
      await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
      await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.edit }).click();
      await page.getByRole('dialog').getByText(es.printers.form.advanced).click();
    },
  },
  {
    name: 'the form, refusing what was typed',
    go: async (page) => {
      await fakeDesktopShell(page, []);
      await openPrinters(page);
      await page.getByRole('button', { name: es.printers.add }).click();
      await page.getByRole('dialog').getByRole('button', { name: es.printers.form.save }).click();
      await expect(page.getByRole('dialog').getByRole('alert').first()).toBeVisible();
    },
  },
  {
    name: 'the print jobs, with a ticket on the screen',
    go: async (page) => {
      await withTrouble(page);
      await page.locator('.print-bar').getByRole('button').click();
      const sheet = page.getByRole('dialog', { name: es.printing.sheetTitle });
      await sheet.getByRole('button', { name: es.printing.actions.show }).first().click();
      await expect(sheet.getByRole('group', { name: es.printing.preview })).toBeVisible();
    },
  },
  {
    name: 'the samples of every ticket',
    go: async (page) => {
      await fakeDesktopShell(page, []);
      await openPrinters(page);
      const open = page.getByRole('button', { name: es.printers.samples.open });
      if (await open.isVisible()) await open.click();
      await expect(page.getByRole('group', { name: es.printing.preview }).last()).toBeVisible();
    },
  },
  { name: 'in a browser', go: (page) => openPrintersInBrowser(page) },
];

for (const size of SIZE_NAMES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      // No animation: contrast is measured on the final colours, not halfway through a fade.
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });

      for (const state of STATES) {
        test(`${state.name}: no accessibility violation`, async ({ page }) => {
          await state.go(page);
          await expectNoViolations(page, `${state.name}, ${size}, ${colorScheme}`);
        });
      }
    });
  }
}

test.describe('the message that a ticket did not print', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`has no violation while it is on screen (${colorScheme})`, async ({ page }) => {
      await page.setViewportSize(SIZES.phone);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await fakeDesktopShell(page, [{ address: BAR, mode: 'off' }]);
      await openPrinters(page);
      await addPrinter(page, { name: 'Barra', host: '192.168.1.51' });
      // The message that says it was saved gives way to the one that matters.
      await printerCard(page, 'Barra').getByRole('button', { name: es.printers.test }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: es.printing.toastAction }),
      ).toBeVisible();
      await expectNoViolations(page, `toast, ${colorScheme}`);
    });
  }
});

import { mkdirSync } from 'node:fs';
import path from 'node:path';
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
 * Pictures of the printers screen at the four sizes, in light and dark, and of every ticket
 * as it comes out on 80 and on 58 mm paper, for people to look at: CI keeps them with each
 * run ("app-shell-screenshots", under `printers/`). Not a comparison against saved images.
 */

const OUT = path.join(import.meta.dirname, '..', '.screenshots', 'printers');
mkdirSync(path.join(OUT, 'tickets'), { recursive: true });

const KITCHEN = '192.168.1.50:9100';
const BAR = '192.168.1.51:9100';
const CASHIER = '192.168.1.52:9100';

/** A device as it looks in a restaurant: three printers, one of them switched off. */
async function withPrinters(page: Page): Promise<void> {
  await fakeDesktopShell(page, [
    { address: KITCHEN, mode: 'ok' },
    { address: BAR, mode: 'off' },
    { address: CASHIER, mode: 'silent' },
  ]);
  await openPrinters(page);
  await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
  await addPrinter(page, { name: 'Barra', host: '192.168.1.51', paper: 58 });
  await addPrinter(page, {
    name: 'Caja',
    host: '192.168.1.52',
    model: es.printers.models.generic,
  });
  const routes = page.getByRole('region', { name: es.printers.routes.title });
  await routes.getByLabel(/^Cocina/).selectOption({ label: 'Cocina' });
  await routes.getByLabel(/^Barra/).selectOption({ label: 'Barra' });
  await routes.getByLabel(es.printers.routes.receipts).selectOption({ label: 'Caja' });
  await expect(
    printerCard(page, 'Cocina').getByText(es.printers.health.ready, { exact: true }),
  ).toBeVisible();
  await expect(
    printerCard(page, 'Barra').getByText(es.printers.health.unreachable, { exact: true }),
  ).toBeVisible();
}

const SHOTS: { name: string; go: (page: Page) => Promise<void> }[] = [
  {
    name: '01-empty',
    go: async (page) => {
      await fakeDesktopShell(page, []);
      await openPrinters(page);
    },
  },
  { name: '02-printers', go: withPrinters },
  {
    name: '03-test-printed',
    go: async (page) => {
      await withPrinters(page);
      const card = printerCard(page, 'Cocina');
      await card.getByRole('button', { name: es.printers.test }).click();
      await expect(card.getByText(es.printing.states.printed, { exact: true })).toBeVisible();
    },
  },
  {
    name: '04-form',
    go: async (page) => {
      await withPrinters(page);
      await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.edit }).click();
      await page.getByRole('dialog').getByText(es.printers.form.advanced).click();
    },
  },
  {
    name: '05-form-errors',
    go: async (page) => {
      await fakeDesktopShell(page, []);
      await openPrinters(page);
      await page.getByRole('button', { name: es.printers.add }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(es.printers.form.host).fill('192.168.1');
      await dialog.getByRole('button', { name: es.printers.form.save }).click();
    },
  },
  {
    name: '06-did-not-print',
    go: async (page) => {
      await withPrinters(page);
      await printerCard(page, 'Barra').getByRole('button', { name: es.printers.test }).click();
      await expect(page.locator('.print-bar')).toBeVisible();
      await expect(page.locator('.toast')).toBeVisible();
    },
  },
  {
    name: '07-jobs',
    go: async (page) => {
      await withPrinters(page);
      await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
      await printerCard(page, 'Barra').getByRole('button', { name: es.printers.test }).click();
      await page.locator('.print-bar').getByRole('button').click();
      await expect(page.getByRole('dialog', { name: es.printing.sheetTitle })).toBeVisible();
    },
  },
  {
    name: '08-jobs-ticket',
    go: async (page) => {
      await withPrinters(page);
      await printerCard(page, 'Barra').getByRole('button', { name: es.printers.test }).click();
      await page.locator('.print-bar').getByRole('button').click();
      await page
        .getByRole('dialog', { name: es.printing.sheetTitle })
        .getByRole('button', { name: es.printing.actions.show })
        .click();
    },
  },
  {
    name: '09-samples',
    go: async (page) => {
      await withPrinters(page);
      // A pane of its own from a tablet on its side up; a sheet below that.
      const open = page.getByRole('button', { name: es.printers.samples.open });
      if (await open.isVisible()) await open.click();
      await page
        .getByLabel(es.printers.samples.which, { exact: true })
        .last()
        .selectOption({ label: es.printers.samples.names.receipt });
    },
  },
  { name: '10-browser', go: (page) => openPrintersInBrowser(page) },
];

for (const size of SIZE_NAMES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });

      for (const shot of SHOTS) {
        test(shot.name, async ({ page }) => {
          await shot.go(page);
          await page.evaluate(() => document.fonts.ready);
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: path.join(OUT, `${size}-${colorScheme}-${shot.name}.png`),
          });
        });
      }
    });
  }
}

test.describe('every ticket on paper', () => {
  test.use({ viewport: SIZES.desktop, colorScheme: 'light', reducedMotion: 'reduce' });

  const samples = Object.entries(es.printers.samples.names);
  const papers = [
    ['80mm', es.printers.samples.plain80],
    ['58mm', es.printers.samples.plain58],
  ] as const;

  for (const [id, label] of samples) {
    for (const [paper, paperLabel] of papers) {
      test(`${id} on ${paper}`, async ({ page }) => {
        await openPrintersInBrowser(page);
        const pane = page.getByRole('complementary', { name: es.printers.samples.title });
        await pane.getByLabel(es.printers.samples.which, { exact: true }).selectOption({ label });
        await pane
          .getByLabel(es.printers.samples.on, { exact: true })
          .selectOption({ label: paperLabel });
        const ticket = pane.getByRole('group', { name: es.printing.preview });
        await expect(ticket).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await ticket.screenshot({ path: path.join(OUT, 'tickets', `${id}-${paper}.png`) });
      });
    }
  }
});

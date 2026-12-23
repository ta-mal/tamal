import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';
import { shot } from './r7-helpers';

/**
 * #1428: printing from the browser. One "Enviar" with a dish for Cocina and a drink for Barra is
 * one print window with a page per station (not two windows), and the manager's screen says what
 * to do in its own words (no path of the repo). `window.print` is replaced by a recorder: no
 * dialog opens. Each test has a table and dishes of its own (the mock is shared).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const SIZES = [
  { name: 'tablet-1280x800', width: 1280, height: 800 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
] as const;

async function recordPrints(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { calls: string[][] };
    w.calls = [];
    window.print = () => {
      const pages = [...document.querySelectorAll('#tamal-print-root .print-ticket')];
      w.calls.push(pages.map((p) => p.textContent));
    };
  });
}
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { calls: string[][] }).calls);

async function post(page: Page, path: string, data: unknown): Promise<void> {
  const made = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(made.ok()).toBe(true);
}

for (const size of SIZES) {
  test.describe(`${size.name}: browser printing (#1428)`, () => {
    test('one send with food and drink is one print window, a page per station', async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(size);
      const stations = await page.request.get('/v1/stations', { headers: OWNER });
      const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
      const kitchen = list.find((s) => s.name === 'Cocina');
      const bar = list.find((s) => s.name === 'Barra');
      const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
      const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
      if (kitchen === undefined || bar === undefined || category === undefined) {
        throw new Error('The demo has no Cocina and Barra stations.');
      }
      const taco = unique('Taco');
      const agua = unique('Agua');
      await post(page, '/menu/items', {
        name: taco,
        category_id: category.id,
        price: 4000,
        station_id: kitchen.id,
      });
      await post(page, '/menu/items', {
        name: agua,
        category_id: category.id,
        price: 3500,
        station_id: bar.id,
      });
      const label = await giveOwnTable(page);
      await recordPrints(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
      await page.evaluate(() => {
        window.localStorage.setItem(
          'tamal.print.browser',
          JSON.stringify({ version: 1, enabled: true }),
        );
      });
      await page.reload();
      await enter(page, 'Beto', '2222');
      await page
        .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
        .click();
      await orderOpened(page);
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      for (const dish of [taco, agua]) {
        await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
        await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
      }
      await page.getByRole('button', { name: /^Enviar \(2\)/ }).click();

      // One call to print(), with the two stations' tickets as its pages.
      await expect.poll(async () => (await calls(page)).length, { timeout: 15_000 }).toBe(1);
      // Wait past the combining window: no second window comes.
      await page.waitForTimeout(1_500);
      const all = await calls(page);
      expect(all).toHaveLength(1);
      expect(all[0]).toHaveLength(2);
      expect(all[0]?.join('\n')).toContain(taco);
      expect(all[0]?.join('\n')).toContain(agua);
      // Each ticket is a page of its own.
      const breaks = await page.evaluate(() => {
        const css = [...document.styleSheets].flatMap((sheet) => {
          try {
            return [...sheet.cssRules].map((rule) => rule.cssText);
          } catch {
            return [];
          }
        });
        return css.join('\n').includes('break-before: page');
      });
      expect(breaks, 'a page break between the tickets').toBe(true);
    });

    test('the printers screen tells what to do, with no path of the repo', async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await pairByLink(page);
      await enter(page, 'Marisol', '1111');
      await navigation(page).getByRole('button', { name: 'Impresoras', exact: true }).click();
      const section = page.locator('.browser-print');
      await section.getByRole('checkbox', { name: 'Imprimir en esta computadora' }).check();
      await shot(page, 'r9-browser-print-help');
      await expect(section).not.toContainText('docs/tamal');
      await expect(section).not.toContainText('modo kiosco');
      await expect(section).toContainText('--kiosk-printing');
      await expect(section).toContainText('toca Imprimir');
      // The rail's label is whole, not "Impresor…".
      const label = navigation(page).getByRole('button', { name: 'Impresoras', exact: true });
      const fits = await label
        .locator('.nav-label')
        .evaluate((el) => el.scrollWidth <= el.clientWidth);
      expect(fits, 'the "Impresoras" label is not cut').toBe(true);
    });
  });
}

import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * The bill on screen (#1131): "Listo" stays where it is while the print result arrives. A printer
 * that answers late (or not at all) adds "Imprimir otra vez" and a notice to the sheet after it
 * is up, and a tap on "Listo" made in that moment must still reach it (split.spec.ts failed in
 * CI when the sheet grew under the pointer and the tap closed nothing). A watcher in the page
 * measures the button on every change, from the sheet's first frame to the notice. The mock is
 * shared and never reset: the dish has its own name and the test its own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

/** A printer that answers "offline" after 400 ms, so the sheet is up before the notice. */
async function slowOfflinePrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ ok: false, reason: 'offline' });
          }, 400);
        }),
    };
  });
}

const SIZES = [
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '720x900', width: 720, height: 900 },
  { name: '390x844', width: 390, height: 844 },
  { name: '360x640', width: 360, height: 640 },
];

interface Frame {
  top: number;
  left: number;
  bottom: number;
  noted: boolean;
}

test.describe('"Listo" on the bill does not move while the print result arrives', () => {
  for (const size of SIZES) {
    test(size.name, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await slowOfflinePrinter(page);
      const label = await giveOwnTable(page);
      const name = unique('Costilla');
      const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
      const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
      if (first === undefined) throw new Error('The demo menu has no categories.');
      const made = await page.request.post('/v1/menu/items', {
        headers: OWNER,
        data: { name, category_id: first.id, price: 21000 },
      });
      expect(made.ok()).toBe(true);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await page
        .locator('.pos-table', {
          has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
        })
        .click();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
      await expect(page.getByTestId('order-total')).toHaveText('$210.00');

      // The sheet slides up when it opens; only the size of what it holds is measured here.
      await page.addStyleTag({ content: '*, ::backdrop { animation: none !important; }' });
      await page.evaluate(() => {
        const frames: Frame[] = [];
        (window as unknown as { listoFrames: Frame[] }).listoFrames = frames;
        const read = () => {
          const sheet = document.querySelector('[data-testid="bill-sheet"]');
          if (sheet === null) return;
          const button = [...document.querySelectorAll('dialog button')].find(
            (each) => each.textContent.trim() === 'Listo',
          );
          if (button === undefined) return;
          const box = button.getBoundingClientRect();
          frames.push({
            top: Math.round(box.top * 10) / 10,
            left: Math.round(box.left * 10) / 10,
            bottom: Math.round(box.bottom * 10) / 10,
            noted: document.querySelector('dialog [role="alert"]') !== null,
          });
        };
        new MutationObserver(read).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
        interface Frame {
          top: number;
          left: number;
          bottom: number;
          noted: boolean;
        }
      });
      await page.getByRole('button', { name: 'Cuenta', exact: true }).click();
      await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
      const bill = page.getByRole('dialog', { name: 'Cuenta' });
      await expect(bill.getByRole('alert')).toContainText('No se imprimió la cuenta');
      const frames = await page.evaluate(
        () => (window as unknown as { listoFrames: Frame[] }).listoFrames,
      );
      // Some frames were measured before the notice and some with it.
      expect(frames.some((frame) => !frame.noted)).toBe(true);
      expect(frames.some((frame) => frame.noted)).toBe(true);
      const [start] = frames;
      for (const frame of frames) {
        expect(frame.top).toBe(start?.top);
        expect(frame.left).toBe(start?.left);
      }
      await bill.getByRole('button', { name: 'Listo' }).click({ timeout: 2000 });
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  }
});

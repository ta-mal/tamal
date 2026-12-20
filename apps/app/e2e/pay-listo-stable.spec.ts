import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink } from './helpers';

/**
 * The pay sheet after the last payment (#1179), against the mock API: "Listo" stays where it is
 * while "Imprimiendo el recibo…" turns into its outcome, so a quick tap never misses. A watcher
 * in the page measures the button on every change of the page, from the sheet's first "Cuenta
 * cerrada" frame to the outcome. The mock is shared and never reset: every dish has its own name
 * and every test its own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/**
 * A printer that answers after 400 ms, so the "Imprimiendo" frame lasts and can be measured. The
 * kitchen ticket (its first document) comes out; the receipt (the second) fails with `reason`.
 */
async function slowPrinter(page: Page, reason: string | null): Promise<void> {
  await page.addInitScript((why) => {
    let calls = 0;
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => {
        calls += 1;
        const fails = why !== null && calls > 1;
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(fails ? { ok: false, reason: why } : { ok: true });
          }, 400);
        });
      },
    };
  }, reason);
}

async function checkOnFloor(page: Page): Promise<string> {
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
  await table(page, label).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  return label;
}

interface Frame {
  top: number;
  left: number;
  bottom: number;
  printing: boolean;
  outcome: boolean;
}

const SIZES = [
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '800x1280', width: 800, height: 1280 },
  { name: '390x844', width: 390, height: 844 },
  { name: '360x640', width: 360, height: 640 },
];

test.describe('"Listo" does not move while the receipt prints (#1179)', () => {
  for (const size of SIZES) {
    for (const reason of ['offline', null]) {
      test(`${size.name}, receipt ${reason === null ? 'printed' : 'failed'}`, async ({ page }) => {
        await page.setViewportSize({ width: size.width, height: size.height });
        await slowPrinter(page, reason);
        await checkOnFloor(page);
        await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
        const pay = page.getByRole('dialog', { name: 'Cobrar' });
        // A bill over the check: change is due, so the sheet stays open for "Listo".
        await pay.getByLabel('Recibido').fill('500');
        // The sheet slides up when it opens; only the size of what it holds is measured here.
        await page.addStyleTag({ content: '*, ::backdrop { animation: none !important; }' });
        await page.evaluate(() => {
          const frames: Frame[] = [];
          (window as unknown as { listoFrames: Frame[] }).listoFrames = frames;
          const read = () => {
            const notice = document.querySelector('[data-testid="closed-notice"]');
            if (notice === null) return;
            const button = [...document.querySelectorAll('button')].find(
              (each) => each.textContent.trim() === 'Listo',
            );
            if (button === undefined) return;
            const box = button.getBoundingClientRect();
            const text = notice.textContent;
            frames.push({
              top: Math.round(box.top * 10) / 10,
              left: Math.round(box.left * 10) / 10,
              bottom: Math.round(box.bottom * 10) / 10,
              printing: text.includes('Imprimiendo el recibo'),
              outcome: text.includes('Recibo impreso') || text.includes('No salió el recibo'),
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
            printing: boolean;
            outcome: boolean;
          }
        });
        await pay.getByRole('button', { name: 'Cobrar $210.00' }).click();
        await expect(page.getByTestId('closed-notice')).toContainText(
          reason === null ? 'Recibo impreso' : 'No salió el recibo',
        );
        const frames = await page.evaluate(
          () => (window as unknown as { listoFrames: Frame[] }).listoFrames,
        );
        expect(frames.some((frame) => frame.printing)).toBe(true);
        expect(frames.some((frame) => frame.outcome)).toBe(true);
        const [first] = frames;
        for (const frame of frames) {
          expect(frame.top).toBe(first?.top);
          expect(frame.left).toBe(first?.left);
        }
        // The button is on screen, and one tap at its centre reaches it.
        const listo = page.getByRole('button', { name: 'Listo' });
        await expect(listo).toBeInViewport();
        await listo.click({ timeout: 2000 });
        await expect(page.getByRole('dialog')).toHaveCount(0);
      });
    }
  }
});

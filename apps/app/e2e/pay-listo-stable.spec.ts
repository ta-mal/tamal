import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';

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
 * A printer that answers after 400 ms, so the "Imprimiendo" frame lasts and can be measured. Its
 * documents come out in order: the kitchen ticket first, the receipt second. `fails` says, for
 * each document, the reason it fails with, or null when it comes out.
 */
async function slowPrinter(page: Page, fails: (string | null)[]): Promise<void> {
  await page.addInitScript((plan) => {
    let calls = 0;
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => {
        const why = plan[calls] ?? null;
        calls += 1;
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(why === null ? { ok: true } : { ok: false, reason: why });
          }, 400);
        });
      },
    };
  }, fails);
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
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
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
  // Just over the width where the sheet stops being a phone's bottom sheet (floor.css, 720).
  { name: '720x900', width: 720, height: 900 },
  { name: '390x844', width: 390, height: 844 },
  { name: '390x667', width: 390, height: 667 },
  { name: '360x640', width: 360, height: 640 },
];

/** Every order of alerts: the kitchen ticket (first document) and the receipt (second). */
const CASES: { name: string; fails: (string | null)[]; receiptOk: boolean }[] = [
  { name: 'receipt printed', fails: [null, null], receiptOk: true },
  { name: 'receipt failed', fails: [null, 'offline'], receiptOk: false },
  // #1182: the kitchen alert arrives first, before the receipt's note.
  { name: 'kitchen ticket failed, receipt printed', fails: ['offline', null], receiptOk: true },
  { name: 'kitchen ticket and receipt failed', fails: ['offline', 'offline'], receiptOk: false },
];

test.describe('"Listo" does not move while the receipt prints (#1179, #1182, #1183)', () => {
  for (const size of SIZES) {
    for (const scene of CASES) {
      const reason = scene.receiptOk ? null : 'offline';
      test(`${size.name}, ${scene.name}`, async ({ page }) => {
        test.setTimeout(60_000);
        await page.setViewportSize({ width: size.width, height: size.height });
        await slowPrinter(page, scene.fails);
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
        // The outcome comes after the kitchen step (its own turns in the tablet's database, a
        // print of 400 ms here) and the receipt's print: on a loaded runner that chain took over
        // the 5 s of a plain `expect` (#1343). The app itself waits up to 15 s for each document
        // (PRINT_TIMEOUT_MS), so the wait is for the outcome, not for a guess at the load.
        await expect(page.getByTestId('closed-notice')).toContainText(
          reason === null ? 'Recibo impreso' : 'No salió el recibo',
          { timeout: 20_000 },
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
        // #1183: when everything printed there is no dead gap between the line and the button
        // (the foot's own padding and the body's are all that is left).
        if (scene.fails.every((each) => each === null)) {
          const line = await page.getByText('Recibo impreso.').boundingBox();
          const button = await listo.boundingBox();
          expect(line).not.toBeNull();
          expect(button).not.toBeNull();
          expect((button?.y ?? 0) - ((line?.y ?? 0) + (line?.height ?? 0))).toBeLessThan(60);
        }
        await listo.click({ timeout: 2000 });
        await expect(page.getByRole('dialog')).toHaveCount(0);
      });
    }
  }
});

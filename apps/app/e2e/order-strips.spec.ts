import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * The two strips on the tablet order screen that scroll inside a 64 px box (#986): the payments
 * of the check (#968) and the checks of a split table (#982). The box clips whatever sticks out
 * of it, so each strip is held to what a keyboard user needs: the focus ring of a button shows
 * whole, the rows have air between them, and a strip that scrolls but has no button in it is
 * still a tab stop (a keyboard has no other way to scroll it).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
/** A scrolled row can sit a fraction of a pixel off the grid; the clipped ring was 5 px out. */
const ROUNDING = 0.5;
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });
const payments = (page: Page) => page.getByRole('region', { name: 'Cobros de la cuenta' });

/** A table of its own, one $35.00 dish on its order, a short tablet (the strips scroll there). */
async function seat(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1024, height: 768 });
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Agua');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$35.00');
}

/** Splits the order in `parts` equal parts. */
async function split(page: Page, parts: number): Promise<void> {
  await page.getByRole('button', { name: 'Dividir cuenta' }).click();
  const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
  await sheet.getByRole('button', { name: `${parts} partes` }).click();
  await expect(checks(page).getByRole('listitem')).toHaveCount(parts);
}

/** Tabs from where the focus is until `target` has it; the ring of a key press, not of a tap. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  const handle = await target.elementHandle();
  // From the order's back button, above the strips, so the count never depends on where the last
  // tap left the focus.
  await page.getByRole('button', { name: 'Volver a las mesas' }).focus();
  for (let step = 0; step < 120; step += 1) {
    await page.keyboard.press('Tab');
    if (await handle.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error('The keyboard never reached the control.');
}

/** How far the focus ring of the focused control sticks out of `box`, in px (0 or less: whole). */
async function ringOutside(control: Locator, box: Locator): Promise<number> {
  const [ring, inner] = await Promise.all([
    control.evaluate((el) => {
      const style = getComputedStyle(el);
      if (style.outlineStyle === 'none') return null;
      const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const r = el.getBoundingClientRect();
      return {
        top: r.top - reach,
        bottom: r.bottom + reach,
        left: r.left - reach,
        right: r.right + reach,
      };
    }),
    box.evaluate((el) => {
      // What the box shows: its padding box, the part inside its borders.
      const r = el.getBoundingClientRect();
      return {
        top: r.top + el.clientTop,
        bottom: r.top + el.clientTop + el.clientHeight,
        left: r.left + el.clientLeft,
        right: r.left + el.clientLeft + el.clientWidth,
      };
    }),
  ]);
  if (ring === null) throw new Error('The control shows no focus ring.');
  return Math.max(
    inner.top - ring.top,
    ring.bottom - inner.bottom,
    inner.left - ring.left,
    ring.right - inner.right,
  );
}

/** Pays `amount` pesos of the open check, in cash. */
async function payPart(page: Page, amount: number): Promise<void> {
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Monto a cobrar').fill(String(amount));
  await pay.getByLabel('Recibido').fill(String(amount));
  await pay.getByRole('button', { name: `Cobrar $${amount.toFixed(2)}` }).click();
  await expect(page.getByTestId('pay-left')).toBeVisible();
  await page.getByRole('button', { name: 'Listo' }).click();
}

test.describe('the strips that scroll on the order screen (#986)', () => {
  test('checks: the focus ring of every Imprimir shows whole inside the scrolling list', async ({
    page,
  }) => {
    await seat(page);
    await split(page, 3);
    const list = checks(page).getByRole('list');
    // Three parts are whole in a 1024 px tablet's bar (#1190); more than four scroll sideways.
    expect(await list.evaluate((ul) => ul.scrollWidth - ul.clientWidth)).toBeLessThanOrEqual(1);
    const prints = checks(page).getByRole('button', { name: 'Imprimir' });
    await expect(prints).toHaveCount(3);
    for (let n = 0; n < 3; n += 1) {
      await tabTo(page, prints.nth(n));
      expect(await ringOutside(prints.nth(n), list)).toBeLessThanOrEqual(ROUNDING);
    }
  });

  test('checks: the parts have a gap between them', async ({ page }) => {
    await seat(page);
    await split(page, 3);
    const rows = await checks(page)
      .getByRole('listitem')
      .evaluateAll((items) => items.map((li) => li.getBoundingClientRect()));
    expect(rows).toHaveLength(3);
    // A narrow strip (the left column of a landscape tablet) wraps the parts onto rows: parts on
    // one row have a gap between them, parts on two rows do not touch.
    for (let n = 1; n < rows.length; n += 1) {
      const [a, b] = [rows[n - 1], rows[n]];
      const sameRow = Math.abs((a?.top ?? 0) - (b?.top ?? 0)) < 8;
      if (sameRow) expect((b?.left ?? 0) - (a?.right ?? 0)).toBeGreaterThanOrEqual(4);
      else expect((b?.top ?? 0) - (a?.bottom ?? 0)).toBeGreaterThanOrEqual(3);
    }
  });

  test('payments: the focus ring of Revertir shows whole inside the strip', async ({ page }) => {
    await seat(page);
    await payPart(page, 10);
    const list = payments(page).getByRole('list');
    const reverse = payments(page).getByRole('button', { name: 'Revertir' });
    await tabTo(page, reverse);
    expect(await ringOutside(reverse, list)).toBeLessThanOrEqual(ROUNDING);
  });

  test('checks: with every check paid the strip scrolls and the keyboard reaches it', async ({
    page,
  }) => {
    // Six payments and a reopen: over the default 30 s when the runner is slow (#1345).
    test.setTimeout(120_000);
    await seat(page);
    // Six parts: the paid ones are narrow (no Imprimir), and four would still fit side by side.
    await split(page, 6);
    for (let part = 0; part < 6; part += 1) {
      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByLabel('Recibido').fill('100');
      await pay.getByRole('button', { name: /^Cobrar \$/ }).click();
      await expect(page.getByTestId('pay-left')).toBeVisible();
      if (part < 5) await page.getByRole('button', { name: 'Listo' }).click();
    }
    // A paid table closes; a manager reopens it (#727) and every check is still paid.
    // The receipt outcome comes after the sheet is drawn and redraws it; a click on "Cerrar"
    // before that was seen lost on a loaded runner, the sheet still open (#1345).
    const paid = page.getByRole('dialog', { name: 'Cobrado' });
    await expect(paid).toContainText('Cuenta cerrada', { timeout: 30_000 });
    await expect(paid).not.toContainText('Imprimiendo', { timeout: 30_000 });
    await paid.getByRole('button', { name: 'Cerrar' }).click();
    await expect(paid).toBeHidden();
    await page.getByTestId('closed-checks').locator('.pos-card').first().click();
    await page.getByRole('button', { name: 'Reabrir cuenta' }).click();
    const reopen = page.getByRole('dialog', { name: /^Reabrir la cuenta / });
    await reopen.getByRole('radio', { name: 'El cliente pidió algo más' }).click();
    await reopen.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(page.locator('.pos-reopened')).toBeVisible();
    const list = page.locator('.pos-checks ul');
    await expect(list.locator('button')).toHaveCount(0);
    await expect(list.locator('li[data-paid="true"]')).toHaveCount(6);
    // Six paid parts fit a 1024 px bar now that the split button is in the foot: a narrower
    // tablet is where they scroll (#1190).
    await page.setViewportSize({ width: 740, height: 700 });
    await expect
      .poll(() => list.evaluate((ul) => ul.scrollWidth - ul.clientWidth))
      .toBeGreaterThan(0);
    await expect(list).toHaveAttribute('tabindex', '0');
    await expect(list).toHaveAttribute('aria-label', 'Cuentas');
    await tabTo(page, list);
    await page.keyboard.press('ArrowRight');
    // The browser animates a keyboard scroll, so scrollLeft is 0 for a few frames (#1020).
    await expect.poll(() => list.evaluate((ul) => ul.scrollLeft)).toBeGreaterThan(0);
  });

  test('payments: with every payment reversed the strip scrolls and the keyboard reaches it', async ({
    page,
  }) => {
    // Four payments and four reversals: over the default 30 s when the runner is slow (#1345).
    // Four, not three: with the POS rail at 76 px (D26) three rows fit the strip's box.
    test.setTimeout(150_000);
    await seat(page);
    for (let n = 0; n < 4; n += 1) await payPart(page, 8);
    for (let n = 0; n < 4; n += 1) {
      await payments(page).getByRole('button', { name: 'Revertir' }).first().click();
      const reverse = page.getByRole('dialog', { name: /^Revertir el cobro de Efectivo/ });
      await reverse.getByRole('radio', { name: 'Se cobró mal' }).click();
      await reverse.getByRole('radio', { name: 'Marisol' }).click();
      await typePin(page, '1111');
      await expect(reverse).toHaveCount(0);
    }
    const list = payments(page).getByRole('list');
    await expect(payments(page).getByRole('button')).toHaveCount(0);
    expect(await list.evaluate((ul) => ul.scrollHeight - ul.clientHeight)).toBeGreaterThan(0);
    await expect(list).toHaveAttribute('tabindex', '0');
    await tabTo(page, list);
    await page.keyboard.press('End');
    // The browser animates a keyboard scroll, so scrollTop is 0 for a few frames (#1020).
    await expect.poll(() => list.evaluate((ul) => ul.scrollTop)).toBeGreaterThan(0);
  });
});

import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import {
  backToTable,
  enter,
  floorDrawn,
  giveOwnTable,
  handOutPaid,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * The ticket's action buttons stay where the waiter's finger is (#953). A dish lands a moment
 * after its tap and the ticket grows; "Cobrar" used to slide down by a whole line under the
 * next tap and the tap missed (measured: 184 px in Firefox). These taps use the spot the button
 * had before, like a finger does, and never wait for the dish to land first.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const screens = [
  { name: 'tablet landscape', viewport: { width: 1180, height: 820 } },
  { name: 'tablet portrait', viewport: { width: 820, height: 1180 } },
  { name: 'short tablet', viewport: { width: 1024, height: 768 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
];

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const pay = (page: Page) => ticket(page).getByRole('button', { name: /^Cobrar/ });
const bill = (page: Page) => ticket(page).getByRole('button', { name: 'Cuenta', exact: true });

/** A dish tap: each dish is a new line, so the ticket grows with every one. */
async function tap(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(dishButton(page, name));
}

/** A table of its own with an order that already has one dish, and the names of 7 more dishes. */
async function seat(page: Page, cents = 3500): Promise<string[]> {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const names = Array.from({ length: 8 }, (_, n) => unique(`Agua${n}`));
  for (const name of names) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: cents },
    });
    expect(made.ok()).toBe(true);
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await tap(page, names[0] ?? '');
  await expect(page.getByTestId('order-total')).toHaveText(
    `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
  );
  return names.slice(1);
}

const dishButton = (page: Page, name: string) =>
  menu(page).getByRole('button', { name: new RegExp(name) });

/** The middle of a button, in the page as it is now (a finger remembers the screen, not the DOM). */
async function middle(button: Locator): Promise<{ x: number; y: number }> {
  const box = await button.boundingBox();
  if (box === null) throw new Error('The button is not on the screen.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * A takeout paid and reopened by a manager (#727), then one more dish: the order has the
 * reopened band and the payments strip above its body. Gives the names of 4 more dishes.
 */
async function reopened(page: Page): Promise<string[]> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const names = Array.from({ length: 5 }, (_, n) => unique(`Birria${n}`));
  for (const name of names) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 3500 },
    });
    expect(made.ok()).toBe(true);
  }
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  await tap(page, names[0] ?? '');
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await openPay(page, pay(page));
  const dialog = page.getByRole('dialog', { name: 'Cobrar' });
  await dialog.getByLabel('Recibido').fill('300');
  await dialog.getByRole('button', { name: 'Cobrar $35.00' }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Recibo impreso.');
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar.
  await floorDrawn(page);
  await handOutPaid(page, folio);
  await page.getByTestId('closed-checks').locator('.pos-card').first().click();
  await page.getByRole('button', { name: 'Reabrir cuenta' }).click();
  const sheet = page.getByRole('dialog', { name: /^Reabrir la cuenta / });
  await sheet.getByRole('radio', { name: 'El cliente pidió algo más' }).click();
  await sheet.getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(page.locator('.pos-reopened')).toBeVisible();
  await expect(page.locator('.pos-payments:not(.pos-checks)')).toBeVisible();
  return names.slice(1);
}

test.describe('Cobrar is whole on screen with a reopened check (#960)', () => {
  for (const screen of screens.filter((s) => s.name !== 'phone')) {
    test(`${screen.name}: Cobrar, Cuenta and Enviar are in view and stay put`, async ({ page }) => {
      await page.setViewportSize(screen.viewport);
      const names = await reopened(page);
      await tap(page, names[0] ?? '');
      await expect(page.getByTestId('order-total')).toHaveText('$70.00');
      const send = ticket(page).getByRole('button', { name: /^Enviar/ });
      for (const button of [pay(page), bill(page), send]) {
        await expect(button).toBeInViewport({ ratio: 1 });
      }
      // Nothing scrolls to show them: neither the page nor the panel has more to scroll to.
      const scrolled = await page.evaluate(() => {
        const panel = document.querySelector('.panel');
        return {
          page: window.scrollY,
          panel: (panel?.scrollHeight ?? 0) - (panel?.clientHeight ?? 0),
        };
      });
      expect(scrolled.page).toBe(0);
      expect(scrolled.panel).toBeLessThanOrEqual(1);
      const before = await pay(page).boundingBox();
      for (const [index, name] of names.slice(1).entries()) {
        await tap(page, name);
        await expect(page.getByTestId('order-total')).toHaveText(
          `$${(35 * (index + 3)).toFixed(2)}`,
        );
        expect(await pay(page).boundingBox()).toEqual(before);
      }
      await expect(pay(page)).toBeInViewport({ ratio: 1 });
    });
  }

  test('a check paid several ways keeps Cobrar in view: the payments scroll in their strip', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const names = await reopened(page);
    // Two more payments, as a copy of the real row (a check paid cash, card and transfer).
    await page.evaluate(() => {
      const row = document.querySelector('.pos-payments:not(.pos-checks) li');
      for (let n = 0; n < 2; n += 1) row?.parentElement?.append(row.cloneNode(true));
    });
    await expect(page.locator('.pos-payments:not(.pos-checks) li')).toHaveCount(3);
    await tap(page, names[0] ?? '');
    await expect(page.getByTestId('order-total')).toHaveText('$70.00');
    for (const button of [pay(page), bill(page)]) {
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    const scrolled = await page.evaluate(() => {
      const panel = document.querySelector('.panel');
      return (panel?.scrollHeight ?? 0) - (panel?.clientHeight ?? 0);
    });
    expect(scrolled).toBeLessThanOrEqual(1);
  });
});

test.describe('Cobrar is whole on screen with a split check (#977)', () => {
  test('1024x768, 4 checks: Enviar, Cuenta and Cobrar are in view and stay put; the list scrolls inside', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const names = await seat(page);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
    await sheet.getByRole('button', { name: '4 partes' }).click();
    const checks = page.getByRole('region', { name: 'Cuentas' });
    await expect(checks.getByRole('listitem')).toHaveCount(4);
    const send = ticket(page).getByRole('button', { name: /^Enviar/ });
    for (const button of [pay(page), bill(page), send]) {
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    const scrolled = await page.evaluate(() => {
      const panel = document.querySelector('.panel');
      return {
        page: window.scrollY,
        panel: (panel?.scrollHeight ?? 0) - (panel?.clientHeight ?? 0),
      };
    });
    expect(scrolled.page).toBe(0);
    expect(scrolled.panel).toBeLessThanOrEqual(1);
    // Four parts wrap onto a second row rather than hide behind the edge (#1190).
    const list = await checks.getByRole('list').evaluate((ul) => ul.scrollWidth - ul.clientWidth);
    expect(list).toBeLessThanOrEqual(1);
    const before = await pay(page).boundingBox();
    await tap(page, names[0] ?? '');
    await expect(page.getByTestId('order-total')).toHaveText('$70.00');
    expect(await pay(page).boundingBox()).toEqual(before);
    await expect(pay(page)).toBeInViewport({ ratio: 1 });
  });
});

for (const screen of screens) {
  test.describe(`the ticket's buttons stay put, ${screen.name} (#953)`, () => {
    test.use({ viewport: screen.viewport });

    test('Cobrar and Cuenta have the same place before and after a dish lands', async ({
      page,
    }) => {
      const names = await seat(page);
      const before = { pay: await pay(page).boundingBox(), bill: await bill(page).boundingBox() };
      expect(before.pay).not.toBeNull();
      // A tablet shows the whole button without scrolling: it is the waiter's first tap.
      if (screen.name !== 'phone') await expect(pay(page)).toBeInViewport({ ratio: 1 });
      for (const [index, name] of names.entries()) {
        await tap(page, name);
        await expect(page.getByTestId('order-total')).toHaveText(
          `$${(35 * (index + 2)).toFixed(2)}`,
        );
        expect(await pay(page).boundingBox()).toEqual(before.pay);
        expect(await bill(page).boundingBox()).toEqual(before.bill);
      }
      if (screen.name !== 'phone') await expect(pay(page)).toBeInViewport({ ratio: 1 });
    });

    test('sending the dishes does not move Cobrar either', async ({ page }) => {
      // Enviar turns into "Todo enviado" and a note appears over the sums. A printer that
      // answers, as the native shell's does.
      await page.addInitScript(() => {
        (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
          print: () => Promise.resolve({ ok: true }),
        };
      });
      const names = await seat(page);
      await tap(page, names[0] ?? '');
      await expect(page.getByTestId('order-total')).toHaveText('$70.00');
      // Where Cobrar is inside the ticket, from its bottom edge: the foot is anchored there, and
      // a phone's ticket is as tall as its lines (#1144), so its top moves with them.
      const inTicket = async () => {
        const [button, card] = [await pay(page).boundingBox(), await ticket(page).boundingBox()];
        // Whole pixels: a scrolled page differs by a hair of rounding, never by a line.
        return {
          x: Math.round((button?.x ?? 0) - (card?.x ?? 0)),
          y: Math.round((card?.y ?? 0) + (card?.height ?? 0) - (button?.y ?? 0)),
          // A landscape tablet's ticket has a fixed size: from its top edge too. A portrait
          // tablet's panel is as tall as its lines need (#1221): its foot is what stays.
          top:
            screen.name === 'phone' || screen.name === 'tablet portrait'
              ? 0
              : Math.round((button?.y ?? 0) - (card?.y ?? 0)),
        };
      };
      const before = await inTicket();
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      // Enviar returns to Mesas (design 5.3); the way back brings the same ticket.
      await backToTable(page);
      await expect(page.getByText('Todo enviado')).toBeVisible();
      expect(await inTicket()).toEqual(before);
      if (screen.name !== 'phone') await expect(pay(page)).toBeInViewport({ ratio: 1 });
    });

    test('a big amount stays inside Cobrar and the ticket', async ({ page }) => {
      await seat(page, 1234550);
      const button = await pay(page).boundingBox();
      const amount = await pay(page).locator('span').boundingBox();
      const card = await ticket(page).boundingBox();
      expect(button === null || amount === null || card === null).toBe(false);
      expect((amount?.x ?? 0) + (amount?.width ?? 0)).toBeLessThanOrEqual(
        (button?.x ?? 0) + (button?.width ?? 0),
      );
      expect((button?.x ?? 0) + (button?.width ?? 0)).toBeLessThanOrEqual(
        (card?.x ?? 0) + (card?.width ?? 0),
      );
      // Neither label may spill out of its button (Cuenta has the narrow column).
      // scrollWidth can't show it in Chromium, so measure the content (icon and label) against the
      // button's content box, in both browsers.
      for (const button of [pay(page), bill(page)]) {
        const fit = await button.evaluate((node) => {
          const style = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          // The union of every child's box (icon, label text, amount), hidden ones skipped.
          const boxes = Array.from(node.childNodes).flatMap((child) => {
            const range = document.createRange();
            range.selectNode(child);
            const rect = range.getBoundingClientRect();
            return rect.width > 0 ? [rect] : [];
          });
          const content = {
            left: Math.min(...boxes.map((rect) => rect.left)),
            right: Math.max(...boxes.map((rect) => rect.right)),
          };
          const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
          const right =
            box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
          // A flex item that shrinks to fit hides the overflow (Firefox squeezes the icon): a shown
          // icon must keep its 20 px.
          const icon = node.querySelector('.icon')?.getBoundingClientRect().width ?? 0;
          return { left: content.left - left, right: right - content.right, icon };
        });
        if (fit.icon > 0) expect(fit.icon).toBeGreaterThanOrEqual(19.5);
        expect(fit.left).toBeGreaterThanOrEqual(-0.5);
        expect(fit.right).toBeGreaterThanOrEqual(-0.5);
      }
    });

    test('a dish tap and then Cobrar at once opens the payment, every time', async ({ page }) => {
      // A phone stacks the ticket under the menu: the waiter scrolls between the two, so there
      // is no one spot to tap twice. Its buttons are held by the position test above.
      test.skip(screen.name === 'phone', 'the phone scrolls between the menu and the ticket');
      const names = await seat(page);
      for (const name of names.slice(0, 5)) {
        const spot = await middle(pay(page));
        await tap(page, name);
        // No waiting for the total: the finger goes to where Cobrar was.
        await page.mouse.click(spot.x, spot.y);
        // The dish is unsent, so Cobrar asks first (#1194): the tap still lands on it.
        const asked = page.getByRole('dialog', { name: /sin enviar/ });
        await expect(asked).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(asked).toHaveCount(0);
      }
    });
  });
}

import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { enter, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';
import { makeDishes, menu, ticket, unique } from './r6-helpers';

/**
 * #1300: every open takeout has a card the waiter can see and open. With three or more takeouts the
 * cards after the second used to be drawn off screen to the right, in a row that never scrolled.
 * Each test uses its own dish and names no other run uses, and a phone and a tablet are both checked.
 */

const SCREENS = [
  { name: 'tablet 1024', width: 1024, height: 768 },
  { name: 'tablet 1280', width: 1280, height: 800 },
  { name: 'portrait tablet', width: 800, height: 1280 },
  { name: 'phone', width: 390, height: 844 },
] as const;

const opened: BrowserContext[] = [];

async function newTablet(browser: Browser, size: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ viewport: size, locale: 'es-MX' });
  opened.push(context);
  const page = await context.newPage();
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
  return page;
}

async function takeout(page: Page, dish: string, who: string): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Para llevar' })
    .click();
  await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
  await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
  await page.keyboard.type(who);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toHaveCount(0);
  await leaveOrder(page);
}

test.describe('every takeout is reachable from the floor (#1300)', () => {
  test.setTimeout(240_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  for (const screen of SCREENS) {
    test(`five takeouts, ${screen.name}: each card is on screen or one scroll away, and opens`, async ({
      browser,
      page: apiPage,
    }) => {
      const [dishName] = [unique('Agua')];
      await makeDishes(apiPage, [dishName]);
      const page = await newTablet(browser, screen);
      const names = Array.from({ length: 5 }, (_, i) => unique(`Cli${i}`));
      for (const who of names) await takeout(page, dishName, who);

      const strip = page.getByRole('region', { name: 'Sin mesa' });
      // Round 8 (#1300): the first two cards are one row; "Ver todos (N)" opens the rest.
      const all = strip.getByRole('button', { name: /^Ver todos/ });
      await expect(all).toBeVisible();
      await all.click();
      for (const who of names) {
        const card = strip.locator('[data-order-id]', { hasText: who });
        await expect(card).toHaveCount(1);
        // Open, the cards are a grid no wider than the screen: each is on screen once scrolled
        // to, and the page itself never scrolls sideways.
        await expect(card).toBeVisible();
        await card.scrollIntoViewIfNeeded();
        const box = await card.boundingBox();
        expect(box).not.toBeNull();
        if (box === null) continue;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(screen.width + 1);
      }
      const spill = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(spill).toBeLessThanOrEqual(1);
      // The list is as wide as the screen at most, and no longer scrolls sideways.
      const row = strip.locator('ul');
      const [clientWidth, scrollWidth] = await row.evaluate((el) => [
        el.clientWidth,
        el.scrollWidth,
      ]);
      expect(clientWidth).toBeLessThanOrEqual(screen.width);
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
      // The last one opens with one tap.
      const last = names[names.length - 1] ?? '';
      await strip.locator('[data-order-id]', { hasText: last }).click();
      await expect(page.getByRole('dialog')).toContainText(last);
    });
  }
});

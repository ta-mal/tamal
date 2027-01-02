import type { Locator } from '@playwright/test';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';
import { makeDishes, menu, OWNER, ticket, unique } from './r6-helpers';
import { navigation } from './shell-helpers';

/**
 * #1600: a take-out card in "Sin mesa" says what is in the bag and, once Cocina has marked every
 * dish "Listo", that it is ready ("Lista para entregar"); ready cards come first and show with no
 * "Ver todos". Each run has its own dishes and names, one tablet of its own signed in as Beto
 * (who holds `pos.kitchen`, so his "Listo" counts), and checks the card at three widths.
 */

const SIZES = [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 1024, height: 768 },
] as const;

const opened: BrowserContext[] = [];
const made: string[] = [];

async function tabletOf(browser: Browser, size: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ viewport: size, locale: 'es-MX' });
  opened.push(context);
  const page = await context.newPage();
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
  return page;
}

/** A take-out with one dish, sent; `who` empty: no name. */
async function takeout(page: Page, dish: string, who: string): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Para llevar' })
    .click();
  if (who !== '') {
    await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
    await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
    await page.keyboard.type(who);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
  }
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toHaveCount(0);
  await leaveOrder(page);
}

/** "Listo" on the dish's ticket in Cocina, then back to the floor. */
async function markReady(page: Page, dish: string): Promise<void> {
  const ticketOf = page.getByTestId('cocina-ticket').filter({ hasText: dish });
  await expect(ticketOf).toHaveCount(1, { timeout: 40_000 });
  await ticketOf.getByRole('button', { name: /^Listo/ }).click();
  await expect(ticketOf).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const boxOf = async (locator: Locator): Promise<Box> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('Nothing to measure.');
  return box;
};
const apart = (a: Box, b: Box) =>
  a.x + a.width <= b.x + 0.5 ||
  b.x + b.width <= a.x + 0.5 ||
  a.y + a.height <= b.y + 0.5 ||
  b.y + b.height <= a.y + 0.5;
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.width <= outer.x + outer.width + 0.5 &&
  inner.y + inner.height <= outer.y + outer.height + 0.5;

test.describe('a take-out card says it is ready and what is in the bag (#1600)', () => {
  test.setTimeout(240_000);
  test.afterEach(async ({ request }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false } })
        .catch(() => undefined);
    }
  });

  for (const size of SIZES) {
    test(`ready bags first, with their dishes and no "Ver todos", at ${String(size.width)} px`, async ({
      browser,
      page: apiPage,
    }) => {
      const stations = await apiPage.request.get('/v1/stations', { headers: OWNER });
      const kitchen = (
        (await stations.json()) as { items: { id: string; kind: string }[] }
      ).items.find((s) => s.kind === 'kitchen');
      if (kitchen === undefined) throw new Error('The demo has no kitchen station.');
      const [waiting, named, bare] = [unique('Sopa'), unique('Gringa'), unique('Quesadilla')];
      made.push(...(await makeDishes(apiPage, [waiting, named, bare], { station_id: kitchen.id })));
      const who = unique('Luis');

      const page = await tabletOf(browser, size);
      // The oldest bag is still in the kitchen: under the old fold it was one of the first two.
      // #1649: a named take-out is never behind "Ver todos": the one that folds has no name.
      await takeout(page, waiting, '');
      await takeout(page, named, who);
      await takeout(page, bare, '');
      await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
      await markReady(page, named);
      await markReady(page, bare);
      await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();

      const strip = page.getByRole('region', { name: 'Sin mesa' });
      const cardOf = (text: string | RegExp) => strip.locator('[data-order-id]', { hasText: text });
      const named1 = cardOf(who);
      const bare1 = cardOf(bare);
      const slow1 = cardOf(waiting);

      // The two ready bags are on the floor with no "Ver todos"; the one in the kitchen is behind it.
      // TM-2309: the pill says how long the bag has waited, "Lista hace N min".
      await expect(named1.getByTestId('card-kitchen-ready')).toContainText(/Lista hace \d+ min/, {
        timeout: 40_000,
      });
      await expect(bare1.getByTestId('card-kitchen-ready')).toContainText(/Lista hace \d+ min/);
      await expect(named1.getByTestId('card-dishes')).toHaveText(`1 ${named}`);
      await expect(bare1.getByTestId('card-dishes')).toHaveText(`1 ${bare}`);
      await expect(named1).toBeVisible();
      await expect(bare1).toBeVisible();
      await expect(slow1).toBeHidden();
      const all = strip.getByRole('button', { name: /^Ver todos \(\d+\)$/ });
      await expect(all).toBeVisible();

      // Ready first: the older bag that is not ready comes after both.
      const ids = await strip
        .locator('[data-order-id]')
        .evaluateAll((els) => els.map((el) => el.textContent));
      expect(ids.findIndex((t) => t.includes(waiting))).toBeGreaterThan(
        Math.max(
          ids.findIndex((t) => t.includes(who)),
          ids.findIndex((t) => t.includes(bare)),
        ),
      );

      // Open, the one in the kitchen shows its wait and its dish, and no ready cue.
      await all.click();
      await expect(slow1.getByTestId('card-kitchen-wait')).toHaveText(/En cocina/);
      await expect(slow1.getByTestId('card-dishes')).toHaveText(`1 ${waiting}`);
      await expect(slow1.getByTestId('card-kitchen-ready')).toHaveCount(0);

      // Fit: the pill, the amount and the dishes are inside the card and never touch.
      for (const card of [named1, bare1, slow1]) {
        await card.scrollIntoViewIfNeeded();
        const cardBox = await boxOf(card);
        const amount = await boxOf(card.locator('.pos-card-amount'));
        const dishes = await boxOf(card.getByTestId('card-dishes'));
        expect(inside(amount, cardBox)).toBe(true);
        expect(inside(dishes, cardBox)).toBe(true);
        expect(apart(amount, dishes)).toBe(true);
        expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(size.width + 1);
        const pill = card.getByTestId('card-kitchen-ready');
        if ((await pill.count()) > 0) {
          const pillBox = await boxOf(pill);
          expect(inside(pillBox, cardBox)).toBe(true);
          expect(apart(pillBox, amount)).toBe(true);
        }
      }
      const spill = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(spill).toBeLessThanOrEqual(1);
    });
  }
});

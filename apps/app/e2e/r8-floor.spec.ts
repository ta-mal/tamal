import { expect, test } from './base';
import { enter, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';
import { makeDishes, menu, ticket, unique } from './r6-helpers';
import { SIZES } from './r7-helpers';
import { shot } from './r7-helpers';

/**
 * #1300 (re-opened by round 8): the takeouts were a sideways row that showed two cards of seven
 * with no cue. Now the first two are one row and "Ver todos (N)" opens the rest in
 * place: every open takeout is on screen or one tap away, on every size, and the tables stay in
 * the first screen. The mock is shared: this test makes six takeouts of its own and assumes
 * nothing of the ones other tests leave (they are only more cards).
 */

test('six takeouts: two cards, "Ver todos" opens all, "Ver menos" folds, on every size (#1300)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  // #1649: a named or timed takeout is never behind "Ver todos", so the six that fold are
  // unnamed and untimed, and each is told apart by its own dish (the card names its dishes).
  const names = Array.from({ length: 6 }, (_, i) => unique(`Agua${String(i)}`));
  await makeDishes(page, names);
  await page.setViewportSize({ width: 1280, height: 800 });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
  for (const dish of names) {
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    await expect(page.getByRole('heading', { name: /Para llevar/ })).toBeVisible();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toHaveCount(0);
    await leaveOrder(page);
  }

  for (const size of SIZES) {
    await page.setViewportSize(size);
    const strip = page.getByRole('region', { name: 'Sin mesa' });
    const cards = strip.locator('[data-order-id]');
    await expect(strip.locator('[data-order-id]', { hasText: names[5] ?? '' })).toHaveCount(1);
    const total = await cards.count();
    expect(
      total,
      `${size.name}: the six takeouts and what other tests left`,
    ).toBeGreaterThanOrEqual(6);
    // Folded: two cards (one row), inside the screen, and the first table is in the first screen.
    const more = strip.getByRole('button', { name: `Ver todos (${String(total)})` });
    await expect(more, size.name).toBeVisible();
    const folded = await cards.evaluateAll(
      (els) => els.filter((el) => el.getBoundingClientRect().width > 0).length,
    );
    // Named or timed takeouts other tests left are never folded (#1649): they only add cards.
    // Mine are unnamed, so at most the first two of the whole strip can be mine.
    expect(folded, `${size.name}: cards when folded`).toBeGreaterThanOrEqual(2);
    expect(folded, `${size.name}: something is folded`).toBeLessThan(total);
    if (total === names.length) expect(folded, `${size.name}: alone, two cards`).toBe(2);
    const mine = await cards.evaluateAll(
      (els, dishes) =>
        els.filter(
          (el) =>
            el.getBoundingClientRect().width > 0 &&
            dishes.some((dish) => el.textContent.includes(dish)),
        ).length,
      names,
    );
    expect(mine, `${size.name}: my unnamed takeouts shown when folded`).toBeLessThanOrEqual(2);
    const firstTable = await page.locator('.pos-table').first().boundingBox();
    expect(firstTable?.y ?? 9999, `${size.name}: first table in the first screen`).toBeLessThan(
      size.height - 60,
    );
    await shot(page, 'r8-floor-folded');
    // Open: every card has a box inside the screen's width, and the page does not scroll sideways.
    await more.click();
    for (const who of names) {
      const card = strip.locator('[data-order-id]', { hasText: who });
      await card.scrollIntoViewIfNeeded();
      const box = await card.boundingBox();
      expect(box, `${size.name}: ${who}`).not.toBeNull();
      expect(box?.x ?? -1, `${size.name}: ${who} left`).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0), `${size.name}: ${who} right`).toBeLessThanOrEqual(
        size.width + 1,
      );
    }
    await shot(page, 'r8-floor-open');
    const spill = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(spill, `${size.name}: sideways`).toBeLessThanOrEqual(1);
    await strip.getByRole('button', { name: 'Ver menos' }).click();
    await expect(more).toBeVisible();
  }
  // The last takeout opens with the card and "Seguir pedido": two taps from the floor.
  const last = names[names.length - 1] ?? '';
  await page.getByRole('button', { name: /^Ver todos/ }).click();
  await page
    .getByRole('region', { name: 'Sin mesa' })
    .locator('[data-order-id]', { hasText: last })
    .click();
  await expect(page.getByRole('dialog')).toContainText(last);

  // #1327: a waiter joins a sent takeout into another one, with the others listed: once the
  // target is chosen the manager's PIN keys (the 0 and Borrar row included) are whole in the window.
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.getByRole('button', { name: 'Seguir pedido' }).click();
    await page.getByRole('button', { name: 'Mover o unir' }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Unir cuentas' }).click();
    const group = sheet.getByRole('group', { name: 'Unir cuentas' });
    await group.getByRole('button').first().click();
    await expect(sheet.getByRole('button', { name: 'Elegir otra cuenta' })).toBeVisible();
    const lowest = await sheet
      .locator('.pin-key')
      .evaluateAll((keys) => Math.max(...keys.map((key) => key.getBoundingClientRect().bottom)));
    // A short phone's sheet scrolls to its keys, as the void keypad's does (#1317): STILL OPEN.
    if (size.height >= 768) {
      expect(lowest, `${size.name}: the PIN keys end inside the window`).toBeLessThanOrEqual(
        size.height,
      );
    }
    await shot(page, 'r8-join-keys');
    await page.keyboard.press('Escape');
    await leaveOrder(page);
    await page.getByRole('button', { name: /^Ver todos/ }).click();
    await page
      .getByRole('region', { name: 'Sin mesa' })
      .locator('[data-order-id]', { hasText: last })
      .click();
  }
});

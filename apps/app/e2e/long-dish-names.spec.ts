import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { tapDish } from './helpers';
import { floorAsAna, makeDishes, menu, OWNER, openOwnTable, ticket, unique } from './r6-helpers';

/**
 * TM-2207 (waiter loop r143): two dishes whose long names differ only at the end ("(chica)" /
 * "(grande)") read differently on a phone's menu tile and in a tablet's order list: a name too
 * long for two rows is cut in the middle, so its end stays in sight, and the full name stays in
 * the page for a screen reader. Every dish here is this test's own and is deleted at the end.
 */

const made: string[] = [];

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
  }
});

const BASE = 'Quesadilla de flor de calabaza con queso Oaxaca, epazote y salsa de molcajete';

/** What a name's `::after` draws: the cut text, or `none` when the name is drawn whole. */
function drawn(name: Locator): Promise<string> {
  return name.evaluate((el) => {
    // `"cut text" / ""` (the empty alternative keeps a screen reader on the full name), or `none`.
    const content = getComputedStyle(el, '::after').content;
    return content.replace(/^"(.*)" \/ ""$/, '$1');
  });
}

async function twoDishes(page: Page): Promise<{ tag: string; chica: string; grande: string }> {
  const tag = unique('Q').replace(' ', '');
  const chica = `${tag} ${BASE} (chica)`;
  const grande = `${tag} ${BASE} (grande)`;
  made.push(...(await makeDishes(page, [chica, grande])));
  return { tag, chica, grande };
}

async function openMenu(page: Page, tag: string): Promise<void> {
  const label = await floorAsAna(page);
  await openOwnTable(page, label);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(tag);
}

test.describe('long dish names keep their end (TM-2207)', () => {
  test.setTimeout(120_000);

  test('phone 390x844: the two tiles read differently, in two rows, and the badge is by the price', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { tag, chica, grande } = await twoDishes(page);
    await openMenu(page, tag);

    const faceC = menu(page).locator('.pos-item', { hasText: chica });
    const faceG = menu(page).locator('.pos-item', { hasText: grande });
    await expect(faceC).toBeVisible();
    await expect(faceG).toBeVisible();
    const nameC = faceC.locator('b');
    const nameG = faceG.locator('b');

    const [textC, textG] = [await drawn(nameC), await drawn(nameG)];
    expect(textC).toMatch(/ … \(chica\)$/);
    expect(textG).toMatch(/ … \(grande\)$/);
    // The full name is still the element's text (and so its accessible name).
    await expect(nameC).toHaveText(chica);
    await expect(nameG).toHaveText(grande);

    // Two rows at most, whatever the name: the tile does not grow.
    const box = await nameC.boundingBox();
    expect(box?.height ?? 999).toBeLessThanOrEqual(2 * 17 + 2);

    // The count badge shares the row of the price and takes nothing from the name.
    const tileHeight = (await faceC.locator('xpath=..').boundingBox())?.height ?? 0;
    await tapDish(faceC);
    const badge = faceC.locator('.pos-item-badge');
    await expect(badge).toBeVisible();
    const [b, p, after] = await Promise.all([
      badge.boundingBox(),
      faceC.locator('.pos-item-price').boundingBox(),
      faceC.locator('xpath=..').boundingBox(),
    ]);
    expect(
      b !== null && p !== null && Math.abs(b.y + b.height / 2 - (p.y + p.height / 2)),
    ).toBeLessThan(4);
    expect(b !== null && p !== null && b.x >= p.x + p.width - 1).toBe(true);
    expect(after?.height).toBe(tileHeight);
    expect((await nameC.boundingBox())?.height).toBe(box?.height);
  });

  test('tablet 1024x768: the two rows of the order list read differently', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const { tag, chica, grande } = await twoDishes(page);
    await openMenu(page, tag);

    // The menu's tile shows the whole name on a tablet.
    const faceC = menu(page).locator('.pos-item', { hasText: chica });
    expect(await drawn(faceC.locator('b'))).toBe('none');
    await tapDish(faceC);
    await tapDish(menu(page).locator('.pos-item', { hasText: grande }));

    const rowC = ticket(page).locator('.pos-tline', { hasText: chica }).locator('.pos-tline-name');
    const rowG = ticket(page).locator('.pos-tline', { hasText: grande }).locator('.pos-tline-name');
    await expect(rowC).toBeVisible();
    await expect(rowG).toBeVisible();
    expect(await drawn(rowC)).toMatch(/ … \(chica\)$/);
    expect(await drawn(rowG)).toMatch(/ … \(grande\)$/);
    await expect(rowC).toHaveText(chica);
    await expect(rowG).toHaveText(grande);
    const box = await rowC.boundingBox();
    // The cut name takes the room the two-row clamp gave the whole one: no layout shift.
    const plain = await rowC.evaluate((el) => {
      el.removeAttribute('data-cut');
      return el.getBoundingClientRect().height;
    });
    expect(box?.height).toBe(plain);
  });
});

import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';
import { makeDishes, menu, openOrder, shot, SIZES, ticket, unique } from './r6-helpers';

/**
 * The split strip on every screen (#1260, re-opened by round 6): after "Dividir cuenta" in 3 and
 * after one part is paid, the strip of parts and the "Cobros" strip lie over nothing (not the
 * search, the category chips or the dishes), show every part whole, cut no text, and Cobrar of
 * the next part is in view without scrolling. A scrolled menu never leaves the category chips
 * half under the strip. Each test sells on a table of its own.
 */

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });
const cobrar = (page: Page) => page.locator('.pos-pay-button');

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(locator: Locator): Promise<Rect> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error('not on screen');
  return found;
}

const overlap = (a: Rect, b: Rect): boolean =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 &&
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;

/** Nothing that carries text is cut: its content is not wider than the box that shows it. */
async function expectNoCutText(scope: Locator): Promise<void> {
  const cut = await scope.evaluate((root) => {
    const bad: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || el.offsetParent === null) continue;
      if (el.textContent.trim() === '' || el.children.length > 0) continue;
      // Words kept for a screen reader are drawn in 1 px; they are not cut text.
      if (el.clientWidth <= 2 || style.clipPath !== 'none') continue;
      if (el.scrollWidth > el.clientWidth + 1 && style.overflow !== 'visible') {
        bad.push(`${el.className}:${el.textContent.trim()}`);
      }
    }
    return bad;
  });
  expect(cut, 'text cut off').toEqual([]);
}

for (const size of SIZES) {
  test(`${size.name}: split in 3, then one part paid: nothing overlaps, nothing is cut`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: size.width, height: size.height });
    const label = await giveOwnTable(page);
    const dishes = [unique('Agua'), unique('Taco'), unique('Sope')];
    await makeDishes(page, dishes, { price: 7000 });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await table(page, label).click();
    for (const dish of dishes) {
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    }
    // The round is sent and the search is empty again, as at a real table.
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill('');
    await openOrder(page);
    await ticket(page).getByRole('button', { name: 'Enviar (3)' }).click();
    const back = page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' });
    await expect(page.getByText('Todo enviado').or(back).first()).toBeVisible();
    if (await back.isVisible()) await back.click();
    await openOrder(page);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    await page
      .getByRole('dialog', { name: 'Dividir cuenta' })
      .getByRole('button', { name: '3 partes' })
      .click();
    await expect(checks(page).getByRole('listitem')).toHaveCount(3);
    await shot(page, `1260-${size.name}-split3`);

    const probe = async (stage: string) => {
      const strip = checks(page);
      const parts = strip.getByRole('listitem');
      const cats = page.locator('.pos-cats');
      const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
      const cuentas = await box(strip);
      for (const [name, other] of [
        ['the category chips', cats],
        ['the search', search],
      ] as const) {
        if ((await other.count()) === 0 || !(await other.isVisible())) continue;
        const under = await box(other);
        expect(
          overlap(cuentas, under),
          `${stage}: the strip lies over ${name} (strip ${JSON.stringify(cuentas)}, ${name} ${JSON.stringify(under)})`,
        ).toBe(false);
      }
      // Every part is whole inside the screen, side to side, with no sideways scrolling to find it.
      for (let i = 0; i < 3; i += 1) {
        const part = await box(parts.nth(i));
        expect(part.x, `${stage}: part ${i + 1} left`).toBeGreaterThanOrEqual(-1);
        expect(part.x + part.width, `${stage}: part ${i + 1} right`).toBeLessThanOrEqual(
          size.width + 1,
        );
        await expect(parts.nth(i), `${stage}: part ${i + 1} in view`).toBeInViewport({ ratio: 1 });
      }
      await expectNoCutText(strip);
      const pays = page.getByRole('region', { name: 'Cobros de la cuenta' });
      if ((await pays.count()) > 0) {
        expect(overlap(cuentas, await box(pays)), `${stage}: Cuentas over Cobros`).toBe(false);
        await expectNoCutText(pays);
      }
      const pay = await box(cobrar(page));
      expect(pay.y + pay.height, `${stage}: Cobrar is in view`).toBeLessThanOrEqual(size.height);
      // A menu scrolled a little keeps its category chips whole (no row cut in half).
      const pane = page.locator('.pos-order-body .pos-menu');
      const scrolled = await pane.evaluate((el) => {
        el.scrollTop = 70;
        return el.scrollTop > 0;
      });
      if (scrolled && (await cats.isVisible())) {
        const chips = await box(cats);
        const top = (await box(pane)).y;
        if (size.width <= 960) {
          expect(chips.y, `${stage}: chips under the top edge of a scrolled menu`).toBeGreaterThan(
            top - 1,
          );
        }
      }
      await pane.evaluate((el) => {
        el.scrollTop = 0;
      });
    };
    await probe('after the split');

    await openPay(page, cobrar(page));
    const sheet = page.getByRole('dialog', { name: 'Cobrar' });
    await sheet.getByRole('button', { name: /Exacto/ }).click();
    await expect(sheet).toBeHidden();
    await expect(cobrar(page)).toContainText('Parte 2 de 3');
    await page
      .getByRole('dialog', { name: 'Cobrado' })
      .getByRole('button', { name: 'Listo' })
      .click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await shot(page, `1260-${size.name}-after-part`);
    await probe('after a part is paid');
  });
}

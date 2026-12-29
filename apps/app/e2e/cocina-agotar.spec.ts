import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import {
  floorAsAna,
  makeDishes,
  menu,
  OWNER,
  openOwnTable,
  shot,
  ticket,
  unique,
} from './r6-helpers';
import { navigation } from './shell-helpers';
import { addDish } from './ticket-helpers';

/**
 * #1664 (proposed, recommended default "cocina-agota", waiter loop r21): the cook marks a dish
 * agotado from Cocina in 2 taps ("Agotar", the dish) with no manager's PIN, and back in 2 taps
 * ("Agotados", "Hay de nuevo"). A waiter's tablet sees it at its next pull: the menu tile goes grey
 * and an unsent line of an open order wears the red "Agotado" (#1623). A waiter on Cocina has no
 * "Agotar" (no `pos.sold_out`). Every dish is this test's own and is put back at the end.
 */

const made: string[] = [];
const opened: BrowserContext[] = [];

async function isAvailable(page: Page, id: string): Promise<boolean> {
  const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  return ((await answer.json()) as { is_available: boolean }).is_available;
}

/** Another tablet of its own (its own device), as the kitchen's wall screen. */
async function kitchenTablet(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
  });
  opened.push(context);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  return page;
}

const face = (page: Page, name: string) =>
  menu(page).getByRole('button', { name: new RegExp(name) });
const line = (page: Page, name: string) => ticket(page).locator('.pos-tline', { hasText: name });

test.describe('the kitchen marks a dish agotado from Cocina (#1664)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
    }
  });

  test('2 taps, no PIN; the waiter sees it on the menu and the open order; 2 taps back', async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const gringa = unique('Gringa');
    const [id = ''] = await makeDishes(page, [gringa]);
    made.push(id);
    // The waiter: an open order of her own with the dish on it, not sent.
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    await addDish(page, gringa, false);
    await expect(line(page, gringa)).toBeVisible();
    await expect(line(page, gringa).getByTestId('line-sold-out')).toHaveCount(0);

    const cook = await kitchenTablet(browser, baseURL);
    const agotar = cook.getByTestId('cocina-agotar-chip');
    await expect(agotar).toBeVisible();
    let taps = 0;
    await agotar.click();
    taps += 1;
    const pick = cook.getByTestId('cocina-agotar-sheet');
    const dish = pick.getByRole('button', { name: `Agotar ${gringa}` });
    await expect(dish).toBeEnabled();
    await shot(cook, '1664-agotar-sheet');
    await dish.click();
    taps += 1;
    // #1877: the sheet stays open to tick more dishes; one button marks what is ticked.
    await expect(dish).toHaveAttribute('aria-pressed', 'true');
    await cook.getByTestId('cocina-agotar-confirm').click();
    taps += 1;
    expect(taps).toBe(3);
    await expect(cook.getByRole('dialog')).toHaveCount(0);
    await expect(cook.getByTestId('cocina-sold-out-done')).toContainText(
      `${gringa} quedó agotado.`,
    );
    await expect(cook.getByTestId('cocina-agotados-chip')).toBeVisible();
    await shot(cook, '1664-cocina-marked');
    // The server holds it, credited to the cook's PIN session (no manager typed anything).
    await expect.poll(() => isAvailable(cook, id), { timeout: 30_000 }).toBe(false);

    // The waiter's tablet, at its next pull: the line and the tile.
    await expect(line(page, gringa).getByTestId('line-sold-out')).toContainText('Agotado', {
      timeout: 30_000,
    });
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(gringa);
    await expect(face(page, gringa)).toHaveAttribute('aria-disabled', 'true');

    // Back: "Agotados", then "Hay de nuevo".
    await expect(cook.getByTestId('cocina-sold-out-done')).toHaveCount(0, { timeout: 15_000 });
    taps = 0;
    await cook.getByTestId('cocina-agotados-chip').click();
    taps += 1;
    const back = cook.getByTestId('cocina-agotados').getByRole('button', {
      name: `Hay de nuevo: ${gringa}`,
    });
    await expect(back).toBeVisible();
    await shot(cook, '1664-agotados-sheet');
    await back.click();
    taps += 1;
    expect(taps).toBe(2);
    await expect(cook.getByTestId('cocina-sold-out-done')).toContainText(
      `Ya hay ${gringa} de nuevo.`,
    );
    await expect.poll(() => isAvailable(cook, id), { timeout: 30_000 }).toBe(true);
    await expect(face(page, gringa)).not.toHaveAttribute('aria-disabled', 'true', {
      timeout: 30_000,
    });
    await expect(line(page, gringa).getByTestId('line-sold-out')).toHaveCount(0);
  });

  test('a waiter on Cocina has no Agotar: she still asks a manager', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await floorAsAna(page);
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    await expect(page.getByTestId('cocina-agotar-chip')).toHaveCount(0);
  });
});

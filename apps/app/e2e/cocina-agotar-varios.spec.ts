import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { floorAsAna, makeDishes, menu, OWNER, openOwnTable, shot, unique } from './r6-helpers';

/**
 * #1877 (proposed, recommended default "agotar-varios", waiter loop r61): Laura's aguacate runs
 * out. On Cocina, "Agotar" searches an ingredient too (the dish's description names it: no recipe
 * reaches the POS), the sheet stays open so several dishes are ticked, and one button, "Agotar 3
 * platillos", marks them all. Every dish is this test's own, put back and deleted at the end.
 */

const made: string[] = [];
const opened: BrowserContext[] = [];

async function isAvailable(page: Page, id: string): Promise<boolean> {
  const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  return ((await answer.json()) as { is_available: boolean }).is_available;
}

/** Another tablet of its own (its own device): the kitchen's wall screen, Chuy signed in. */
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

/** An ingredient word no other test's dish says, so the search finds only this test's dishes. */
const ingredient = () => `aguacate${Math.random().toString(36).slice(2, 7)}`;

test.describe('Cocina agota varios platillos de una vez (#1877)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
    }
  });

  test('Laura searches the ingredient, ticks 3 dishes, taps once: all 3 read agotado for the waiter', async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const ing = ingredient();
    const names = [unique('Guacamole'), unique('Tostada'), unique('Torta')];
    const ids = await makeDishes(page, names, { description: `Lleva ${ing} y cilantro.` });
    made.push(...ids);
    const other = unique('Sopa');
    const [otherId = ''] = await makeDishes(page, [other], { description: 'Caldo de pollo.' });
    made.push(otherId);

    const label = await floorAsAna(page);
    await openOwnTable(page, label);

    const cook = await kitchenTablet(browser, baseURL);
    await cook.getByTestId('cocina-agotar-chip').click();
    const pick = cook.getByTestId('cocina-agotar-sheet');
    const confirm = cook.getByTestId('cocina-agotar-confirm');
    // Nothing ticked yet: the button says what to do and does nothing.
    await expect(confirm).toBeDisabled();
    await pick.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(ing);
    // The ingredient finds every dish that names it, and only those.
    for (const name of names) {
      await expect(pick.getByRole('button', { name: `Agotar ${name}` })).toBeVisible();
    }
    await expect(pick.getByRole('button', { name: `Agotar ${other}` })).toHaveCount(0);

    // Tick them one by one: the sheet stays open and the button counts.
    await pick.getByRole('button', { name: `Agotar ${names[0]}` }).click();
    await expect(confirm).toHaveText('Agotar 1 platillo');
    await expect(cook.getByRole('dialog')).toBeVisible();
    await pick.getByRole('button', { name: `Agotar ${names[1]}` }).click();
    await pick.getByRole('button', { name: `Agotar ${names[2]}` }).click();
    await expect(confirm).toHaveText('Agotar 3 platillos');
    // What is ticked is listed, so a tick a search now hides is still seen.
    await expect(cook.getByTestId('cocina-pick-chosen')).toHaveText(
      `Elegidos: ${[...names].sort().join(', ')}`,
    );
    await shot(cook, '1877-agotar-varios');
    await confirm.click();

    await expect(cook.getByRole('dialog')).toHaveCount(0);
    await expect(cook.getByTestId('cocina-sold-out-done')).toContainText(
      '3 platillos quedaron agotados.',
    );
    for (const id of ids) {
      await expect.poll(() => isAvailable(cook, id), { timeout: 30_000 }).toBe(false);
    }
    expect(await isAvailable(cook, otherId)).toBe(true);

    // The waiter's tablet, at its next pull: all 3 tiles are grey.
    for (const name of names) {
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await expect(menu(page).getByRole('button', { name: new RegExp(name) })).toHaveAttribute(
        'aria-disabled',
        'true',
        { timeout: 30_000 },
      );
    }
  });

  test('"Deshacer" puts all the dishes of the mark back', async ({ page, browser, baseURL }) => {
    const ing = ingredient();
    const names = [unique('Chilaquiles'), unique('Enchilada')];
    const ids = await makeDishes(page, names, { description: `Con ${ing}.` });
    made.push(...ids);
    const cook = await kitchenTablet(browser, baseURL);
    await cook.getByTestId('cocina-agotar-chip').click();
    const pick = cook.getByTestId('cocina-agotar-sheet');
    await pick.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(ing);
    await pick.getByTestId('cocina-pick-all').click();
    await cook.getByTestId('cocina-agotar-confirm').click();
    await expect(cook.getByTestId('cocina-sold-out-done')).toContainText(
      '2 platillos quedaron agotados.',
    );
    await cook.getByRole('button', { name: 'Deshacer' }).click();
    await expect(cook.getByTestId('cocina-sold-out-done')).toHaveCount(0);
    for (const id of ids) {
      await expect.poll(() => isAvailable(cook, id), { timeout: 30_000 }).toBe(true);
    }
  });

  test('"Elegir los 2" ticks what the search found; a single dish still marks; ticks survive a new search', async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const ing = ingredient();
    const [a, b, c] = [unique('Flauta'), unique('Quesadilla'), unique('Burrito')];
    const ids = await makeDishes(page, [a, b], { description: `Con ${ing}.` });
    const [cId = ''] = await makeDishes(page, [c]);
    made.push(...ids, cId);

    const cook = await kitchenTablet(browser, baseURL);
    await cook.getByTestId('cocina-agotar-chip').click();
    const pick = cook.getByTestId('cocina-agotar-sheet');
    const confirm = cook.getByTestId('cocina-agotar-confirm');
    const search = pick.getByRole('searchbox', { name: 'Buscar en el menú' });
    await search.fill(ing);
    await pick.getByTestId('cocina-pick-all').click();
    await expect(confirm).toHaveText('Agotar 2 platillos');
    await expect(pick.getByTestId('cocina-pick-all')).toHaveText('Quitar los 2');
    // Another search keeps what was ticked and adds one more.
    await search.fill(c);
    await pick.getByRole('button', { name: `Agotar ${c}` }).click();
    await expect(confirm).toHaveText('Agotar 3 platillos');
    // Untick one: back to 2.
    await pick.getByRole('button', { name: `Agotar ${c}` }).click();
    await expect(confirm).toHaveText('Agotar 2 platillos');
    await search.fill(ing);
    await pick.getByRole('button', { name: `Agotar ${a}` }).click();
    await expect(confirm).toHaveText('Agotar 1 platillo');
    await confirm.click();
    await expect(cook.getByTestId('cocina-sold-out-done')).toContainText(`${b} quedó agotado.`);
    await expect.poll(() => isAvailable(cook, ids[1] ?? ''), { timeout: 30_000 }).toBe(false);
    expect(await isAvailable(cook, ids[0] ?? '')).toBe(true);
    expect(await isAvailable(cook, cId)).toBe(true);
  });

  test('an ingredient nobody names says so', async ({ browser, baseURL }) => {
    const cook = await kitchenTablet(browser, baseURL);
    await cook.getByTestId('cocina-agotar-chip').click();
    const typed = `zzz${ingredient()}`;
    await cook
      .getByTestId('cocina-agotar-sheet')
      .getByRole('searchbox', { name: 'Buscar en el menú' })
      .fill(typed);
    await expect(
      cook.getByText(`Ningún platillo ni ingrediente se llama “${typed}”.`),
    ).toBeVisible();
  });
});

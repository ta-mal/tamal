import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, typePin } from './helpers';

/**
 * A manager marks a dish "agotado" from a tablet (#1244, contract section 5.11): a long press on
 * the dish, then a manager's PIN. Every tablet then shows it sold out and cannot add it, "Hay de
 * nuevo" undoes it, and a mark made with no network waits and goes later. The mock is shared and
 * never reset: every dish here has a name of its own and is put back at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 5500 },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

/** Puts the dish back, whatever the test did: the back office's own change is the latest clock. */
async function putBack(page: Page, id: string): Promise<void> {
  await page.request.patch(`/v1/menu/items/${id}`, {
    headers: OWNER,
    data: { is_available: true },
  });
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog');

const opened: BrowserContext[] = [];

/** A tablet of its own, paired, signed in as Ana, on an open order of a table only it has. */
async function tablet(browser: Browser, baseURL: string | undefined, dish: string): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
  });
  opened.push(context);
  const page = await context.newPage();
  const label = await giveOwnTable(page);
  // The order opened here never reaches the shared mock: other specs assume Ana holds no table.
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await search(page, dish);
  return page;
}

async function search(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
}

const face = (page: Page, dish: string) =>
  menu(page).getByRole('button', { name: new RegExp(dish) });

/** The right click (and an Android long press) opens the same sheet as a held finger. */
async function hold(page: Page, dish: string): Promise<void> {
  await face(page, dish).dispatchEvent('contextmenu');
}

/**
 * A finger held on the dish for `ms`: the pointer events of a touch screen (a mouse is not a
 * long press, TM-1346). No click follows, as when the hold already opened the sheet.
 */
async function touchHold(page: Page, dish: string, ms = 700): Promise<void> {
  const target = face(page, dish);
  const box = await target.boundingBox();
  if (box === null) throw new Error('The dish has no box.');
  const init = {
    pointerType: 'touch',
    pointerId: 7,
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  };
  await target.dispatchEvent('pointerdown', init);
  await page.waitForTimeout(ms);
  await target.dispatchEvent('pointerup', { ...init, buttons: 0 });
}

/** The manager chosen when the tablet asks who (several have a PIN), then their PIN. */
async function authorize(page: Page, pin: string): Promise<void> {
  const marisol = sheet(page).getByRole('radio', { name: 'Marisol' });
  if (await marisol.isVisible()) await marisol.click();
  await typePin(page, pin);
}

test.describe('a dish sold out from the tablet (#1244)', () => {
  test.setTimeout(150_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('a manager marks it with a PIN, another tablet cannot add it, and Hay de nuevo undoes it', async ({
    page,
    browser,
    baseURL,
  }) => {
    const name = unique('Sopa');
    const id = await makeDish(page, name);
    try {
      const a = await tablet(browser, baseURL, name);
      const b = await tablet(browser, baseURL, name);
      await expect(face(a, name)).not.toHaveAttribute('aria-disabled', 'true');

      await hold(a, name);
      await expect(sheet(a)).toContainText(`Marcar agotado: ${name}`);
      await authorize(a, '1111');
      await expect(sheet(a)).toHaveCount(0);
      await expect(face(a, name)).toHaveAttribute('aria-disabled', 'true');
      await expect(a.getByTestId('mark-notice')).toHaveText(`${name} quedó agotado.`);

      // The other tablet's next pull carries it; it cannot be added there.
      await expect(face(b, name)).toHaveAttribute('aria-disabled', 'true', { timeout: 60_000 });
      await expect(face(b, name)).toBeDisabled(); // it cannot be tapped, so it cannot be added
      await expect(b.getByText('El pedido está vacío')).toBeVisible();

      // Hay de nuevo.
      await hold(a, name);
      await expect(sheet(a)).toContainText(`Hay de nuevo: ${name}`);
      await authorize(a, '1111');
      await expect(sheet(a)).toHaveCount(0);
      await expect(face(a, name)).not.toHaveAttribute('aria-disabled', 'true');
      await expect(face(b, name)).not.toHaveAttribute('aria-disabled', 'true', {
        timeout: 60_000,
      });
    } finally {
      await putBack(page, id);
    }
  });

  test('a mouse press is never a long press: held a second or right-clicked it opens nothing, and the "⋯" is the mouse way in', async ({
    page,
    browser,
    baseURL,
  }) => {
    const name = unique('Atole');
    const id = await makeDish(page, name);
    try {
      const a = await tablet(browser, baseURL, name);
      // Other tests add and take away dishes of the shared menu: a dish that moved during the
      // press was not the one pressed all along, so only a press where it stayed put counts.
      const where = async () => {
        const now = await face(a, name).boundingBox();
        if (now === null) throw new Error('The dish has no box.');
        return now;
      };
      let box = await where();
      for (let left = 5; ; left -= 1) {
        await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await a.mouse.down();
        await a.waitForTimeout(1_000);
        await a.mouse.up();
        const after = await where();
        const stayed = after.x === box.x && after.y === box.y;
        box = after;
        if (stayed) break;
        expect(left, 'the dish never stayed put for a whole press').toBeGreaterThan(1);
        // What moved under the mouse may have opened its own sheet: not this dish's.
        if ((await sheet(a).count()) > 0) await a.keyboard.press('Escape');
        await expect(sheet(a)).toHaveCount(0);
      }
      // A slow click is a tap: the dish is added, and nothing else opened.
      await expect(a.locator('.pos-tline', { hasText: name })).toBeVisible();
      await expect(sheet(a)).toHaveCount(0);
      await a.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      await a.waitForTimeout(700);
      await expect(sheet(a)).toHaveCount(0);
      // The way for a mouse: the dish card's own "⋯".
      const card = a.locator('.pos-tile', { has: a.locator('.pos-item', { hasText: name }) });
      await card.getByRole('button', { name: 'Marcar agotado' }).click();
      await expect(sheet(a)).toContainText(`Marcar agotado: ${name}`);
    } finally {
      await putBack(page, id);
    }
  });

  test('a mouse released outside the card does not block the keyboard context-menu key on it (#1348)', async ({
    page,
    browser,
    baseURL,
    browserName,
  }) => {
    // Firefox under automation sends no contextmenu event for the key at all (probed on the
    // test's own page), so there is nothing to observe there; the rule no longer reads `button`.
    test.skip(browserName === 'firefox', 'headless Firefox sends no keyboard contextmenu');
    const name = unique('Pozole');
    const id = await makeDish(page, name);
    try {
      const a = await tablet(browser, baseURL, name);
      const box = await face(a, name).boundingBox();
      if (box === null) throw new Error('The dish has no box.');
      // Pressed on the card, dragged out of it and let go outside: the card never sees the release.
      await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await a.mouse.down();
      await a.mouse.move(box.x + box.width / 2, box.y + box.height + 120, { steps: 4 });
      await a.mouse.up();
      await expect(sheet(a)).toHaveCount(0);
      // A person's hand takes longer than the app's grace for a contextmenu that follows a mouse
      // release (150 ms): wait it out, there is nothing on screen to wait for.
      await a.waitForTimeout(500);
      // The keyboard's context-menu key on the focused card is a hold.
      await face(a, name).focus();
      await a.keyboard.press('ContextMenu');
      await expect(sheet(a)).toContainText(`Marcar agotado: ${name}`);
    } finally {
      await putBack(page, id);
    }
  });

  test('a wrong PIN marks nothing and says so; a long press with a finger opens the sheet', async ({
    page,
    browser,
    baseURL,
  }) => {
    const name = unique('Caldo');
    const id = await makeDish(page, name);
    try {
      const a = await tablet(browser, baseURL, name);
      await touchHold(a, name);
      await expect(sheet(a)).toContainText(`Marcar agotado: ${name}`);
      // Holding did not also add the dish.
      await expect(a.getByText('El pedido está vacío')).toBeVisible();
      const marisol = sheet(a).getByRole('radio', { name: 'Marisol' });
      if (await marisol.isVisible()) await marisol.click();
      await typePin(a, '9999');
      await expect(sheet(a)).toContainText('PIN incorrecto');
      await expect(face(a, name)).not.toHaveAttribute('aria-disabled', 'true');
    } finally {
      await putBack(page, id);
    }
  });

  test('with no network the mark shows at once and goes when the tablet is back', async ({
    page,
    browser,
    baseURL,
  }) => {
    const name = unique('Flan');
    const id = await makeDish(page, name);
    try {
      const a = await tablet(browser, baseURL, name);
      const b = await tablet(browser, baseURL, name);
      await a.context().setOffline(true);
      await hold(a, name);
      await authorize(a, '1111');
      await expect(sheet(a)).toHaveCount(0);
      await expect(face(a, name)).toHaveAttribute('aria-disabled', 'true');
      // The other tablet knows nothing yet.
      await a.waitForTimeout(1500);
      await expect(face(b, name)).not.toHaveAttribute('aria-disabled', 'true');
      await a.context().setOffline(false);
      await expect(face(b, name)).toHaveAttribute('aria-disabled', 'true', { timeout: 90_000 });
      await expect(face(a, name)).toHaveAttribute('aria-disabled', 'true');
    } finally {
      await putBack(page, id);
    }
  });
});

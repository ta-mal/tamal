import { expect, type Page, test } from './base';
import { enter, floorDrawn, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { giveUp, OWNER, ownTeam } from './team';

/**
 * TM-2327 (waiter loop r169): a dish not on the menu above the location's limit ($300.00) asks a
 * manager's PIN in its sheet. On the 1024x768 tablet the pad opened below the fold: "0" and
 * "Borrar" sat under the footer's "Pedir PIN de gerente", so a manager's tap on 0 pressed the
 * footer. Now the pad is in view when it opens and the footer button is gone while it is open.
 *
 * Each size has its own table and its own manager (in the test's own `X-Mock-Scope`, given up at
 * the end) whose PIN has a 0. The tablet's copy of the staff list keeps her as its only manager,
 * so nobody has to be picked. Sales stay on the tablet. Every key is checked with
 * `elementFromPoint` before any tap, and the keys are tapped with the mouse at their centre, so
 * nothing scrolls them into view for the test.
 */

const SIZES = [
  { name: '1024x768', width: 1024, height: 768 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '390x844', width: 390, height: 844 },
] as const;

// A test PIN of this test's own person, never a demo one; the 0 is the key that was covered.
const PIN = '1050';
const suffix = () => Math.random().toString(36).slice(2, 7);
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const KEY = 'dialog[open] .pos-void-pad .pin-key';

async function managerOfOwn(page: Page, scope: Record<string, string>, name: string) {
  const places = await page.request.get('/v1/locations', { headers: OWNER });
  const [here] = ((await places.json()) as { items: { id: string }[] }).items;
  if (here === undefined) throw new Error('The demo has no location.');
  const made = await page.request.post('/v1/staff', {
    headers: { ...OWNER, ...scope },
    data: { display_name: name, role: 'manager', location_ids: [here.id], pin: PIN },
  });
  expect(made.status()).toBe(201);
  return ((await made.json()) as { id: string }).id;
}

/** The tablet's copy of the staff list keeps `keep` as the only one who may allow a price. */
async function onlyApprover(page: Page, keep: string): Promise<void> {
  await page.addInitScript((own: string) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
        return response;
      }
      if (!response.ok) return response;
      const body = (await response.clone().json()) as {
        staff: { id: string; permissions: string[] }[];
      };
      body.staff = body.staff.filter(
        (p) => p.id === own || !p.permissions.includes('pos.discount'),
      );
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, keep);
}

/** The pad's keys whose centre, or the strip just above their bottom edge, is not the key. */
function hiddenKeys(page: Page): Promise<string[]> {
  return page.evaluate((selector) => {
    const keys = [...document.querySelectorAll<HTMLElement>(selector)];
    if (keys.length !== 11) return [`${String(keys.length)} keys`];
    const mine = (key: HTMLElement, x: number, y: number) => {
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
      const hit = document.elementFromPoint(x, y);
      return hit !== null && key.contains(hit);
    };
    return keys
      .filter((key) => {
        const r = key.getBoundingClientRect();
        const x = r.left + r.width / 2;
        return !mine(key, x, r.top + r.height / 2) || !mine(key, x, r.bottom - 4);
      })
      .map((key) => key.textContent.trim());
  }, KEY);
}

/** A tap at the key's centre, where a finger lands: no scrolling first. */
async function tapKey(page: Page, label: string): Promise<void> {
  const key = page.locator(KEY, { hasText: new RegExp(`^${label}$`) });
  await expect(key).toBeEnabled();
  const box = await key.boundingBox();
  if (box === null) throw new Error(`The key ${label} is not drawn.`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test.describe('the manager PIN of a dish not on the menu (TM-2327)', () => {
  for (const size of SIZES) {
    test(`${size.name}: every key is in reach and a PIN with a 0 goes through in 6 taps`, async ({
      page,
      context,
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: size.width, height: size.height });
      const scope = await ownTeam(context);
      const me = await managerOfOwn(page, scope, `Rocío ${suffix()}`);
      try {
        await onlyApprover(page, me);
        const label = await giveOwnTable(page);
        await keepSalesOnTablet(page);
        await pairByLink(page);
        await enter(page, 'Beto', '2222');
        await floorDrawn(page);
        await tile(page, label).click();
        const dish = `sopes de chorizo ${suffix()}`;
        const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
        await search.fill(dish);
        const offer = menu(page).getByRole('button', { name: `Agregar «${dish}» fuera de menú` });
        await expect(offer).toBeVisible();

        // Every tap from here on: the offer, the footer and the four digits.
        await page.evaluate(() => {
          const w = window as unknown as { taps: number };
          w.taps = 0;
          document.addEventListener('click', () => (w.taps += 1), true);
        });
        const taps = () => page.evaluate(() => (window as unknown as { taps: number }).taps);

        await offer.click();
        const sheet = page.getByRole('dialog');
        const price = sheet.getByLabel('Precio', { exact: true });
        await expect(price).toBeFocused();
        await price.fill('350');
        const footer = sheet.getByTestId('off-menu-add');
        await expect(footer).toHaveText('Pedir PIN de gerente');
        await footer.click();

        // The pad, settled and ready: nobody to pick, the footer button gone, every key reachable.
        await expect(sheet).toContainText(
          'Pide a un gerente que escriba su PIN para autorizar este precio.',
        );
        await expect.poll(() => hiddenKeys(page)).toEqual([]);
        await expect(footer).toHaveCount(0);

        for (const digit of PIN) await tapKey(page, digit);
        await expect(sheet).toHaveCount(0);
        const line = page.locator('.pos-tline').filter({ hasText: dish });
        await expect(line).toHaveCount(1);
        await expect(line).toContainText('$350.00');
        expect(await taps()).toBe(6);
      } finally {
        await giveUp(page, scope, me);
      }
    });
  }
});

test.describe('the same pad in the dish sheet (TM-2327)', () => {
  test('1024x768: an open price under the floor opens the pad in reach, with no save button', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const scope = await ownTeam(context);
    const me = await managerOfOwn(page, scope, `Rocío ${suffix()}`);
    try {
      const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
      const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
      if (first === undefined) throw new Error('The demo menu has no categories.');
      const fish = `Robalo ${suffix()}`;
      const made = await page.request.post('/v1/menu/items', {
        headers: OWNER,
        data: { name: fish, category_id: first.id, price: 9000, modifier_group_ids: [] },
      });
      expect(made.ok()).toBe(true);
      const { id } = (await made.json()) as { id: string };
      const marked = await page.request.patch(`/v1/menu/items/${id}`, {
        headers: OWNER,
        data: { open_price: true, min_price: 15000 },
      });
      expect(marked.ok()).toBe(true);

      await onlyApprover(page, me);
      const label = await giveOwnTable(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await floorDrawn(page);
      await tile(page, label).click();
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(fish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(fish) }));

      const sheet = page.getByRole('dialog');
      await sheet.getByLabel('Precio', { exact: true }).fill('100');
      const save = sheet.getByRole('button', { name: 'Pedir PIN de gerente' });
      await save.click();
      await expect(sheet).toContainText(
        'Pide a un gerente que escriba su PIN para autorizar este precio.',
      );
      await expect.poll(() => hiddenKeys(page)).toEqual([]);
      await expect(save).toHaveCount(0);

      for (const digit of PIN) await tapKey(page, digit);
      await expect(sheet).toHaveCount(0);
      await expect(page.locator('.pos-tline').filter({ hasText: fish })).toContainText('$100.00');
    } finally {
      await giveUp(page, scope, me);
    }
  });
});

import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1618 part 1: in Dividir cuenta the chosen radio chip lights up like every other selected chip
 * (the mode chips and the per-dish "Cuenta N" chips). The chips are `role="radio"` with
 * `aria-checked`; the only chip style used to be written for `aria-pressed`, so a chosen chip
 * looked exactly like an unchosen one. The mock is shared and never reset: every dish has a name
 * no other run uses and the test sells on a table of its own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

const background = (chip: Locator) =>
  chip.evaluate((node) => getComputedStyle(node).backgroundColor);

/** Lit means the same background as a chip that is pressed elsewhere in the app (the primary green). */
async function expectLit(chip: Locator, lit: boolean): Promise<void> {
  const primary = await chip.page().evaluate(() => {
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--primary)';
    document.body.append(probe);
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  });
  const now = await background(chip);
  if (lit) expect(now).toBe(primary);
  else expect(now).not.toBe(primary);
}

test.describe('the chosen split chip lights up (#1618)', () => {
  test('mode chips and the per-dish check chips show the choice', async ({ page }) => {
    const tacos = unique('Tacos');
    const jarra = unique('Jarra');
    const label = await giveOwnTable(page);
    await makeDish(page, tacos, 9000);
    await makeDish(page, jarra, 14000);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await table(page, label).click();
    for (const name of [tacos, jarra]) {
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    }

    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
    const equal = sheet.getByRole('radio', { name: 'En partes iguales' });
    const byDish = sheet.getByRole('radio', { name: 'Por platillo' });

    await expect(equal).toHaveAttribute('aria-checked', 'true');
    await expectLit(equal, true);
    await expectLit(byDish, false);

    await byDish.click();
    await expect(byDish).toHaveAttribute('aria-checked', 'true');
    await expectLit(byDish, true);
    await expectLit(equal, false);

    const jarraChecks = sheet.getByRole('radiogroup', {
      name: new RegExp(`Cuenta de .*${jarra}`),
    });
    const one = jarraChecks.getByRole('radio', { name: 'Cuenta 1' });
    const two = jarraChecks.getByRole('radio', { name: 'Cuenta 2' });
    await expect(one).toHaveAttribute('aria-checked', 'true');
    await expectLit(one, true);
    await expectLit(two, false);

    await two.click();
    await expect(two).toHaveAttribute('aria-checked', 'true');
    await expectLit(two, true);
    await expectLit(one, false);
  });
});

import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1618 part 2: in Dividir cuenta > Por platillo a dish can be shared by two checks in equal
 * parts, in two taps: "Compartir" on its row, then the other check. Each check pays its part,
 * the first by number taking the leftover centavo ($90.01 is $45.01 and $45.00). The mock is
 * shared and never reset: every dish has a name no other run uses (the menu reporter archives
 * them) and the test sells on a table of its own.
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
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });

test.describe('a dish shared by two checks (#1618)', () => {
  test('"Compartir" and the other check: 2 taps, and each check pays its half', async ({
    page,
  }) => {
    const tacos = unique('Tacos');
    const botana = unique('Botana');
    const label = await giveOwnTable(page);
    await makeDish(page, tacos, 9000);
    await makeDish(page, botana, 9001);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await table(page, label).click();
    for (const name of [tacos, botana]) {
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    }
    await expect(page.getByTestId('order-total')).toHaveText('$180.01');

    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
    await sheet.getByRole('radio', { name: 'Por platillo' }).click();
    // Both dishes start on check 1: check 2 has nothing yet.
    await expect(sheet).toContainText('La cuenta 2 no tiene ningún platillo.');

    let taps = 0;
    const tap = async (target: Locator): Promise<void> => {
      taps += 1;
      await target.click();
    };
    const share = sheet.getByRole('button', { name: `Compartir ${botana}` });
    await expect(share).toHaveAttribute('aria-pressed', 'false');
    await tap(share);
    await expect(share).toHaveAttribute('aria-pressed', 'true');
    // Only one check is lit: the sheet asks for another and Dividir waits.
    await expect(sheet).toContainText('Toca otra cuenta para compartir el platillo.');
    await expect(sheet.getByRole('button', { name: 'Dividir', exact: true })).toBeDisabled();

    const sharing = sheet.getByRole('group', { name: `Cuentas que comparten ${botana}` });
    await expect(sharing.getByRole('button', { name: 'Cuenta 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await tap(sharing.getByRole('button', { name: 'Cuenta 2' }));
    await expect(sharing.getByRole('button', { name: 'Cuenta 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(taps).toBe(2);

    await expect(sheet).toContainText('½ en cada cuenta');
    await expect(sheet.getByRole('list', { name: 'Cuentas' }).getByRole('listitem')).toHaveText([
      /Cuenta 1\s*\$135\.01/,
      /Cuenta 2\s*\$45\.00/,
    ]);
    await sheet.getByRole('button', { name: 'Dividir', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(checks(page).getByRole('listitem')).toHaveText([
      /Cuenta 1 de 2 · \$135\.01 · Por cobrar/,
      /Cuenta 2 de 2 · \$45\.00 · Por cobrar/,
    ]);
    // The order's total is unchanged: the halves add up to the dish.
    await expect(page.getByTestId('order-total')).toHaveText('$180.01');
  });
});

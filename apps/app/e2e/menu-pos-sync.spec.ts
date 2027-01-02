import { expect, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openOrder, pairByLink } from './helpers';
import { createDish, openDish, openMenu, said } from './menu-helpers';
import {
  floorAsAna,
  makeDishes,
  menu as tabletMenu,
  OWNER,
  openOwnTable,
  tapFace,
  ticket,
} from './r6-helpers';

/**
 * #158, "a new item appears on a paired POS after the next sync": a dish made in the manager's
 * menu editor shows up on a tablet that was already paired and open, with no restart. Two
 * browser contexts, so the tablet's local database and the manager's session stay apart. The
 * dish name is unique per run: the mock is shared by every browser's tests.
 */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

test('a dish made in the menu editor reaches an open tablet on its next sync', async ({
  page,
  browser,
  baseURL,
}) => {
  const name = unique('Torta de sync');
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  // The tiles only: an empty search also offers "Agregar «…» fuera de menú" (#1930).
  const dish = menu.locator('.pos-items').getByRole('button', { name: new RegExp(name) });
  await expect(dish).toHaveCount(0);

  const manager = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1180, height: 820 },
  });
  try {
    const mp = await manager.newPage();
    await openMenu(mp);
    await createDish(mp, name, '64.00');
  } finally {
    await manager.close();
  }

  // The tablet pulls every few seconds: no reload, no new pairing.
  await expect(dish).toBeVisible({ timeout: 30_000 });
  await expect(dish).toContainText('$64.00');
});

test('a change in the panel reaches an open tablet, and an archived dish keeps its line in the order (C5)', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const name = unique('Huarache');
  const [id = ''] = await makeDishes(page, [name]);
  // What each pull told the tablet about this dish, the newest last.
  const told: Record<string, unknown>[] = [];
  page.on('response', (answer) => {
    if (!answer.url().includes('/v1/pos/sync/pull')) return;
    void answer
      .text()
      .then((text) => {
        const find = (value: unknown): void => {
          if (typeof value !== 'object' || value === null) return;
          if ('id' in value && value.id === id && 'price' in value) {
            told.push(value);
          }
          Object.values(value).forEach(find);
        };
        find(JSON.parse(text));
      })
      .catch(() => undefined);
  });
  const label = await floorAsAna(page);
  await openOwnTable(page, label);
  await tapFace(page, name);
  // The tiles only: a search with no tile left also offers "Agregar «…» fuera de menú" (#1930).
  const face = tabletMenu(page)
    .locator('.pos-items')
    .getByRole('button', {
      name: new RegExp(name),
    });
  await expect(face).toContainText('$45.00');

  const manager = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1180, height: 820 },
  });
  try {
    const mp = await manager.newPage();
    await openMenu(mp);
    await openDish(mp, name);
    await mp.getByLabel('Precio con IVA').fill('52.50');
    await mp.getByLabel('IVA', { exact: true }).selectOption('0.08');
    const station = await mp
      .getByLabel('Estación')
      .selectOption({ label: 'Cocina' })
      .then(([value]) => value);
    await mp.getByRole('button', { name: 'Marcar como agotado' }).click();
    await mp.getByRole('button', { name: 'Guardar cambios' }).click();
    await said(mp, `“${name}” se guardó.`);
    await expect(face).toContainText('Agotado', { timeout: 30_000 });
    await expect
      .poll(() => told.at(-1))
      .toMatchObject({ price: 5250, tax_rate: '0.08', station_id: station, is_available: false });

    await openDish(mp, name);
    await mp.getByRole('button', { name: 'Archivar' }).click();
    await mp.getByRole('button', { name: 'Sí, archivar' }).click();
    await said(mp, `“${name}” se archivó.`);
  } finally {
    await manager.close();
  }
  await expect(face).toHaveCount(0, { timeout: 30_000 });
  await openOrder(page);
  await expect(ticket(page)).toContainText(name);
  // DECISION (proposed, recommended default, TM-2129): the line is unsent, so it took the
  // panel's $52.50 when the tablet pulled the new price, before the archive; archiving keeps
  // the line as it then was (C5 promises the line, not the price it was rung at).
  await expect(ticket(page)).toContainText('$52.50');
  await expect(ticket(page)).not.toContainText('$45.00');
  const kept = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  expect(((await kept.json()) as { is_active: boolean }).is_active).toBe(false);
});

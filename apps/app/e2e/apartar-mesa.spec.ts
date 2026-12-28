import { expect, type Page, test } from './base';
import { enter, leaveOrder, pairByLink } from './helpers';
import { tile } from './two-tablets';

/**
 * #1923 (proposed, "apartar-mesa", design 08 sections 3 and 5.1): a manager holds a free table
 * for a guest from its "⋯" (3 taps: the "⋯", Apartar, the hour), every tablet shows it, and a
 * waiter who taps it is asked before seating and is never offered "Fuera de servicio".
 *
 * The mock has no table "7": the Terraza's T2 and T3 are the demo tables the tablets' specs touch
 * least (`table-qr.spec.ts` takes T2 in Chromium and T3 in Firefox), so this one takes the other.
 * Its tests run one after the other on that table, and each takes its hold off at the end, also
 * when it fails.
 */
test.describe.configure({ mode: 'serial' });

const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';

interface ServerTable {
  id: string;
  hold?: { held: boolean; held_for: string | null; name: string | null } | null;
}

/** The table as the server holds it, read the way a tablet reads changes. */
async function serverTable(page: Page, tableId: string): Promise<ServerTable | null> {
  let found: ServerTable | null = null;
  let cursor = '0';
  for (let pages = 0; pages < 1000; pages += 1) {
    const answer = await page.request.get(
      `/v1/pos/sync/pull?location_id=${LOCATION}&cursor=${cursor}&limit=500`,
    );
    const body = (await answer.json()) as {
      changes: { tables?: { upserts?: ServerTable[] } };
      cursor: string;
      has_more: boolean;
    };
    for (const each of body.changes.tables?.upserts ?? []) if (each.id === tableId) found = each;
    if (!body.has_more) return found;
    cursor = body.cursor;
  }
  throw new Error('The mock never ended its pages.');
}

const wrap = (page: Page, label: string) =>
  page.locator('.pos-table-wrap', { has: tile(page, label) });
const sheet = (page: Page, label: string) => page.getByRole('dialog', { name: `Mesa ${label}` });
const labelOf = (browserName: string) => (browserName === 'firefox' ? 'T2' : 'T3');

/** Marisol (manager) holds the table: the "⋯", Apartar, the first hour. Gives the hour. */
async function hold(page: Page, label: string, name: string): Promise<string> {
  await wrap(page, label).getByTestId('table-more').click();
  const rows = sheet(page, label);
  // The manager is offered both rows.
  await expect(rows.locator('[data-action="service"]')).toHaveText('Fuera de servicio');
  await rows.locator('[data-action="hold"]').click();
  await rows.getByTestId('hold-name').fill(name);
  const first = rows.getByTestId('hold-time').first();
  const hour = (await first.textContent()) ?? '';
  expect(hour).toMatch(/^\d\d:\d\d$/);
  await first.click();
  await expect(sheet(page, label)).toHaveCount(0);
  return hour;
}

/** Takes the hold off from the "⋯" and waits for the server to say so. A table not held: nothing. */
async function release(page: Page, label: string, tableId: string): Promise<void> {
  if (page.isClosed() || tableId === '') return;
  const more = wrap(page, label).getByTestId('table-more');
  if (!(await more.isVisible())) return;
  await more.click();
  const clear = sheet(page, label).locator('[data-action="clear-hold"]');
  if (!(await clear.isVisible())) {
    await sheet(page, label).getByRole('button', { name: 'Cerrar' }).click();
    return;
  }
  await clear.click();
  await expect
    .poll(async () => (await serverTable(page, tableId))?.hold?.held, { timeout: 30_000 })
    .toBe(false);
}

test.describe('Apartar una mesa (#1923)', () => {
  test('Marisol holds a table in 3 taps; Ana is asked before she seats it and has no "Fuera de servicio"', async ({
    page,
    browser,
    baseURL,
    browserName,
  }) => {
    const label = labelOf(browserName);
    const other = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
    });
    const anaPage = await other.newPage();
    let tableId = '';
    try {
      await pairByLink(page);
      await enter(page, 'Marisol', '1111');
      const mine = tile(page, label);
      await expect(mine).toBeVisible();
      tableId = (await mine.getAttribute('data-table-id')) ?? '';

      const hour = await hold(page, label, 'García');
      await expect(mine).toContainText('Apartada');
      await expect(mine).toContainText(`${hour} · García`);

      // The server holds it, then another tablet shows it.
      await expect
        .poll(async () => (await serverTable(page, tableId))?.hold, { timeout: 30_000 })
        .toMatchObject({ held: true, held_for: hour, name: 'García' });
      await pairByLink(anaPage);
      await enter(anaPage, 'Ana', '3333');
      const hers = tile(anaPage, label);
      await expect(hers).toContainText('Apartada');
      await expect(hers).toContainText(`${hour} · García`);

      // Ana (waiter) taps it: she is asked, and Cancelar leaves it held.
      await hers.click();
      await expect(anaPage.getByTestId('seat-ask')).toHaveText(
        `Mesa ${label} está apartada para las ${hour} (García). ¿Sentar aquí de todos modos?`,
      );
      await anaPage.getByTestId('seat-cancel').click();
      await expect(anaPage.getByTestId('seat-ask')).toHaveCount(0);
      await expect(hers).toContainText('Apartada');

      // Her "⋯" on it offers Quitar apartado (she sells) and never Fuera de servicio.
      await wrap(anaPage, label).getByTestId('table-more').click();
      const hersRows = sheet(anaPage, label);
      await expect(hersRows.locator('[data-action="clear-hold"]')).toHaveText('Quitar apartado');
      await expect(hersRows.getByText('Fuera de servicio')).toHaveCount(0);
      await hersRows.getByRole('button', { name: 'Cerrar' }).click();

      // ... and on a free table with no hold: Apartar, still no Fuera de servicio.
      await wrap(anaPage, 'T1').getByTestId('table-more').click();
      await expect(sheet(anaPage, 'T1').locator('[data-action="hold"]')).toBeVisible();
      await expect(sheet(anaPage, 'T1').locator('[data-action="service"]')).toHaveCount(0);
      await sheet(anaPage, 'T1').getByRole('button', { name: 'Cerrar' }).click();
    } finally {
      // The mock is shared and never reset: take the hold off whatever happened.
      await release(page, label, tableId);
      await other.close();
    }
  });

  test('"Sentar" takes the hold off and opens the table', async ({ page, browserName }) => {
    const label = labelOf(browserName);
    let tableId = '';
    try {
      await pairByLink(page);
      await enter(page, 'Marisol', '1111');
      const mine = tile(page, label);
      await expect(mine).toBeVisible();
      tableId = (await mine.getAttribute('data-table-id')) ?? '';
      await hold(page, label, 'Ruiz');
      await expect(mine).toContainText('Apartada');

      await mine.click();
      await expect(page.getByTestId('seat-ask')).toContainText('¿Sentar aquí de todos modos?');
      await page.getByTestId('seat-anyway').click();
      // The table opens as any free table does ...
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
      await leaveOrder(page);
      // ... and the hold is gone, here and on the server.
      await expect(mine).not.toContainText('Apartada');
      await expect
        .poll(async () => (await serverTable(page, tableId))?.hold?.held, { timeout: 30_000 })
        .toBe(false);
    } finally {
      await release(page, label, tableId);
    }
  });
});

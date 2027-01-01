import { expect, type Page, test } from './base';
import { enter, lockTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"), against the mock
 * API: after a handover and a third drawer opened, the first corte is still 2 taps from Caja
 * ("Ver cortes anteriores", its row) and reprints through the tablet's printer. A cashier's list
 * holds only her own shifts. This tablet's shifts reach the shared mock (the list is the
 * server's), so each float is the test's own and the last drawer is closed at the end.
 */

/** What the native shell does: records the text of each corte it prints. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { cortes: string[]; tamalPrinter: unknown };
    w.cortes = [];
    w.tamalPrinter = {
      print: (job: { document?: string; ticket: unknown }) => {
        if (job.document === 'report') w.cortes.push(JSON.stringify(job.ticket));
        return Promise.resolve({ ok: true });
      },
    };
  });
}
const cortes = (page: Page) =>
  page.evaluate(() => (window as unknown as { cortes: string[] }).cortes);

/** A float of this test's own, between $600.00 and $999.99, as typed and as shown. */
function aFloat(): { typed: string; shown: string } {
  const cents = 60000 + Math.floor(Math.random() * 40000);
  const typed = (cents / 100).toFixed(2);
  return { typed, shown: `$${typed}` };
}

async function openShift(page: Page, float: string): Promise<void> {
  await page.getByLabel('Fondo de caja').fill(float);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
}

/** Counts one $500.00 bill, then waits until the server holds the close (the recount opens). */
async function closeShift(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  await count.getByLabel('Cuántos $500.00').fill('1');
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  await expect(page.getByTestId('result-counted')).toHaveText('$500.00');
  await expect(page.getByRole('button', { name: 'Volver a contar el cajón' })).toBeEnabled({
    timeout: 40_000,
  });
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
}

async function toCaja(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
}

const rowOf = (page: Page, float: string) =>
  page.getByTestId('cash-past-row').filter({ hasText: `Debía haber ${float}` });

test.describe('Cortes anteriores (#2000)', () => {
  test('after a handover and a third drawer, the first corte is 2 taps from Caja and reprints', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const first = aFloat();
    const second = aFloat();
    await plugPrinter(page);
    await pairByLink(page);

    // Marisol's shift, closed; then the handover: Beto's shift, closed; then Beto opens a third.
    await enter(page, 'Marisol', '1111');
    await toCaja(page);
    await openShift(page, first.typed);
    await closeShift(page);
    await lockTablet(page);
    await enter(page, 'Beto', '2222');
    await toCaja(page);
    await openShift(page, second.typed);
    await closeShift(page);
    await openShift(page, '500');

    // A cashier's list holds only her own shifts: Beto sees his, never Marisol's.
    await page.getByRole('button', { name: 'Ver cortes anteriores' }).click();
    await expect(rowOf(page, second.shown)).toHaveCount(1);
    await expect(rowOf(page, first.shown)).toHaveCount(0);
    await page.getByRole('button', { name: 'Volver a Caja' }).click();
    await lockTablet(page);

    // Next morning: Marisol, with Beto's drawer open, reaches her corte in 2 taps.
    await enter(page, 'Marisol', '1111');
    await toCaja(page);
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await page.getByRole('button', { name: 'Ver cortes anteriores' }).click(); // tap 1
    await expect(rowOf(page, second.shown)).toHaveCount(1);
    const mine = rowOf(page, first.shown);
    await expect(mine).toContainText('Marisol');
    await expect(mine).toContainText('Contó $500.00');
    await mine.click(); // tap 2
    await expect(page.getByRole('heading', { name: 'Corte de Marisol' })).toBeVisible();
    await expect(page.getByTestId('past-expected')).toHaveText(first.shown);
    await expect(page.getByTestId('past-counted')).toHaveText('$500.00');
    await expect(page.getByTestId('past-ticket')).toContainText('Marisol');

    expect(await cortes(page)).toEqual([]);
    await page.getByRole('button', { name: 'Reimprimir corte' }).click();
    await expect(page.getByText('El corte salió.')).toBeVisible();
    await expect.poll(async () => (await cortes(page)).length).toBe(1);
    expect((await cortes(page))[0]).toContain(first.typed);
    expect((await cortes(page))[0]).toContain('"copy":true'); // REIMPRESIÓN, never a 2nd original

    // Back to Caja; the third drawer is closed so no open shift stays on the shared mock.
    await page.getByRole('button', { name: 'Volver a la lista' }).click();
    await page.getByRole('button', { name: 'Volver a Caja' }).click();
    await closeShift(page);
  });
});

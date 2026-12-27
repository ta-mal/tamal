import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, lockTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1770 (proposed, recommended default "caja-de-ayer"; waiter loop r38): a drawer left open from
 * an earlier business day says so on Caja, with its day, and "Cerrar caja" opens the count. The
 * day is the corte's (the location's cutoff) on the server's clock, never the tablet's. Beto is
 * the cashier (PIN 2222), Marisol the manager (PIN 1111). Each test pairs a tablet of its own and
 * opens its own drawer; the shared mock never resets and nothing here changes shared data.
 */

const HOUR = 3_600_000;
const DAY = String.raw`(lun|mar|mié|jue|vie|sáb|dom) \d{1,2} (ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)`;

/** Beto signs in; `before` runs then (a clock moved), and he opens a $500.00 drawer. */
async function openShift(page: Page, before?: () => Promise<void>): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
  await before?.();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await page.getByLabel('Fondo de caja').fill('500');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
}

test.describe('Caja tells a drawer of an earlier business day (#1770)', () => {
  test("yesterday's drawer warns cashier and manager, with its day; Cerrar caja opens the count", async ({
    page,
  }) => {
    // Once Beto is in, the tablet's clock goes 30 hours behind the server's: on its own clock the
    // drawer he opens now is today's. The server's answers (`server_time`) put it a day or two
    // back. (A PIN typed on a clock that far behind is refused, so he signs in first.)
    await openShift(page, () => page.clock.install({ time: new Date(Date.now() - 30 * HOUR) }));

    // Beto, the cashier: the warning and the date, never an amount (the blind count, #1666)
    const stale = page.getByTestId('cash-stale');
    const warning = new RegExp(
      String.raw`^Esta caja se abrió (ayer|hace 2 días) \(${DAY}, \d{1,2}:\d{2}.*\)\. Ciérrala antes de empezar el día\.$`,
    );
    // two agreeing pulls (5 s apart) move the tablet onto the server's clock
    await expect(stale.locator('p')).toHaveText(warning, { timeout: 30_000 });
    await expect(page.getByTestId('cash-opened')).toHaveText(
      new RegExp(String.raw`^Abrió Beto el ${DAY} a las \d{1,2}:\d{2}`),
    );
    const caja = page.locator('.cash');
    await expect(caja).not.toContainText('$500.00');
    await expect(caja).not.toContainText('Fondo inicial');

    // Marisol, the manager, on a tablet whose clock is right again: the float, the day, the warning
    await page.clock.setSystemTime(new Date());
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await expect(page.getByTestId('cash-opened')).toHaveText(
      new RegExp(String.raw`^Fondo inicial \$500\.00 · abrió Beto el ${DAY}, \d{1,2}:\d{2}`),
    );
    await expect(stale.locator('p')).toHaveText(warning);

    // "Cerrar caja" goes into the close: the same count as "Cerrar turno"
    const close = stale.getByRole('button', { name: 'Cerrar caja' });
    await expect(close).toBeEnabled();
    await close.click();
    await expect(page.getByRole('dialog', { name: 'Contar el cajón' })).toBeVisible();
    await expect(stale).toHaveCount(0);
  });

  test("today's drawer has no warning and no date", async ({ page }) => {
    await openShift(page);
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    const opened = page.getByTestId('cash-opened');
    await expect(opened).toHaveText(/^Fondo inicial \$500\.00 · abrió Beto \d{2}:\d{2}/);
    await expect(opened).not.toContainText(' el ');
    await expect(page.getByTestId('cash-stale')).toHaveCount(0);
  });
});

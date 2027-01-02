import { expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { serverClockHeardOnPairing } from './server-clock-follows';
import { navigation } from './shell-helpers';

/**
 * #1776: a tablet whose clock is a day off still hands its drawer and its cash to the server,
 * which stores them and flags them (`clock_skew`), never refuses them; and Caja reads the times on
 * the server's clock, in the location's zone (Mexico City), not the tablet's. The tablet's own
 * zone here is Tokyo, so a time read in it would not match.
 *
 * Why #1774's e2e said "No se pudo sincronizar · 1 sin subir": it kept its sales on the tablet
 * (`keepSalesOnTablet`, a 500 for every push), so that chip was the test's own failure, not the
 * clock's. Each test pairs its own tablet and opens its own drawer; nothing here touches shared
 * data (the shared mock never resets).
 */

const HOUR = 3_600_000;
const ZONE = 'America/Mexico_City';

test.use({ timezoneId: 'Asia/Tokyo' });

interface PushResult {
  entity: string;
  outcome: string;
  flags: string[];
}

/** Every result of every push this page sends, as the server answered. */
function pushResults(page: Page): PushResult[] {
  const results: PushResult[] = [];
  page.on('response', (response) => {
    if (!response.url().endsWith('/v1/pos/sync/push') || !response.ok()) return;
    response.json().then(
      (body: { results: PushResult[] }) => {
        results.push(...body.results);
      },
      () => undefined,
    );
  });
  return results;
}

/** "HH:MM" of the server's now (this machine's real clock), a minute either side, in Mexico City. */
function serverMinutes(): string[] {
  const format = new Intl.DateTimeFormat('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h12',
    timeZone: ZONE,
  });
  return [-60_000, 0, 60_000, 120_000].map((d) => format.format(Date.now() + d).slice(0, 5));
}

for (const hours of [-30, 30]) {
  const way = hours < 0 ? 'behind' : 'ahead';
  test(`a tablet a day ${way}: its drawer and its cash are stored and flagged, read on the server's clock`, async ({
    page,
  }) => {
    const results = pushResults(page);
    await page.clock.install();
    const heard = serverClockHeardOnPairing(page);
    await pairByLink(page);
    // Beto types his PIN on a right clock (a PIN session's token is asked within minutes of the
    // PIN, on the server's clock: #1776's follow-up); then the tablet's clock is a day off.
    // TM-2153: a right clock the tablet has measured, else the jump locks it for a new PIN.
    await heard;
    await enter(page, 'Beto', '2222');
    await page.clock.setSystemTime(new Date(Date.now() + hours * HOUR));
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByLabel('Fondo de caja').fill('500');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await page.getByRole('button', { name: 'Entrada de efectivo' }).click();
    const move = page.getByRole('dialog', { name: 'Entrada de efectivo' });
    await move.getByLabel('Monto').fill('200');
    await move.getByLabel('Motivo').selectOption({ label: 'Cambio' });
    await move.getByRole('button', { name: 'Guardar' }).click();
    const row = page.getByTestId('cash-row');
    await expect(row).toHaveCount(1);

    // Both reach the server: nothing waits on the tablet, nothing is refused
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/sin subir|No se pudo/)).toHaveCount(0);
    // the answers are read as they arrive, and the chip may say "Al día" a moment before the
    // cash-in's push: wait for both answers (skeptic review r1)
    const stored = (entity: string) =>
      results.filter((r) => r.entity === entity && r.outcome !== 'rejected');
    await expect(() => {
      for (const entity of ['shift', 'cash_movement']) {
        expect(
          stored(entity).some((r) => r.flags.includes('clock_skew')),
          `${entity} stored and flagged clock_skew`,
        ).toBe(true);
      }
    }).toPass({ timeout: 30_000 });
    expect(results.filter((r) => r.outcome === 'rejected')).toEqual([]);
    await expect(page.getByText('Al día', { exact: true })).toBeVisible();

    // Caja's row: today's time on the server's clock in Mexico City, no date (two agreeing
    // pulls, 5 s apart, put the tablet on the server's clock)
    const time = row.locator('.cash-time');
    await expect(async () => {
      const text = (await time.textContent()) ?? '';
      expect(serverMinutes()).toContain(text.slice(0, 5));
    }).toPass({ timeout: 30_000 });
    await expect(row.locator('.cash-date')).toHaveCount(0);
  });
}

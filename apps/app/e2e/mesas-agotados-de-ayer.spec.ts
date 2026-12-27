import { expect, type Page, test } from './base';
import { enter, lockTablet, pairByLink } from './helpers';
import { makeDishes, OWNER, shot, unique } from './r6-helpers';
import { navigation } from './shell-helpers';

/**
 * #1740 (proposed, recommended default "agotados-de-ayer", follow-up of #1728): the first time a
 * manager opens Mesas in a business day, one quiet notice says how many "por hoy" dishes came
 * back and which still are agotado, with "Ver agotados" (one tap to Cocina's list). The day is the
 * corte's on the server's clock: the server's answers say it is later (`server_time`), the
 * tablet's own clock stays on today. Chuy is the cook (PIN 4444), Marisol the manager (PIN 1111).
 * Every dish is this test's own, put back and deleted at the end; the tablet is its own.
 */

const HOUR = 3_600_000;
const made: string[] = [];

/** From now on every pull says it is `hours` later (two agreeing pulls move the tablet). */
async function serverMovesOn(page: Page, hours: number): Promise<void> {
  await page.route('**/v1/pos/sync/pull**', async (route) => {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const body = (await response.json()) as { server_time: string };
    body.server_time = new Date(Date.parse(body.server_time) + hours * HOUR).toISOString();
    await route.fulfill({ response, json: body });
  });
}

/** Chuy, on Cocina, marks a dish agotado: "Por hoy" by default, or "Hasta que lo quite". */
async function mark(page: Page, dish: string, kept: boolean): Promise<void> {
  await page.getByTestId('cocina-agotar-chip').click();
  const pick = page.getByTestId('cocina-agotar-sheet');
  if (kept) await pick.getByRole('radio', { name: 'Hasta que lo quite' }).click();
  const button = pick.getByRole('button', { name: `Agotar ${dish}` });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('cocina-sold-out-done')).toContainText(`${dish} quedó agotado.`);
  await expect(page.getByTestId('cocina-sold-out-done')).toHaveCount(0, { timeout: 15_000 });
}

/** What the tablet remembers of the business day it last read (`tamal.soldout-notice`). */
async function remembered(page: Page): Promise<{ day: string; seen: { name: string }[] } | null> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem('tamal.soldout-notice');
    return raw === null ? null : (JSON.parse(raw) as { day: string; seen: { name: string }[] });
  });
}

test.describe('Mesas tells the manager which agotados came back (#1740)', () => {
  test.setTimeout(240_000);
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
    }
  });

  test('the next business day, once: what came back, what stays, one tap to Agotados; the day after, nothing', async ({
    page,
  }) => {
    const flan = unique('Flan');
    const mole = unique('Mole');
    made.push(...(await makeDishes(page, [flan, mole])));
    await page.setViewportSize({ width: 1024, height: 768 });
    await pairByLink(page);

    // The kitchen marks the flan "por hoy" and the mole "hasta que lo quite".
    await enter(page, 'Chuy', '4444');
    await expect(page.getByTestId('cocina')).toBeVisible();
    await expect(page.getByTestId('cocina-agotar-chip')).toBeEnabled();
    await mark(page, flan, false);
    await mark(page, mole, true);

    // The manager opens Mesas on the same business day: nothing to say, the tablet remembers.
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await expect
      .poll(async () => (await remembered(page))?.seen.map((s) => s.name) ?? [], {
        timeout: 30_000,
      })
      .toEqual(expect.arrayContaining([flan, mole]));
    await expect(page.getByTestId('sold-out-notice')).toHaveCount(0);

    // The server says it is 30 hours later: the next business day, whatever the tablet's clock.
    const day = (await remembered(page))?.day ?? '';
    await serverMovesOn(page, 30);
    const notice = page.getByTestId('sold-out-notice');
    await expect(notice).toBeVisible({ timeout: 40_000 });
    await expect(notice).toContainText(
      /Ayer se agotó(aron)? \d+ platillos?; hoy ya (está|están) a la venta\./,
    );
    await expect(notice).toContainText(/siguen? agotados?: .*/);
    await expect(notice).toContainText(mole);
    await expect(notice).not.toContainText(flan);
    expect((await remembered(page))?.day).not.toBe(day);
    await shot(page, '1740-mesas-agotados-de-ayer');

    // One tap: Cocina with the list of what stays agotado.
    await page.getByTestId('sold-out-notice-action').click();
    await expect(page.getByTestId('cocina-agotados')).toBeVisible();
    await expect(page.getByTestId('cocina-agotados')).toContainText(mole);
    await expect(page.getByTestId('cocina-agotados')).not.toContainText(flan);

    // Said once: back on Mesas the same day it is gone.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await expect(page.getByTestId('sold-out-notice')).toHaveCount(0);

    // The business day after: the flan is old news, the mole was never "por hoy": nothing.
    const second = (await remembered(page))?.day ?? '';
    await serverMovesOn(page, 60);
    await expect
      .poll(async () => (await remembered(page))?.day ?? second, { timeout: 40_000 })
      .not.toBe(second);
    await expect(page.getByTestId('sold-out-notice')).toHaveCount(0);
  });
});

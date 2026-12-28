import { expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { makeDishes, OWNER, shot, unique } from './r6-helpers';

/**
 * #1728 (proposed, recommended default "agotado-por-hoy", waiter loop r32): "Agotar un platillo"
 * asks "¿Hasta cuándo?" with "Por hoy" already chosen, so marking a dish is still 2 taps ("Agotar",
 * the dish); "Hasta que lo quite" is one tap more. The server keeps when "Por hoy" ends (the start
 * of the next business day), and the "Agotados" list says who marked each dish, when and for how
 * long. Every dish is this test's own, put back and deleted at the end; the tablet is its own.
 */

const made: string[] = [];

interface Held {
  is_available: boolean;
  sold_out: { since: string | null; ends_at: string | null; by: string | null } | null;
}

async function held(page: Page, id: string): Promise<Held> {
  const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  return (await answer.json()) as Held;
}

/** The kitchen's own tablet (its own device), Chuy signed in, on Cocina. */
async function cocina(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1024, height: 768 });
  await pairByLink(page);
  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-agotar-chip')).toBeEnabled();
}

test.describe('"Por hoy" by default, who and when on Agotados (#1728)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
    }
  });

  test('2 taps mark it "por hoy"; the list says who, when and for how long', async ({ page }) => {
    const flan = unique('Flan');
    const [id = ''] = await makeDishes(page, [flan]);
    made.push(id);
    await cocina(page);

    let taps = 0;
    await page.getByTestId('cocina-agotar-chip').click();
    taps += 1;
    const pick = page.getByTestId('cocina-agotar-sheet');
    await expect(pick.getByRole('radio', { name: 'Por hoy' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(pick.getByRole('radio', { name: 'Hasta que lo quite' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    const dish = pick.getByRole('button', { name: `Agotar ${flan}` });
    await expect(dish).toBeEnabled();
    await shot(page, '1728-agotar-por-hoy');
    await dish.click();
    await page.getByTestId('cocina-agotar-confirm').click();
    taps += 2;
    expect(taps).toBe(3);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('cocina-sold-out-done')).toContainText(`${flan} quedó agotado.`);

    // The server holds it with its end: the start of the next business day.
    await expect
      .poll(async () => (await held(page, id)).is_available, { timeout: 30_000 })
      .toBe(false);
    const out = await held(page, id);
    expect(out.sold_out?.ends_at).not.toBeNull();
    expect(Date.parse(out.sold_out?.ends_at ?? '')).toBeGreaterThan(Date.now());
    expect(Date.parse(out.sold_out?.ends_at ?? '') - Date.now()).toBeLessThanOrEqual(86_400_000);

    await expect(page.getByTestId('cocina-sold-out-done')).toHaveCount(0, { timeout: 15_000 });
    await page.getByTestId('cocina-agotados-chip').click();
    const row = page.getByTestId('cocina-agotados').locator('li', { hasText: flan });
    await expect(row.getByTestId('cocina-agotados-meta')).toHaveText(
      /^Chuy\b.* · \d{2}:\d{2} · por hoy$/,
    );
    await shot(page, '1728-agotados-who-when');
    const back = row.getByRole('button', { name: `Hay de nuevo: ${flan}` });
    await expect(back).toBeEnabled();
    await back.click();
    await expect
      .poll(async () => (await held(page, id)).is_available, { timeout: 30_000 })
      .toBe(true);
  });

  test('"Hasta que lo quite" is one tap more and has no end', async ({ page }) => {
    const mole = unique('Mole');
    const [id = ''] = await makeDishes(page, [mole]);
    made.push(id);
    await cocina(page);

    let taps = 0;
    await page.getByTestId('cocina-agotar-chip').click();
    taps += 1;
    const pick = page.getByTestId('cocina-agotar-sheet');
    const kept = pick.getByRole('radio', { name: 'Hasta que lo quite' });
    await expect(kept).toBeEnabled();
    await kept.click();
    taps += 1;
    await expect(kept).toHaveAttribute('aria-checked', 'true');
    const dish = pick.getByRole('button', { name: `Agotar ${mole}` });
    await expect(dish).toBeEnabled();
    await dish.click();
    await page.getByTestId('cocina-agotar-confirm').click();
    taps += 2;
    expect(taps).toBe(4);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect
      .poll(async () => (await held(page, id)).is_available, { timeout: 30_000 })
      .toBe(false);
    expect((await held(page, id)).sold_out?.ends_at).toBeNull();
    await expect(page.getByTestId('cocina-sold-out-done')).toHaveCount(0, { timeout: 15_000 });
    await page.getByTestId('cocina-agotados-chip').click();
    const row = page.getByTestId('cocina-agotados').locator('li', { hasText: mole });
    await expect(row.getByTestId('cocina-agotados-meta')).toHaveText(
      /^Chuy\b.* · \d{2}:\d{2} · hasta que lo quiten$/,
    );
  });
});

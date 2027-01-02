import type { Locator } from '@playwright/test';
import { type BrowserContext, expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { makeDishes, OWNER, unique } from './r6-helpers';
import { carta } from './menu-helpers';
import { openPlace, signInDemo } from './shell-helpers';

/**
 * #1967 (proposed, recommended default "agotados", waiter loop r88): on a phone (390x844) the
 * owner opens Menú, taps "Agotados (N)" and sees only the dishes that are out, each with who
 * marked it and when ("Agotado por Chuy · 14:32"), and "Volver a disponible" puts one back in one
 * tap. Alertas lists them too. Every dish is this test's own, put back and deleted at the end.
 */

test.use({ viewport: { width: 390, height: 844 } });

const made: string[] = [];
const opened: BrowserContext[] = [];

/** A section of the back office: in the bar, or on a phone under "Más". */
async function openSection(page: Page, name: string): Promise<void> {
  await openPlace(page, name);
}

/** The number in the chip, "Agotados (3)": the test reads it, never assumes the shared mock's. */
async function chipCount(chip: Locator): Promise<number> {
  const text = (await chip.textContent()) ?? '';
  return Number(/\((\d+)\)/.exec(text)?.[1] ?? Number.NaN);
}

async function isAvailable(page: Page, id: string): Promise<boolean> {
  const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  return ((await answer.json()) as { is_available: boolean }).is_available;
}

test.describe('the owner finds what is agotado (#1967)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
    }
  });

  test('"Agotados (N)" lists the two the cook marked, with who and when, and puts one back', async ({
    page,
    browser,
    baseURL,
  }) => {
    const names = [unique('Cerveza'), unique('Flan')];
    const ids = await makeDishes(page, names);
    made.push(...ids);

    // The cook's tablet marks both dishes in one go.
    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
      viewport: { width: 1024, height: 768 },
    });
    opened.push(context);
    const cook = await context.newPage();
    await pairByLink(cook);
    await enter(cook, 'Chuy', '4444');
    await expect(cook.getByTestId('cocina')).toBeVisible();
    await cook.getByTestId('cocina-agotar-chip').click();
    const pick = cook.getByTestId('cocina-agotar-sheet');
    for (const name of names) {
      await pick.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await pick.getByRole('button', { name: `Agotar ${name}` }).click();
    }
    await cook.getByTestId('cocina-agotar-confirm').click();
    for (const id of ids) {
      await expect.poll(() => isAvailable(cook, id), { timeout: 30_000 }).toBe(false);
    }

    // The owner, on a phone: Más > Menú.
    await signInDemo(page, 'dueño');
    await openSection(page, 'Menú');
    const list = carta(page);
    await expect(list).toBeVisible();
    const chip = page.getByRole('button', { name: /^Agotados \(\d+\)$/ });
    // Other specs of the run may mark dishes on the shared mock: the count is read, not assumed.
    await expect.poll(() => chipCount(chip)).toBeGreaterThanOrEqual(2);
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');

    // Only dishes that are out, as many rows as the chip counts, each saying who and when.
    const shown = await chipCount(chip);
    await expect(list.getByRole('listitem')).toHaveCount(shown);
    for (const name of names) {
      const row = list.getByRole('listitem').filter({ hasText: name });
      await expect(row.getByTestId('menu-out-who')).toHaveText(
        /^Agotado por Chuy · (\d{1,2} \p{L}+ )?\d{2}:\d{2}$/u,
      );
    }

    // One tap puts one back: it leaves the list and the count goes down.
    await page.getByRole('button', { name: `Volver a disponible: ${names[0] ?? ''}` }).click();
    await expect(list.getByRole('listitem').filter({ hasText: names[0] ?? '' })).toHaveCount(0);
    await expect.poll(() => chipCount(chip)).toBeLessThan(shown);
    await expect(list.getByRole('listitem').filter({ hasText: names[1] ?? '' })).toHaveCount(1);
    expect(await isAvailable(page, ids[0] ?? '')).toBe(true);
    expect(await isAvailable(page, ids[1] ?? '')).toBe(false);

    // Alertas lists the one still out, with who and when.
    await openSection(page, 'Alertas');
    const out = page.getByTestId('alert-out');
    await expect(out).toContainText('Agotados ahora');
    await expect(out).toContainText(names[1] ?? '');
    // TM-2289: as Cocina's Agotados row says it ("Chuy · 21:04 · por hoy")
    // (its own row: another test's dishes may be out on the shared mock)
    const mine = out.getByRole('listitem').filter({ hasText: names[1] ?? '' });
    await expect(mine.getByTestId('alert-out-meta')).toHaveText(
      /^Chuy · (\d{1,2} \p{L}+ )?\d{2}:\d{2} · (por hoy|hasta que lo quiten)$/u,
    );
  });
});

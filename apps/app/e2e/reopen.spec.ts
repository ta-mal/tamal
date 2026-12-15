import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink, typePin } from './helpers';

/**
 * Reopening a closed check with a manager PIN (#727), against the mock API. Every test sells a
 * takeout order of its own dish (no table is shared with another spec) and keeps what it sells
 * on its own tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/**
 * No word of the element is cut: it and everything in it fits its own box (nothing is clipped by
 * an ellipsis or `overflow: hidden`) and nothing sticks out past its right edge.
 */
async function expectNothingCut(box: Locator): Promise<void> {
  const cut = await box.evaluate((root) => {
    const edge = root.getBoundingClientRect().right;
    const bad: string[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) bad.push('clipped');
      if (el.getBoundingClientRect().right > edge + 1) bad.push('outside');
    }
    return bad;
  });
  expect(cut).toEqual([]);
}

const sheet = (page: Page) => page.getByRole('dialog', { name: /^Reabrir la cuenta / });
const closedChecks = (page: Page) => page.getByTestId('closed-checks');

/** A takeout order of one dish, paid in cash by the cashier (Beto) and closed. Gives the dish. */
async function paidCheck(page: Page, push = false): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Birria');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
  await plugPrinter(page);
  if (!push) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  // The button that opens a new takeout, not a takeout card another test pushed.
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu.getByRole('button', { name: new RegExp(name) }).click();
  await page.getByRole('button', { name: /^Cobrar/ }).click();
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Recibido').fill('300');
  await pay.getByRole('button', { name: 'Cobrar $210.00' }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Recibo impreso.');
  await page.getByRole('button', { name: 'Listo' }).click();
  return name;
}

async function openReopenSheet(page: Page): Promise<void> {
  await closedChecks(page).locator('.pos-card').first().click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reabrir cuenta' }).click();
  await expect(sheet(page)).toBeVisible();
}

test.describe('reopen a closed check (#727)', () => {
  test('a manager reopens it with a PIN and a reason, and the check can be closed again', async ({
    page,
  }) => {
    await paidCheck(page);
    await expect(closedChecks(page)).toContainText('$210.00');
    await openReopenSheet(page);
    // Nothing chosen yet: the keys do nothing.
    await expect(sheet(page).locator('.pin-key').first()).toBeDisabled();
    await sheet(page).getByRole('radio', { name: 'El cliente pidió algo más' }).click();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');

    await expect(sheet(page)).toHaveCount(0);
    const band = page.locator('.pos-reopened');
    await expect(band).toContainText('La cuenta reabierta ya está pagada');
    // The band says who reopened it, who allowed it and why (#174).
    const trail = band.getByTestId('reopen-trail');
    await expect(trail).toContainText('Reabierta por Beto');
    await expect(trail).toContainText('Autorizó Marisol');
    await expect(trail).toContainText('Motivo: El cliente pidió algo más');
    // The band stays inside the strips and Cerrar de nuevo is whole in view, on a 1024x768
    // tablet too, and none of its words is cut (a touch tablet has no tooltip to read them in).
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(band.getByRole('button', { name: 'Cerrar de nuevo' })).toBeInViewport({
      ratio: 1,
    });
    const box = await band.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1024);
    await expectNothingCut(band.locator('.pos-reopen-text'));
    await expect(trail).toBeInViewport({ ratio: 1 });
    // On a phone the sentence wraps and the trail is whole, as on main.
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNothingCut(band.locator('.pos-reopen-text'));
    await expect(page.getByTestId('order-total')).toHaveText('$210.00');
    // No longer in the closed list while it is open.
    await band.getByRole('button', { name: 'Cerrar de nuevo' }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(closedChecks(page)).toContainText('$210.00');
  });

  test('digits typed in the note stay in the note and never reach the PIN pad (#803)', async ({
    page,
  }) => {
    await paidCheck(page);
    await openReopenSheet(page);
    await sheet(page).getByRole('radio', { name: 'Otro motivo' }).click();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    const note = sheet(page).getByLabel('Nota (opcional)');
    await note.click();
    await note.pressSequentially('Mesa 4567');
    await note.press('Backspace');
    await expect(note).toHaveValue('Mesa 456');
    // No PIN digit was typed: the dots are all off and no attempt was made.
    await expect(sheet(page).locator('.pin-dots i.on')).toHaveCount(0);
    await expect(sheet(page)).not.toContainText('PIN incorrecto');
  });

  test('a wrong PIN reopens nothing and says so; the right one still goes through', async ({
    page,
  }) => {
    await paidCheck(page);
    await openReopenSheet(page);
    await sheet(page).getByRole('radio', { name: 'Otro motivo' }).click();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '9999');
    await expect(sheet(page)).toContainText('PIN incorrecto. Te quedan 4 intentos.');
    await expect(page.locator('.pos-reopened')).toHaveCount(0);
    await typePin(page, '1111');
    await expect(page.locator('.pos-reopened')).toBeVisible();
  });

  test('the reopen reaches the server with the manager and a proof, and is not flagged', async ({
    page,
  }) => {
    const name = await paidCheck(page, true);
    await openReopenSheet(page);
    await sheet(page).getByRole('radio', { name: 'Corregir un platillo o una cantidad' }).click();
    await sheet(page).getByLabel('Nota (opcional)').fill('  Faltó quitar la cebolla  ');
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(page.locator('.pos-reopened')).toBeVisible();

    // The sync engine pushes at its next cycle (every 5 s).
    await expect
      .poll(
        async () => {
          const list = await page.request.get('/v1/orders?status=open&limit=200', {
            headers: OWNER,
          });
          const { items } = (await list.json()) as { items: { id: string }[] };
          for (const { id } of items) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const body = (await answer.json()) as {
              flags?: string[];
              reopen_count?: number;
              lines?: { name: string }[];
              events?: {
                kind: string;
                authorized_by?: string | null;
                authorization_proof?: string | null;
                reason_code?: string | null;
                note?: string | null;
              }[];
            };
            if (!(body.lines ?? []).some((l) => l.name === name)) continue;
            const event = (body.events ?? []).find((e) => e.kind === 'reopened');
            if (event === undefined) continue;
            return {
              reopened: body.reopen_count,
              reason: event.reason_code,
              note: event.note,
              allowed: event.authorized_by != null,
              proofLength: event.authorization_proof?.length,
              // The dish made through the API is not in the mock's menu check (unrelated here).
              flags: (body.flags ?? []).filter((f) => f !== 'unknown_menu_item'),
            };
          }
          return null;
        },
        { timeout: 30_000 },
      )
      .toEqual({
        reopened: 1,
        reason: 'fix_order',
        note: 'Faltó quitar la cebolla',
        allowed: true,
        proofLength: 44,
        flags: [],
      });
    // Close it again so no open takeout order stays on the shared mock for other tests.
    await page.locator('.pos-reopened').getByRole('button', { name: 'Cerrar de nuevo' }).click();
    await expect(page.getByTestId('closed-notice')).toBeVisible();
  });

  test('a sheet with nobody waiting never shows the PIN countdown (#761)', async ({ page }) => {
    // A clock that moves on every read, as a busy machine's does between two reads.
    await page.addInitScript(() => {
      const real = Date.now.bind(Date);
      let reads = 0;
      Date.now = () => real() + reads++;
      const w = window as unknown as { pinWaitSeen: boolean };
      w.pinWaitSeen = false;
      new MutationObserver(() => {
        if (document.querySelector('.pin-wait') !== null) w.pinWaitSeen = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await paidCheck(page);
    await openReopenSheet(page);
    await sheet(page).getByRole('radio', { name: 'Otro motivo' }).click();
    await expect(sheet(page).locator('.pin-key').first()).toBeEnabled();
    // Past the 500 ms tick that would have cleared a phantom wait.
    await page.waitForTimeout(1000);
    expect(
      await page.evaluate(() => (window as unknown as { pinWaitSeen: boolean }).pinWaitSeen),
    ).toBe(false);
  });

  test('the reopen sheet has no accessibility violations', async ({ page }) => {
    await paidCheck(page);
    await openReopenSheet(page);
    // The sheet slides and fades in (220 ms) and the manager pad fades (160 ms): axe measured
    // mid-fade reads blended colours (#697389 instead of #757f93), so scan once all are done.
    await expect
      .poll(() => page.evaluate(() => document.getAnimations().length), { message: 'animations' })
      .toBe(0);
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });
});

test.describe('reverse a payment (#803)', () => {
  test('a cashier reverses a cash payment with a manager PIN and a reason, then charges again; it reaches the server unflagged', async ({
    page,
  }) => {
    const name = await paidCheck(page, true);
    await openReopenSheet(page);
    await sheet(page).getByRole('radio', { name: 'Corregir un platillo o una cantidad' }).click();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    const strip = page.getByRole('region', { name: 'Cobros de la cuenta' });
    await expect(strip).toContainText('Efectivo $210.00');

    await strip.getByRole('button', { name: 'Revertir' }).click();
    const reverse = page.getByRole('dialog', { name: /^Revertir el cobro de Efectivo \$210\.00/ });
    await expect(reverse).toBeVisible();
    await reverse.getByRole('radio', { name: 'Se cobró mal' }).click();
    await reverse.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(reverse).toHaveCount(0);
    await expect(strip).toContainText('Revertido: Se cobró mal. Autorizó Marisol.');
    await expect(strip.getByRole('button', { name: 'Revertir' })).toHaveCount(0);

    // The check owes the money again: charge it once more.
    await page.getByRole('button', { name: /^Cobrar/ }).click();
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('300');
    await pay.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await expect(page.getByTestId('closed-notice')).toBeVisible();

    await expect
      .poll(
        async () => {
          const list = await page.request.get('/v1/orders?status=closed&limit=200', {
            headers: OWNER,
          });
          const { items } = (await list.json()) as { items: { id: string }[] };
          for (const { id } of items) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const body = (await answer.json()) as {
              flags?: string[];
              lines?: { name: string }[];
              payments?: {
                reversal?: { reason_code: string; authorized_by?: string | null } | null;
              }[];
            };
            if (!(body.lines ?? []).some((l) => l.name === name)) continue;
            return {
              payments: (body.payments ?? []).map((p) => p.reversal?.reason_code ?? null),
              allowed: body.payments?.[0]?.reversal?.authorized_by != null,
              flags: (body.flags ?? []).filter((f) => f !== 'unknown_menu_item'),
            };
          }
          return null;
        },
        { timeout: 30_000 },
      )
      .toEqual({ payments: ['charged_wrong', null], allowed: true, flags: [] });
  });
});

test.describe('the kitchen alert (#727)', () => {
  test('a kitchen that fails shows its alert while the receipt is still printing', async ({
    page,
  }) => {
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const name = unique('Pozole');
    await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 9000 },
    });
    // The kitchen ticket fails at once; the receipt takes 4 s to come out.
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: (job: { document?: string }) =>
          job.document === 'receipt'
            ? new Promise((resolve) => {
                setTimeout(() => {
                  resolve({ ok: true });
                }, 4000);
              })
            : Promise.resolve({ ok: false, reason: 'offline' }),
      };
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await menu.getByRole('button', { name: new RegExp(name) }).click();
    await page.getByRole('button', { name: /^Cobrar/ }).click();
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('100');
    await pay.getByRole('button', { name: 'Cobrar $90.00' }).click();
    const notice = page.getByTestId('closed-notice');
    await expect(notice.getByText('Imprimiendo el recibo')).toBeVisible();
    await expect(notice.getByRole('alert')).toBeVisible({ timeout: 2500 });
  });
});

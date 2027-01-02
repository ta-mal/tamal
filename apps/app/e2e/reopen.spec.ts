import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import {
  closedCheck,
  enter,
  floorDrawn,
  handOutPaid,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { listOrderIds } from './server-orders';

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
 * Nothing of the element is cut sideways: it and everything in it fits its own width (nothing is
 * clipped by an ellipsis or `overflow: hidden`), nothing sticks out past its right edge, and no
 * box around it that clips cuts it (a box that scrolls is checked sideways only).
 */
async function expectNothingCut(box: Locator): Promise<void> {
  const cut = await box.evaluate((root) => {
    const own = root.getBoundingClientRect();
    const bad: string[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) bad.push('clipped');
      if (el.getBoundingClientRect().right > own.right + 1) bad.push('outside');
    }
    for (let up = root.parentElement; up !== null; up = up.parentElement) {
      const style = getComputedStyle(up);
      const clips = (o: string) => o === 'hidden' || o === 'clip';
      const scrolls = (o: string) => o === 'auto' || o === 'scroll';
      const r = up.getBoundingClientRect();
      const name = `${up.tagName.toLowerCase()}.${up.className}`;
      if (
        (clips(style.overflowX) || scrolls(style.overflowX)) &&
        (own.left < r.left - 1 || own.right > r.right + 1)
      )
        bad.push(`cut sideways by ${name}`);
      if (clips(style.overflowY) && (own.top < r.top - 1 || own.bottom > r.bottom + 1))
        bad.push(`cut by ${name}`);
    }
    return bad;
  });
  expect(cut).toEqual([]);
}

/** Longer names for Beto and Marisol on this tablet: the copy the server sends is renamed. */
const LONG = {
  Beto: 'Beto Alejandro Hernández Villaseñor',
  Marisol: 'Marisol Guadalupe Fernández de la Garza',
};
/** The longest note the reopen sheet takes (200 characters). */
const LONG_NOTE =
  'El cliente de la mesa pidió cambiar la salsa verde por roja en dos tacos, agregar una orden de guacamole con totopos y quitar la cebolla de la birria; el gerente revisó el ticket impreso y lo autorizó en caja.'.slice(
    0,
    200,
  );

async function lengthenNames(page: Page): Promise<void> {
  await page.addInitScript((names: Record<string, string>) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      if (path !== '/v1/pos/snapshot' && path !== '/v1/pos/sync/pull') return response;
      let text = await response.text();
      for (const [short, long] of Object.entries(names)) {
        text = text.replace(
          new RegExp(`"display_name":\\s*"${short}"`, 'g'),
          `"display_name":"${long}"`,
        );
      }
      return new Response(text, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, LONG);
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

/** Neither the page nor the order's panel has more to scroll to. */
async function expectNoScroll(page: Page): Promise<void> {
  const scrolled = await page.evaluate(() => {
    const panel = document.querySelector('.panel');
    return { page: window.scrollY, panel: (panel?.scrollHeight ?? 0) - (panel?.clientHeight ?? 0) };
  });
  expect(scrolled.page).toBe(0);
  expect(scrolled.panel).toBeLessThanOrEqual(1);
}

const sheet = (page: Page) => page.getByRole('dialog', { name: /^Reabrir la cuenta / });
const closedChecks = (page: Page) => page.getByTestId('closed-checks');

/** A takeout order of one dish, paid in cash by the cashier (Beto) and closed. Gives the dish. */
async function paidCheck(
  page: Page,
  push = false,
  cashier = 'Beto',
): Promise<{ name: string; folio: string }> {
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
  await enter(page, cashier, '2222');
  // The button that opens a new takeout, not a takeout card another test pushed.
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Recibido').fill('300');
  await pay.getByRole('button', { name: 'Cobrar $210.00' }).click();
  // The print outcome follows several database turns: over 5 s on a loaded runner (#1343).
  await expect(page.getByTestId('closed-notice')).toContainText('Recibo impreso.', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar (which
  // also keeps a pushed one off other tests' floors).
  await floorDrawn(page);
  await handOutPaid(page, folio);
  return { name, folio };
}

/** This test's own closed check (by folio: other tests' checks reach this floor too). */
async function openReopenSheet(page: Page, folio: string): Promise<void> {
  await closedCheck(page, folio).click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reabrir cuenta' }).click();
  await expect(sheet(page)).toBeVisible();
}

test.describe('reopen a closed check (#727)', () => {
  test('closing it again puts "Listo" above the notice, so what arrives later grows below (#1182)', async ({
    page,
  }) => {
    const { folio } = await paidCheck(page);
    await openReopenSheet(page, folio);
    await sheet(page).getByRole('radio', { name: 'El cliente pidió algo más' }).click();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await page.locator('.pos-reopened').getByRole('button', { name: 'Cerrar de nuevo' }).click();
    const notice = page.getByTestId('closed-notice');
    await expect(notice).toContainText('Cuenta cerrada');
    // The same screen on a tablet (a :has() rule, Chrome 105+, moves nothing here) and a phone.
    for (const size of [
      { width: 1180, height: 820 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      const listo = await page.getByRole('button', { name: 'Listo' }).boundingBox();
      const box = await notice.boundingBox();
      expect(listo).not.toBeNull();
      expect(box).not.toBeNull();
      expect((listo?.y ?? 1e9) + (listo?.height ?? 0)).toBeLessThanOrEqual(box?.y ?? 0);
    }
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(closedChecks(page)).toContainText('$210.00');
  });

  test('a manager reopens it with a PIN and a reason, and the check can be closed again', async ({
    page,
  }) => {
    const { folio } = await paidCheck(page);
    await expect(closedChecks(page)).toContainText('$210.00');
    await openReopenSheet(page, folio);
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
    await expectNothingCut(band);
    await expect(trail).toBeInViewport({ ratio: 1 });
    // TM-2322: a reopened bill paid in full offers "Pide factura" (outside the band), whole in view.
    await expect(page.getByTestId('factura-ask')).toBeInViewport({ ratio: 1 });
    // A short trail fits its two lines: nothing to open.
    await expect(band.getByRole('button', { name: 'Ver detalle' })).toHaveCount(0);
    // On a phone the sentence wraps and the trail is whole, as on main.
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNothingCut(band);
    await expect(page.getByTestId('order-total')).toHaveText('$210.00');
    // No longer in the closed list while it is open.
    await band.getByRole('button', { name: 'Cerrar de nuevo' }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(closedChecks(page)).toContainText('$210.00');
  });

  test('a 200-character note, long names and a long reason never push the buttons out; Ver detalle shows it all (#174)', async ({
    page,
  }) => {
    expect(LONG_NOTE).toHaveLength(200);
    await lengthenNames(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    const { name: dish, folio } = await paidCheck(page, false, LONG.Beto);
    await openReopenSheet(page, folio);
    await sheet(page).getByRole('radio', { name: 'Corregir un platillo o una cantidad' }).click();
    await sheet(page).getByRole('radio', { name: LONG.Marisol }).click();
    await sheet(page).getByLabel('Nota (opcional)').fill(LONG_NOTE);
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    const band = page.locator('.pos-reopened');
    const trail = band.getByTestId('reopen-trail');
    await expect(trail).toContainText(`Autorizó ${LONG.Marisol}`);

    // Paid (no Cobrar on screen): Cerrar de nuevo is whole in view, the band is cut nowhere
    // sideways, and Ver detalle offers what its lines leave out.
    const closeAgain = band.getByRole('button', { name: 'Cerrar de nuevo' });
    for (const size of [
      { width: 1024, height: 768 },
      { width: 1180, height: 820 },
      { width: 820, height: 1180 },
    ]) {
      await page.setViewportSize(size);
      await expect(closeAgain).toBeInViewport({ ratio: 1 });
      await expect(band.getByRole('button', { name: 'Ver detalle' })).toBeInViewport({ ratio: 1 });
      await expectNothingCut(band);
    }

    // One more dish: Enviar, Cuenta and Cobrar are whole in view, on every tablet.
    await page.setViewportSize({ width: 1024, height: 768 });
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$420.00');
    const send = ticket(page).getByRole('button', { name: /^Enviar/ });
    const bill = ticket(page).getByRole('button', { name: 'Cuenta', exact: true });
    const pay = ticket(page).getByRole('button', { name: /^Cobrar/ });
    for (const size of [
      { width: 1180, height: 820 },
      { width: 820, height: 1180 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(size);
      for (const button of [send, bill, pay]) await expect(button).toBeInViewport({ ratio: 1 });
      await expectNoScroll(page);
    }

    // The band shows the lines that fit and offers the rest; the sheet has every word, and
    // opening and closing it moves nothing on the ticket.
    const before = await pay.boundingBox();
    await band.getByRole('button', { name: 'Ver detalle' }).click();
    const detail = page.getByRole('dialog', { name: 'Cuenta reabierta' });
    await expect(detail).toContainText(`Reabierta por ${LONG.Beto}`);
    await expect(detail).toContainText(`Autorizó ${LONG.Marisol}`);
    await expect(detail).toContainText('Motivo: Corregir un platillo o una cantidad');
    await expect(detail).toContainText(LONG_NOTE);
    expect(await pay.boundingBox()).toEqual(before);
    await detail.getByRole('button', { name: 'Cerrar' }).click();
    await expect(detail).toHaveCount(0);
    expect(await pay.boundingBox()).toEqual(before);

    // On a phone the band wraps whole, as on main: every word is there, nothing to open.
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNothingCut(band);
    const cutLines = await band.evaluate(
      (root) =>
        Array.from(root.querySelectorAll('*')).filter((el) => el.scrollHeight > el.clientHeight + 1)
          .length,
    );
    expect(cutLines).toBe(0);
    await expect(band.getByRole('button', { name: 'Ver detalle' })).toHaveCount(0);
  });

  test('digits typed in the note stay in the note and never reach the PIN pad (#803)', async ({
    page,
  }) => {
    const { folio } = await paidCheck(page);
    await openReopenSheet(page, folio);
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
    const { folio } = await paidCheck(page);
    await openReopenSheet(page, folio);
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
    const { name, folio } = await paidCheck(page, true);
    await openReopenSheet(page, folio);
    await sheet(page).getByRole('radio', { name: 'Corregir un platillo o una cantidad' }).click();
    await sheet(page).getByLabel('Nota (opcional)').fill('  Faltó quitar la cebolla  ');
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(page.locator('.pos-reopened')).toBeVisible();

    // The sync engine pushes at its next cycle (every 5 s).
    await expect
      .poll(
        async () => {
          for (const id of await listOrderIds(page.request, OWNER, 'status=open')) {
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
    const { folio } = await paidCheck(page);
    await openReopenSheet(page, folio);
    await sheet(page).getByRole('radio', { name: 'Otro motivo' }).click();
    await expect(sheet(page).locator('.pin-key').first()).toBeEnabled();
    // Past the 500 ms tick that would have cleared a phantom wait.
    await page.waitForTimeout(1000);
    expect(
      await page.evaluate(() => (window as unknown as { pinWaitSeen: boolean }).pinWaitSeen),
    ).toBe(false);
  });

  test('the reopen sheet has no accessibility violations', async ({ page }) => {
    const { folio } = await paidCheck(page);
    await openReopenSheet(page, folio);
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
    const { name, folio } = await paidCheck(page, true);
    await openReopenSheet(page, folio);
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
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('300');
    await pay.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await expect(page.getByTestId('closed-notice')).toBeVisible();

    await expect
      .poll(
        async () => {
          for (const id of await listOrderIds(page.request, OWNER, 'status=closed')) {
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
  test('a kitchen that fails is told on the pay sheet while the receipt still prints', async ({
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
    await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    // #1594: an order with no table sends its dish when Cobrar is tapped, so the kitchen that
    // failed is told on the pay sheet, and does not keep the cashier from charging.
    await expect(pay.getByTestId('pay-send-note')).toBeVisible();
    await pay.getByLabel('Recibido').fill('100');
    await pay.getByRole('button', { name: 'Cobrar $90.00' }).click();
    const notice = page.getByTestId('closed-notice');
    await expect(notice.getByText('Imprimiendo el recibo')).toBeVisible();
  });
});

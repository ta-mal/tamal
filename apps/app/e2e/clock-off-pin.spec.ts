import { expect, type Page, test } from './base';
import { enter, giveOwnTable, pairByLink, typePin } from './helpers';
import { addDish, makeDishes, tableCard, unique } from './r8-logic-helpers';
import { navigation } from './shell-helpers';

/**
 * #1798 (proposed, recommended default "seguir-vendiendo"): a PIN typed on a tablet whose clock
 * is a day off. The server refuses the PIN session's first token (`401 session_expired`, "within
 * minutes of the PIN"), as before; the tablet no longer locks on it. Marisol (manager, PIN 1111)
 * stays in and sells, her sale reaches the server (stored, flagged `clock_skew`), Ventas de hoy
 * and the back office are not on the rail, and a note says the clock is wrong and where to fix
 * it. A wrong PIN still gets nobody in. Once the clock is put right the token is asked for at
 * once; the session stamped on the wrong clock never gets one, so her PIN, once, brings every
 * place back.
 *
 * Each test pairs its own tablet, sells on a table only it has and makes its own dish (the menu
 * janitor archives it); the order it leaves on the shared mock is on that table alone.
 */

const HOUR = 3_600_000;

interface PushResult {
  entity: string;
  outcome: string;
  flags: string[];
}

/** What the page hears: each push result, each pull, each token answer, each `/v1/me` answer. */
function listen(page: Page) {
  const heard = {
    results: [] as PushResult[],
    pulls: 0,
    tokens: [] as string[],
    me: [] as number[],
  };
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path === '/v1/pos/sync/pull') heard.pulls += 1;
    if (path === '/v1/me') heard.me.push(response.status());
    if (path === '/v1/pos/sessions') {
      response.json().then(
        (body: { error?: { code: string } }) => {
          heard.tokens.push(`${String(response.status())} ${body.error?.code ?? 'token'}`);
        },
        () => undefined,
      );
    }
    if (path !== '/v1/pos/sync/push' || !response.ok()) return;
    response.json().then(
      (body: { results: PushResult[] }) => {
        heard.results.push(...body.results);
      },
      () => undefined,
    );
  });
  return heard;
}

for (const hours of [-30, 30]) {
  const way = hours < 0 ? 'behind' : 'ahead';
  const words = hours < 0 ? 'atrasada 30 h' : 'adelantada 30 h';
  test(`a PIN typed on a tablet a day ${way} stays in and sells; the clock put right brings every place back`, async ({
    page,
  }) => {
    const heard = listen(page);
    const label = await giveOwnTable(page);
    const dish = unique('Tlayuda');
    await makeDishes(page, { [dish]: 9000 });
    await page.clock.install();
    await pairByLink(page);
    await page.clock.setSystemTime(new Date(Date.now() + hours * HOUR));
    // a clock hours off is taken when two pulls agree (5 s apart): wait for three after the jump
    const from = heard.pulls;
    await expect.poll(() => heard.pulls - from, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);

    // a wrong PIN still gets nobody in
    await enter(page, 'Marisol', '9999', { lands: false });
    await expect(page.getByText(/PIN incorrecto/)).toBeVisible();
    // the screen the PIN opens greets her; the lock screen's "Hola, Marisol. Escribe tu PIN." is not it
    const greeting = page.getByRole('heading', { name: 'Hola, Marisol', exact: true });
    await expect(greeting).toHaveCount(0);
    await typePin(page, '1111');
    await expect(greeting).toBeVisible({ timeout: 30_000 });

    // the server refused the token, as before; the tablet did not lock
    await expect.poll(() => heard.tokens, { timeout: 30_000 }).toContain('401 session_expired');
    const note = page.getByTestId('clock-note');
    await expect(note).toContainText(`La hora de esta tablet está mal (${words}).`);
    await expect(note).toContainText('Corrígela en Ajustes > Fecha y hora.');
    await expect(greeting).toBeVisible();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);
    // only the POS on the rail: no Ventas de hoy, nothing of the back office
    const rail = navigation(page);
    await expect(rail.getByRole('button', { name: 'Caja' })).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Ventas de hoy' })).toHaveCount(0);
    // no regression: the back office never shows before `GET /v1/me` answers
    await expect(rail.getByRole('button', { name: 'Reportes' })).toHaveCount(0);
    // Caja opens, without "Hoy trabajan" (it reads through the token)
    await rail.getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByLabel('Fondo de caja')).toBeVisible();
    await expect(page.getByTestId('cash-staff-today')).toHaveCount(0);
    await rail.getByRole('button', { name: 'Mesas' }).click();

    // she sells: the order reaches the server, stored and flagged, never refused
    await tableCard(page, label).click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    await addDish(page, dish);
    await expect(page.getByTestId('order-total')).toHaveText('$90.00');
    // she stays on the order: the lock below must bring her back to it
    await expect(() => {
      const orders = heard.results.filter((r) => r.entity === 'order');
      expect(orders.length, 'the order was pushed').toBeGreaterThan(0);
      expect(orders.every((r) => r.outcome !== 'rejected')).toBe(true);
      expect(orders.some((r) => r.flags.includes('clock_skew'))).toBe(true);
    }).toPass({ timeout: 30_000 });
    await expect(note).toBeVisible();
    // the back office never answered this session: it has no token
    expect(heard.me.filter((status) => status === 200)).toEqual([]);

    // the clock put right: the token is asked for at once; the session stamped on the wrong
    // clock gets none, so the tablet asks her PIN once and takes her back where she was
    const before = heard.tokens.length;
    await page.clock.setSystemTime(new Date(Date.now()));
    await expect(
      page.getByText(
        'La hora ya está bien. Escribe tu PIN de nuevo para abrir todas las pantallas.',
      ),
    ).toBeVisible({ timeout: 30_000 });
    // ahead: the server is asked and refuses; behind: on the right clock the session reads as
    // started 30 h ago, past its 12 h, and the tablet knows it without asking
    if (hours > 0) {
      await expect.poll(() => heard.tokens.slice(before)).toContain('401 session_expired');
    }
    // her own pad, as after an idle lock: the PIN takes her back to where she was
    await expect(
      page.getByRole('heading', { name: 'Marisol, escribe tu PIN para seguir' }),
    ).toBeVisible();
    await typePin(page, '1111');
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('order-total')).toHaveText('$90.00');
    await expect(rail.getByRole('button', { name: 'Ventas de hoy' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('clock-note')).toHaveCount(0);
    await expect.poll(() => heard.tokens.slice(before)).toContain('201 token');
    // and Caja's "Hoy trabajan" is back (she typed her PIN here today)
    await rail.getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByTestId('cash-staff-today')).toContainText('Marisol');
  });
}

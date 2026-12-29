import { expect, type Page, test } from './base';
import { enter, giveOwnTable, pairByLink, typePin } from './helpers';
import { addDish, makeDishes, tableCard, unique } from './r8-logic-helpers';
import { navigation } from './shell-helpers';

/**
 * #1798 (proposed, recommended default "seguir-vendiendo"), as TM-2153 changed it: a PIN typed on
 * a tablet whose clock is a day off, once the tablet has measured the gap. The PIN session is
 * stamped on the server's clock, so the server gives its first token (`201`) and every place is
 * on the rail; Marisol (manager, PIN 1111) sells, her sale reaches the server (stored, flagged
 * `clock_skew`), and a note says the hour is wrong, where to fix it and that her sales are saved
 * with the right hour. A wrong PIN still gets nobody in. Once the clock is put right the session
 * would stamp before its own PIN, so the tablet asks her PIN once and takes her back; the note
 * goes. (A PIN typed before the gap is measured is stamped on the wrong clock and its first
 * token is refused: `pinSession.test.ts` and `clockRefused.test.ts` cover that.)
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

    // TM-2153: the PIN was stamped on the server's clock: the first token is given
    await expect.poll(() => heard.tokens, { timeout: 30_000 }).toContain('201 token');
    expect(heard.tokens).not.toContain('401 session_expired');
    const note = page.getByTestId('clock-note');
    await expect(note).toContainText(`La hora de esta tablet está mal (${words}).`);
    await expect(note).toContainText('Corrígela en Ajustes > Fecha y hora.');
    await expect(note).toContainText('Tus ventas se guardan con la hora correcta.');
    await expect(note).not.toContainText('no abren');
    await expect(greeting).toBeVisible();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);
    // every place is on the rail, the back office included
    const rail = navigation(page);
    await expect(rail.getByRole('button', { name: 'Caja' })).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Ventas de hoy' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(rail.getByRole('button', { name: 'Reportes' })).toBeVisible();
    // Caja opens, with "Hoy trabajan" (it reads through the token)
    await rail.getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByLabel('Fondo de caja')).toBeVisible();
    await expect(page.getByTestId('cash-staff-today')).toContainText('Marisol');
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
    // the back office answered this session: it has its token
    expect(heard.me.filter((status) => status === 200).length).toBeGreaterThan(0);

    // the clock put right: what this PIN stamps would now fall before the PIN itself, so the
    // tablet asks her PIN once and takes her back where she was
    const before = heard.tokens.length;
    await page.clock.setSystemTime(new Date(Date.now()));
    await expect(
      page.getByText(
        'La hora ya está bien. Escribe tu PIN de nuevo para abrir todas las pantallas.',
      ),
    ).toBeVisible({ timeout: 30_000 });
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

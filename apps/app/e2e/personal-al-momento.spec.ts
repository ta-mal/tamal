import type { Locator, Request, Route } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  lockTablet,
  pairByLink,
  syncSettled,
  tapDish,
  typePin,
} from './helpers';
import { navigation, signInDemo } from './shell-helpers';
import {
  addWaiter,
  giveUp,
  makeDish,
  OWNER,
  ownTeam,
  person,
  plugPrinter,
  pushFlags,
} from './team';

/**
 * #1764 ("personal-al-momento", proposed, recommended default; waiter loop r37): a person a
 * manager adds in Personal is on the tablet's "¿Quién eres?" within seconds, with no tap; the
 * picker asks for the list each time it shows; "¿No apareces? Actualizar" asks at once; a person
 * given up leaves the picker just as fast. Each test has its own team (`X-Mock-Scope`: the people
 * it adds are seen only by its own browser), its own table and dish, and gives up the people
 * and dish it added when it ends.
 */

const refreshLink = (page: Page): Locator =>
  page.getByRole('button', { name: '¿No apareces? Actualizar' });

/** A request that brings the staff list: the sync's snapshot and pulls, and the download. */
function bringsStaff(url: string): boolean {
  const path = new URL(url).pathname;
  return path === '/v1/pos/snapshot' || path === '/v1/pos/sync/pull';
}

/**
 * Watches the tablet's requests that bring the staff list, from the page's start. `hold()` keeps
 * every new one at the browser, so none reaches the mock, then waits until every one sent before
 * has its answer (with the clock paused, a sync started before can still be on its way: one that
 * reached the mock after a person was added would bring them by itself). It gives back `drop`:
 * the held ones fail, never reaching the mock, and the next ones go through, so a person added
 * meanwhile arrives only through a request the app makes after `drop`.
 */
function watchStaffRequests(page: Page) {
  const open = new Set<Request>();
  page.on('request', (r) => {
    if (bringsStaff(r.url())) open.add(r);
  });
  const close = (r: Request) => open.delete(r);
  page.on('requestfinished', close);
  page.on('requestfailed', close);
  const held = new Map<Request, Route>();
  const sent = () => [...open].filter((r) => !held.has(r)).length;
  return {
    /** Waits until no staff request is on its way (an aborted one is over). */
    async idle(): Promise<void> {
      await expect.poll(() => open.size, { timeout: 15_000 }).toBe(0);
    },
    async hold(): Promise<() => Promise<void>> {
      const matches = (url: URL) => bringsStaff(url.href);
      const keep = (route: Route) => {
        held.set(route.request(), route);
      };
      await page.route(matches, keep);
      await expect.poll(sent, { timeout: 15_000 }).toBe(0);
      return async () => {
        await page.unroute(matches, keep);
        const routes = [...held.values()];
        held.clear();
        // A request the page gave up on while it waited is already over: nothing to fail.
        await Promise.all(routes.map((route) => route.abort().catch(() => undefined)));
      };
    },
  };
}

test.describe('a new person reaches the tablet within seconds (#1764)', () => {
  test("Pepe's first day: Laura adds him, he picks his name, signs in and sends his first order", async ({
    page,
    context,
  }) => {
    const scope = await ownTeam(context);
    const table = await giveOwnTable(page);
    const dish = await makeDish(page);
    await plugPrinter(page);
    let pepe: string | null = null;
    try {
      // The tablet waits on "¿Quién eres?", as it does at the start of a shift.
      await pairByLink(page);
      await expect(person(page, 'Ana')).toBeVisible();
      await expect(person(page, 'Pepe')).toHaveCount(0);

      // Laura, on her own phone: Personal, Equipo and the "Agregar persona" form.
      const laura = await context.newPage();
      await signInDemo(laura, 'gerente');
      let lauraTaps = 0;
      const lauraTap = async (target: Locator) => {
        await target.click();
        lauraTaps += 1;
      };
      await lauraTap(navigation(laura).getByRole('button', { name: 'Personal' }));
      await expect(laura.getByText('Cargando el equipo…')).toHaveCount(0);
      await lauraTap(laura.getByRole('button', { name: 'Agregar persona' }));
      const form = laura.getByRole('dialog', { name: 'Agregar persona' });
      await expect(form.getByLabel('Nombre')).toBeFocused(); // it opens there: no tap
      await form.getByLabel('Nombre').fill('Pepe');
      await form.getByLabel('Rol').selectOption({ label: 'Mesero' });
      lauraTaps += 1;
      await lauraTap(form.getByLabel('PIN (opcional, 4 a 6 números)'));
      await form.getByLabel('PIN (opcional, 4 a 6 números)').fill('5555');
      await lauraTap(form.getByLabel('Repite el PIN'));
      await form.getByLabel('Repite el PIN').fill('5555');
      const made = laura.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/v1/staff',
      );
      await lauraTap(form.getByRole('button', { name: 'Agregar persona' }));
      const answer = await made;
      expect(answer.status()).toBe(201);
      pepe = ((await answer.json()) as { id: string }).id;
      await expect(laura.getByText('Se agregó a Pepe al equipo.')).toBeVisible();
      expect(lauraTaps).toBe(6);
      const addedAt = Date.now();

      // The tablet: no tap, no reload. The next sync (every 5 s) brings him.
      await expect(person(page, 'Pepe')).toBeVisible({ timeout: 10_000 });
      expect(Date.now() - addedAt).toBeLessThan(10_000);

      // Pepe: his name and his PIN, then his table, his dish and "Enviar".
      let pepeTaps = 0;
      const pepeTap = async (target: Locator) => {
        await target.click();
        pepeTaps += 1;
      };
      await pepeTap(person(page, 'Pepe'));
      await expect(page.getByText('Hola, Pepe. Escribe tu PIN.')).toBeVisible();
      await typePin(page, '5555');
      pepeTaps += 4;
      await expect(page.getByRole('heading', { name: 'Hola, Pepe' })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByRole('group', { name: 'Áreas' })).toBeVisible({ timeout: 30_000 });
      await expect(syncSettled(page)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('Sincronizando…')).toHaveCount(0);
      expect(pepeTaps).toBe(5);

      await pepeTap(
        page.locator('.pos-table', {
          has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
        }),
      );
      await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      // The search only finds this test's own dish among the demo's; a waiter taps its face.
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
      pepeTaps += 1;
      const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
      await expect(ticket.locator('.pos-tline-main', { hasText: dish.name })).toBeVisible();
      const send = ticket.getByRole('button', { name: 'Enviar (1)' });
      await expect(send).toBeEnabled();
      const pushed = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/v1/pos/sync/push' && r.ok(),
        { timeout: 30_000 },
      );
      await pepeTap(send);
      await expect(page.getByTestId('sent-toast')).toContainText('enviado a Cocina');
      expect(pepeTaps).toBe(8);
      // The server took his order as his: a person it knows, with a PIN it could check.
      const flags = await pushFlags(await pushed);
      expect(flags).not.toContain('unknown_staff');
      expect(flags).not.toContain('identity_unverified');
      expect(flags).not.toContain('permission_missing');
    } finally {
      if (pepe !== null) await giveUp(page, scope, pepe);
      await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
    }
  });

  test('the picker asks for the list each time it shows: a person added while Ana works is there when she locks', async ({
    page,
    context,
  }) => {
    const scope = await ownTeam(context);
    const watch = watchStaffRequests(page);
    await page.clock.install();
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    // From here no timer runs: no 5-second sync, no 5-minute download. Only the picker asks.
    await page.clock.pauseAt(Date.now() + 1_000);
    // Rosa, added now, reaches this tablet only through a request made after `drop`.
    const drop = await watch.hold();
    const rosa = await addWaiter(page, scope, 'Rosa', '6061');
    try {
      // The picker last asked when the tablet was paired: over 15 seconds ago now.
      await page.clock.setSystemTime(Date.now() + 60_000);
      await drop();
      // TM-2046: Bloquear locks at once now, so a sync the drop aborted must be over first, or
      // the picker's own ask joins it and sends no request of its own.
      await watch.idle();
      const asked = page.waitForRequest((r) => bringsStaff(r.url()));
      await lockTablet(page);
      await asked; // the picker asked on showing
      await expect(person(page, 'Rosa')).toBeVisible({ timeout: 10_000 });
    } finally {
      await giveUp(page, scope, rosa);
    }
  });

  test('"¿No apareces? Actualizar" asks at once and says the list is up to date', async ({
    page,
    context,
  }) => {
    const scope = await ownTeam(context);
    const watch = watchStaffRequests(page);
    await page.clock.install();
    await pairByLink(page);
    await expect(person(page, 'Ana')).toBeVisible();
    await page.clock.pauseAt(Date.now() + 1_000);
    // Every request already sent has its answer and any new one waits at the browser, then
    // fails: Rosa, added now, reaches this tablet only through the link.
    const drop = await watch.hold();
    const rosa = await addWaiter(page, scope, 'Rosa', '6061');
    try {
      await expect(person(page, 'Rosa')).toHaveCount(0);
      await drop();
      await expect(refreshLink(page)).toBeEnabled();
      await refreshLink(page).click();
      await expect(page.getByText('Lista al día.')).toBeVisible({ timeout: 10_000 });
      await expect(person(page, 'Rosa')).toBeVisible();
      await expect(refreshLink(page)).toBeEnabled();
    } finally {
      await giveUp(page, scope, rosa);
    }
  });

  test('a person given up leaves the picker within seconds, even with their PIN pad open', async ({
    page,
    context,
  }) => {
    const scope = await ownTeam(context);
    const rosa = await addWaiter(page, scope, 'Rosa', '6061');
    let given = false;
    try {
      await pairByLink(page);
      await expect(person(page, 'Rosa')).toBeVisible();
      await person(page, 'Rosa').click();
      await expect(page.getByText('Hola, Rosa. Escribe tu PIN.')).toBeVisible();
      await giveUp(page, scope, rosa);
      given = true;
      await expect(person(page, 'Rosa')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByText('Hola, Rosa. Escribe tu PIN.')).toHaveCount(0);
      await expect(page.getByText('Toca tu nombre para escribir tu PIN.')).toBeVisible();
    } finally {
      if (!given) await giveUp(page, scope, rosa);
    }
  });
});

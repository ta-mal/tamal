import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1129: when Enviar goes through but two stations' tickets did not print (a tablet with no
 * printer), the red notice is one short entry per station, each with its own "Reimprimir", and it
 * never covers the order's lines or Enviar, Cuenta and Cobrar. Checked from a phone up to a
 * tablet. `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 800, height: 1280 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

async function setUp(page: Page): Promise<{ label: string; names: string[] }> {
  const label = await giveOwnTable(page);
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const bar = list.find((s) => s.name === 'Barra');
  if (category === undefined || kitchen === undefined || bar === undefined) {
    throw new Error('The demo has no Cocina and Barra stations.');
  }
  const stamp = Math.random().toString(36).slice(2, 7);
  const names = [`Taco${stamp}`, `Agua${stamp}`];
  for (const [name, station] of [
    [names[0], kitchen.id],
    [names[1], bar.id],
  ] as const) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: category.id, price: 3500, station_id: station },
    });
    expect(made.ok()).toBe(true);
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return { label, names };
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`two stations that did not print are two short notices, clear of the order at ${tag}`, async ({
    page,
  }) => {
    test.setTimeout(150_000); // the waits below can take 30 s each on a loaded runner (#1345)
    await page.setViewportSize(size);
    const { names } = await setUp(page);
    for (const name of names) {
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    }
    // Send only when both dishes are on the order, and give the notices time: they come after
    // local writes and the print attempts (#1345).
    const send = ticket(page).getByRole('button', { name: /^Enviar/ });
    await expect(send).toContainText(`(${names.length})`, { timeout: 30_000 });
    await send.click();

    const alert = ticket(page).getByRole('alert');
    await expect(alert).toBeVisible({ timeout: 30_000 });
    // One entry per station, each with its own copy button.
    const entries = alert.getByRole('listitem');
    if (size.width > 720) {
      // TM-1968: a tablet gives the stations one row, "No se imprimió: Cocina, Barra", with one
      // copy button for all of them.
      await expect(entries).toHaveCount(1);
      await expect(entries.first()).toContainText(/No se imprimió: (Cocina, Barra|Barra, Cocina)/);
      await expect(entries.first().getByRole('button', { name: /^Reimprimir/ })).toHaveCount(1);
    } else {
      await expect(entries).toHaveCount(2);
      for (const station of ['Cocina', 'Barra']) {
        const entry = entries.filter({ hasText: `No se imprimió la comanda de ${station}` });
        await expect(entry).toHaveCount(1);
        await expect(entry.getByRole('button', { name: /^Reimprimir/ })).toHaveCount(1);
      }
    }
    await expect(alert).toContainText(/avísale a (barra y cocina|cocina y barra) a mano/);

    if (OUT !== undefined) {
      await page.screenshot({ path: `${OUT}/${TAG}-${tag}-send-notice.png` });
    }

    // Nothing is covered: the lines' box ends above the notice, the first line is whole in it,
    // and Enviar's replacement, Cuenta and Cobrar are inside the screen.
    const geometry = await page.evaluate(() => {
      const box = (el: Element | null) => el?.getBoundingClientRect() ?? null;
      const note = box(document.querySelector('.pos-send-note'));
      const scroll = document.querySelector('.pos-ticket-scroll');
      const lines = box(scroll);
      const first = box(document.querySelector('.pos-ticket-scroll .pos-tline'));
      const buttons = [...document.querySelectorAll('.pos-ticket-actions button')].map((b) => {
        const r = b.getBoundingClientRect();
        return { name: b.textContent, top: r.top, bottom: r.bottom };
      });
      return {
        noteTop: note?.top ?? 0,
        noteBottom: note?.bottom ?? 0,
        linesTop: lines?.top ?? 0,
        linesBottom: lines?.bottom ?? 0,
        firstBottom: first?.bottom ?? 0,
        buttons,
        height: window.innerHeight,
      };
    });
    expect(geometry.linesBottom).toBeLessThanOrEqual(geometry.noteTop + 1);
    expect(geometry.buttons.length).toBeGreaterThan(0);
    // The notice sits above the actions, never over them (a phone's panel scrolls to reach them).
    for (const button of geometry.buttons) {
      expect(button.top, `${button.name} is under the notice`).toBeGreaterThanOrEqual(
        geometry.noteBottom - 1,
      );
    }
    // A tablet held wide keeps the first line whole in its box and the actions on screen.
    if (size.width >= 1024 && size.width > size.height) {
      expect(geometry.firstBottom).toBeLessThanOrEqual(geometry.linesBottom + 1);
      for (const button of geometry.buttons) {
        expect(button.bottom, `${button.name} is on screen`).toBeLessThanOrEqual(
          geometry.height + 1,
        );
      }
    }
    // The notice is short: under a third of the screen, whatever its size.
    expect(geometry.noteBottom - geometry.noteTop).toBeLessThan(geometry.height / 3);
  });
}

test('a tablet has one copy button for the stations that did not print, and a failed copy leaves the notice up (TM-1968)', async ({
  page,
}) => {
  const { names } = await setUp(page);
  for (const name of names) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  const alert = ticket(page).getByRole('alert');
  await expect(alert.getByRole('listitem')).toHaveCount(1);
  const again = alert.getByRole('button', { name: /^Reimprimir comanda · / });
  await expect(again).toHaveCount(1);
  await expect(again).toHaveAccessibleName(/Cocina/);
  await expect(again).toHaveAccessibleName(/Barra/);
  await again.click();
  // No printer: the copies fail and say so; both stations are still named, with their button.
  await expect(ticket(page).getByRole('alert')).toContainText('No salió la copia de la comanda');
  await expect(ticket(page).getByRole('alert')).toContainText(/No se imprimió: /);
  await expect(
    ticket(page)
      .getByRole('alert')
      .getByRole('button', { name: /^Reimprimir comanda · / }),
  ).toBeVisible();
});

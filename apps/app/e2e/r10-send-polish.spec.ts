import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * TM-1451, blind round 10: "Enviar" names the stations it goes to and flags one with no printer
 * before the tap; the no-printer notice names the station that did not print; the phone's banner
 * says in words that the dishes went; the box that holds a dish back is labeled.
 * `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const SIZES = [
  { name: 'tablet', width: 1280, height: 800 },
  { name: 'phone', width: 360, height: 640 },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

type Printing = 'none' | 'kitchen-only' | 'both';

interface Setup {
  label: string;
  taco: string;
  agua: string;
}

async function shot(page: Page, name: string): Promise<void> {
  if (OUT !== undefined) await page.screenshot({ path: `${OUT}/${TAG}-${name}.png` });
}

/** This test's own table and two dishes, one for Cocina and one for Barra. */
async function setUp(page: Page, printing: Printing): Promise<Setup> {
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
  const taco = `Taco${stamp}`;
  const agua = `Agua${stamp}`;
  for (const [name, station] of [
    [taco, kitchen.id],
    [agua, bar.id],
  ] as const) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: category.id, price: 3500, station_id: station },
    });
    expect(made.ok()).toBe(true);
  }
  if (printing === 'both') {
    // The shell's own driver: every ticket comes out.
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () => Promise.resolve({ ok: true }),
      };
    });
  } else {
    // Never a real print dialog.
    await page.addInitScript(() => {
      window.print = () => undefined;
    });
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  if (printing === 'kitchen-only') {
    // The computer prints from the browser, and Barra's comandas are not printed here.
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.evaluate((skip) => {
      window.localStorage.setItem(
        'tamal.print.browser',
        JSON.stringify({ version: 1, enabled: true, skipStations: [skip] }),
      );
    }, bar.id);
    await page.reload();
    await enter(page, 'Beto', '2222');
  }
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return { label, taco, agua };
}

async function add(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}

for (const size of SIZES) {
  test.describe(`${size.name}: Enviar polish (TM-1451)`, () => {
    test('Enviar names its stations and flags the one with no printer, and the notice names it', async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(size);
      const { agua, taco } = await setUp(page, 'kitchen-only');
      await add(page, agua);
      const send = ticket(page).getByRole('button', { name: /^Enviar/ });
      await expect(send).toContainText('(1)', { timeout: 30_000 });
      // Only a drink: it goes to Barra, and this computer prints no Barra comanda.
      await shot(page, `${size.name}-barra-no-printer-before-send`);
      const target = ticket(page).getByTestId('send-target');
      await expect(target).toHaveText('Sin impresora: Barra');

      await add(page, taco);
      await expect(send).toContainText('(2)', { timeout: 30_000 });
      // Cocina prints here and Barra does not: the flag names only Barra.
      await expect(target).toHaveText('Barra sin impresora');
      await send.click();

      const alert = ticket(page).getByRole('alert');
      await expect(alert).toBeVisible({ timeout: 30_000 });
      await shot(page, `${size.name}-barra-no-printer-after-send`);
      // The failed ticket is the bar's, and the sentence says so (not "cocina"); no "tablet".
      await expect(alert).toContainText('avísale a barra a mano');
      await expect(alert).not.toContainText('cocina a mano');
      await expect(alert).not.toContainText('tablet');
    });

    test('a tablet with every printer shows no warning, one with none flags both', async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(size);
      const { agua, taco } = await setUp(page, 'both');
      await add(page, taco);
      await add(page, agua);
      await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toContainText('(2)', {
        timeout: 30_000,
      });
      await shot(page, `${size.name}-both-printers`);
      const target = ticket(page).getByTestId('send-target');
      await expect(target).toHaveText('a Barra y Cocina');
    });

    test('with no printer both stations are flagged, and the banner says the dishes went', async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(size);
      const { agua, taco } = await setUp(page, 'none');
      await add(page, taco);
      await add(page, agua);
      const send = ticket(page).getByRole('button', { name: /^Enviar/ });
      await expect(send).toContainText('(2)', { timeout: 30_000 });
      await shot(page, `${size.name}-none-before-send`);
      const target = ticket(page).getByTestId('send-target');
      await expect(target).toHaveText('Sin impresora: Barra y Cocina');
      await send.click();
      const alert = ticket(page).getByRole('alert');
      // A tablet gives both stations one row (TM-1968); a phone's bar one row each.
      await expect(alert.getByRole('listitem')).toHaveCount(size.name === 'phone' ? 2 : 1, {
        timeout: 30_000,
      });
      await expect(alert).toContainText(/No se imprimió/);
      await expect(alert).toContainText('Cocina');
      await expect(alert).toContainText('Barra');
      await shot(page, `${size.name}-none-after-send`);
      await expect(alert).toContainText(/avísale a (barra y cocina|cocina y barra) a mano/);
      await expect(alert).not.toContainText('tablet');
      // In words, on screen: the tablet reads it in the tail under the entries; a phone's bar
      // (the entries are only chips there) says it in place of "2 artículos".
      if (size.name === 'phone') {
        await expect(ticket(page).getByRole('button', { name: /^Ver pedido/ })).toContainText(
          'Enviado, no se imprimió',
        );
      } else {
        await expect(alert.locator('.pos-send-tail')).toContainText('Quedó enviada');
      }
    });

    test('the box that holds a dish back says what it does, and keeps its name when ticked', async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(size);
      const { agua, taco } = await setUp(page, 'both');
      await add(page, taco);
      await add(page, agua);
      await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toContainText('(2)', {
        timeout: 30_000,
      });
      // On a phone the lines, and their boxes, are in the sheet the bar opens.
      if (size.name === 'phone') {
        await ticket(page)
          .getByRole('button', { name: /^Ver pedido/ })
          .click();
      }
      await shot(page, `${size.name}-hold-box`);
      const box = ticket(page).getByRole('checkbox', { name: `Enviar ${taco}` });
      await expect(box).toBeChecked();
      await expect(box).toContainText('Enviar');
      await box.click();
      // Same name, unticked: the word says the dish waits.
      await expect(box).not.toBeChecked();
      await expect(box).toContainText('Espera');
      // The held dish (Cocina's) no longer counts: Enviar goes to Barra only.
      await expect(ticket(page).getByTestId('send-target')).toHaveText('a Barra');
      await shot(page, `${size.name}-hold-box-held`);
    });
  });
}

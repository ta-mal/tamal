import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from './base';
import { enter, giveOwnTable, pairByLink } from './helpers';
import { menu, openOwnTable, tapFace, unique } from './r6-helpers';

/**
 * TM-2116 (proposed, recommended default "recibe-en-pantalla", waiter loop r119): a station that
 * reads its tickets on the Cocina screen. With "Recibe en pantalla" on and a Cocina screen showing
 * that station (seen by the server less than 2 minutes ago), Enviar with no printer goes back to
 * Mesas with "enviado a ..." and no red banner, and the cook sees the ticket. A station with the
 * setting on but no screen keeps #1130's "No se imprimió ... avísale a mano".
 *
 * Against the shared mock: the mock's stations are fixed, so this test's two stations (and a dish
 * at each) exist only in its two tablets' downloads, like its own table (`giveOwnTable`); the
 * setting is on in that download, so nothing on the mock is changed or left to reset. Its tablets
 * are its own devices; the sale goes up (the screen gets it through the server) on its own table.
 */

interface Own {
  screen: { id: string; name: string; dish: string };
  bare: { id: string; name: string; dish: string };
}

/** This test's stations, both "Recibe en pantalla", and a dish at each, in the tablet's download. */
async function giveOwnStations(page: Page, own: Own): Promise<void> {
  await page.addInitScript((mine: Own) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
        return response;
      }
      if (!response.ok) return response;
      const body = (await response.clone().json()) as {
        location: { id: string };
        stations: Record<string, unknown>[];
        menu_items: Record<string, unknown>[];
      };
      const [model] = body.menu_items;
      if (model === undefined) return response;
      for (const each of [mine.screen, mine.bare]) {
        body.stations.push({
          id: each.id,
          location_id: body.location.id,
          name: each.name,
          kind: 'other',
          is_active: true,
          receives_on_screen: true,
          version: 1,
        });
        body.menu_items.push({
          ...model,
          id: crypto.randomUUID(),
          name: each.dish,
          short_name: null,
          station_id: each.id,
          modifier_group_ids: [],
          is_available: true,
        });
      }
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, own);
}

const opened: BrowserContext[] = [];
const sendTarget = (page: Page) => page.getByTestId('send-target');
const enviar = (page: Page) => page.getByRole('button', { name: /^Enviar \(/ });

test.describe('"Recibe en pantalla" (TM-2116)', () => {
  test.afterEach(async () => {
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
  });

  test('a send to a station read on a live Cocina screen goes back to Mesas; one with no screen keeps the warning', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(170_000);
    const tag = Math.random().toString(36).slice(2, 7);
    const own: Own = {
      screen: { id: randomUUID(), name: `Plancha ${tag}`, dish: unique('Sope') },
      bare: { id: randomUUID(), name: `Postres ${tag}`, dish: unique('Flan') },
    };

    // The kitchen's wall tablet, its own device, showing this test's station.
    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
      viewport: { width: 768, height: 1024 },
    });
    opened.push(context);
    const cocina = await context.newPage();
    await giveOwnStations(cocina, own);
    await pairByLink(cocina);
    await enter(cocina, 'Chuy', '4444');
    await expect(cocina.getByTestId('cocina')).toBeVisible();
    const chip = cocina
      .locator('.cocina-stations')
      .getByRole('button', { name: own.screen.name, exact: true });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');

    // The waiter's tablet.
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    await giveOwnStations(page, own);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await openOwnTable(page, label);

    // Before the tap, the button says where it goes: the screen is the printer.
    await tapFace(page, own.screen.dish);
    await expect(sendTarget(page)).toHaveText(`a ${own.screen.name}`, { timeout: 30_000 });
    await enviar(page).click();
    // Back on Mesas with the toast, no red banner.
    await expect(page.getByText(`Mesa ${label}: enviado a ${own.screen.name}`)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toBeVisible();
    await expect(page.getByText(/^No se imprimió/)).toHaveCount(0);
    // The cook has it on the screen.
    await expect(
      cocina.getByTestId('cocina-ticket').filter({ hasText: own.screen.dish }),
    ).toHaveCount(1, { timeout: 30_000 });

    // A station with the setting on but no Cocina screen: #1130's warning, the order stays.
    await openOwnTable(page, label);
    await tapFace(page, own.bare.dish);
    await expect(sendTarget(page)).toHaveText(`Sin impresora: ${own.bare.name}`);
    await enviar(page).click();
    await expect(page.getByText(`No se imprimió la comanda de ${own.bare.name}`)).toBeVisible();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    await expect(menu(page)).toBeVisible();
  });
});

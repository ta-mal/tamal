import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  floorSettled,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { makeDishes, menu, openOwnTable, unique } from './r6-helpers';

/**
 * #1584: a tablet that has sales its push could not hand over pulls every 5 s. The sync chip
 * ("No se pudo sincronizar") used to flip to "Sincronizando…" at each pull, and on a phone the
 * two texts took a different number of rows, so the whole floor moved a row up and down and a
 * waiter's tap on a table could land on the wrong one or be lost. Whatever the chip says, the
 * tables stay where they are. Against the shared mock: each test has its own table and dish.
 */

const SIZES = [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 1024, height: 768 },
];
/** Long enough for two routine pulls (every 5 s) and the 1 s after which "Sincronizando…" shows. */
const WATCH_MS = 13_000;

interface Seen {
  arrangements: string[];
  chipTexts: string[];
}

/** Every distinct arrangement of the tables and text of the sync note seen, frame by frame. */
async function arrangementsSeen(page: Page, ms: number): Promise<Seen> {
  return page.evaluate(
    (watch) =>
      new Promise<Seen>((resolve) => {
        const seen = new Set<string>();
        const texts = new Set<string>();
        const started = performance.now();
        const look = () => {
          texts.add(document.querySelector('.sync-note')?.textContent ?? '');
          const tops: string[] = [];
          for (const el of document.querySelectorAll('.pos-table')) {
            const r = el.getBoundingClientRect();
            tops.push(
              `${String(Math.round(r.left))},${String(Math.round(r.top + window.scrollY))}`,
            );
          }
          seen.add(tops.join(' '));
          if (performance.now() - started < watch) requestAnimationFrame(look);
          else resolve({ arrangements: [...seen], chipTexts: [...texts] });
        };
        look();
      }),
    ms,
  );
}

for (const size of SIZES) {
  test(`the tables stay put at each sync pull while a sale waits, at ${String(size.width)} px`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    const label = await giveOwnTable(page);
    await keepSalesOnTablet(page);
    const dish = unique('Sope');
    await makeDishes(page, [dish]);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);
    await openOwnTable(page, label);
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);
    // The first push has failed: the sale waits, and the chip says so.
    await expect(page.getByText('No se pudo sincronizar', { exact: true })).toBeVisible();
    await expect(page.getByTestId('outbox-count')).toHaveText('1 sin subir');

    // TM-2025: the watch starts on a settled floor: a pull that is still bringing the first
    // changes would move the tables once, and that is not what this test looks for.
    await floorSettled(page);
    // The pulls really run during the watch (a stopped engine would pass the checks below).
    let pulls = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/v1/pos/sync/pull') pulls += 1;
    });
    const seen = await arrangementsSeen(page, WATCH_MS);
    expect(pulls, 'routine pulls ran while the tables were watched').toBeGreaterThanOrEqual(2);
    expect(seen.arrangements, 'the tables were in one place through every pull').toHaveLength(1);
    // Held through each pull: the chip never blinks to "Sincronizando…".
    expect(seen.chipTexts.join(' | ')).not.toContain('Sincronizando');
  });
}

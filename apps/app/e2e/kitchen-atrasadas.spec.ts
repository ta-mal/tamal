import { expect, type Page, test } from './base';
import { serverClockHeard } from './server-clock-follows';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  lockTablet,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1915 (proposed, recommended default, waiter loop r72): a manager sees the kitchen's pace on
 * Mesas, "Cocina: N atrasadas · prom. M min", red while a ticket is late, and one tap opens Cocina
 * on the late tickets, whose header says the same count. A waiter has no such chip.
 *
 * TM-2153: the tablet stamps what it saves on the server's clock as it hears it, and reads the
 * time passed on that clock, so no clock is faked. While Beto sends the two dishes the server's
 * answers say it is 11 minutes earlier: the tablet takes its own clock for 11 minutes ahead and
 * stamps the dishes 11 minutes in the past (his PIN session too, so the mock refuses its first
 * token, #1798: a waiter sells all the same). Before Marisol's PIN the answers say the real time
 * again: her session is stamped on the mock's clock, and the dishes read 11 minutes old. The
 * mock is shared with other tests whose own tickets may also read late, so the count is read as
 * "at least 2" and the two dishes made here are looked for by name.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const MINUTE = 60_000;
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 6500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const ticketsOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

async function sendDish(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
}

test.describe('the kitchen is behind: a manager sees it on Mesas (#1915)', () => {
  test.afterEach(async ({ page }) => {
    for (const id of made.splice(0)) {
      await page.request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('two tickets past the mark read "atrasadas" and one tap opens them', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const server = await serverClockHeard(page);
    server.move(-11 * MINUTE);
    const label = await giveOwnTable(page);
    const [first, second] = [unique('Gringa'), unique('Taco')];
    for (const dish of [first, second]) await makeDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    // the gap is measured before the PIN, so his session stamps 11 minutes early
    await expect.poll(() => server.answered(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);
    await tile(page, label).click();
    for (const dish of [first, second]) {
      await sendDish(page, dish);
      await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
    }
    await leaveOrder(page);
    await floorDrawn(page);

    // A waiter has no chip, only the manager does.
    await expect(page.getByTestId('kitchen-pace-chip')).toHaveCount(0);
    await lockTablet(page);
    // the server's answers tell the real time again before her PIN
    server.move(0);
    await expect.poll(() => server.answered(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

    await enter(page, 'Marisol', '1111');
    // her session is on the mock's clock: no note, its first token is given
    await expect(page.getByTestId('clock-note')).toHaveCount(0);
    await floorDrawn(page);
    const chip = page.getByTestId('kitchen-pace-chip');
    await expect(chip).toHaveText(/^Cocina: \d+ atrasadas/);
    await expect(chip).toHaveClass(/is-late/);
    const count = Number(/(\d+) atrasadas/.exec((await chip.textContent()) ?? '')?.[1]);
    expect(count).toBeGreaterThanOrEqual(2);

    // One tap opens Cocina on the late tickets, with the same count in its header.
    await chip.click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const lateChip = page.getByTestId('cocina-late-chip');
    await expect(lateChip).toHaveAttribute('aria-pressed', 'true');
    await expect(lateChip).toHaveText(`${String(count)} atrasadas`);
    await expect(ticketsOf(page, first)).toHaveCount(1);
    await expect(ticketsOf(page, second)).toHaveCount(1);

    // A second tap shows every ticket again.
    await lateChip.click();
    await expect(lateChip).toHaveAttribute('aria-pressed', 'false');
  });
});

import { expect, type Page, test } from './base';
import { enter, floorDrawn, leaveOrder, pairByLink } from './helpers';

/**
 * #1983 (waiter loop r93): "Cuentas cerradas" drew the newest 30 bills and hid the rest under a
 * hint that promised the whole window. Now the heading counts every bill of the 7 days, "Ver
 * más" draws the next 30, and the search reaches every bill, not only the drawn page.
 *
 * The closed bills are added to this tablet's own first download (its snapshot), so the shared
 * mock is never touched and no other test sees them.
 */

interface Snapshot {
  generated_at: string;
  location: { id: string; timezone: string; business_day_cutoff: string };
  staff: { id: string }[];
  shift_orders: Record<string, unknown>[];
}

/** The location's business day of the snapshot (its cutoff applied), as the tablet keeps it. */
function businessDay(snapshot: Snapshot): string {
  const [h = '0', m = '0'] = snapshot.location.business_day_cutoff.split(':');
  const at = Date.parse(snapshot.generated_at) - (Number(h) * 60 + Number(m)) * 60_000;
  return new Intl.DateTimeFormat('en-CA', { timeZone: snapshot.location.timezone }).format(at);
}

/** Bill `k` (1 the newest): its folio and a total no other bill has. */
const folioOf = (k: number) => `Z-1983-${String(k).padStart(4, '0')}`;
const totalOf = (k: number) => 20_000 + k * 137 + 5;

/** Adds `count` closed bills, one a minute back from now, to the tablet's first download. */
async function withClosedBills(page: Page, count: number): Promise<void> {
  const device = crypto.randomUUID();
  await page.route('**/v1/pos/snapshot*', async (route) => {
    const response = await route.fetch();
    const snapshot = (await response.json()) as Snapshot;
    const day = businessDay(snapshot);
    const waiter = snapshot.staff[0]?.id ?? '';
    const now = Date.now();
    const bills = Array.from({ length: count }, (_, i) => {
      const k = i + 1;
      const total = totalOf(k);
      const closedAt = new Date(now - k * 60_000).toISOString();
      return {
        id: crypto.randomUUID(),
        location_id: snapshot.location.id,
        device_id: device,
        status: 'closed',
        channel: 'dine_in',
        folio: folioOf(k),
        business_date: day,
        opened_at: new Date(now - k * 60_000 - 3_600_000).toISOString(),
        closed_at: closedAt,
        updated_at: closedAt,
        opened_by: waiter,
        assigned_to: waiter,
        table_id: null,
        table_label: null,
        name: `Cuenta ${String(k)}`,
        lines: [],
        payments: [],
        checks: [],
        events: [],
        totals: {
          gross: total,
          subtotal: total,
          discount: 0,
          tax: 0,
          total,
          tip: 0,
          paid: total,
          due: 0,
        },
      };
    });
    await route.fulfill({
      response,
      json: { ...snapshot, shift_orders: [...snapshot.shift_orders, ...bills] },
    });
  });
}

/** The number the heading counts ("1,060 cuentas · últimos 7 días" is 1060). */
async function countOf(page: Page): Promise<number> {
  const text = (await page.getByTestId('closed-count').textContent()) ?? '';
  return Number(text.split(' ')[0]?.replace(/,/g, ''));
}

const pesos = (centavos: number) =>
  `${String(Math.floor(centavos / 100))}.${String(centavos % 100).padStart(2, '0')}`;

test.describe('Cuentas cerradas reaches every bill (#1983)', () => {
  test('60 closed bills: the count says so, the 45th is reached by "Ver más" and by its total', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await withClosedBills(page, 60);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    const list = page.getByTestId('closed-checks');
    await expect(list.locator('.pos-card')).toHaveCount(30);
    // The heading counts every bill of the 7 days, never the 30 drawn. The shared mock holds the
    // bills other tests close too, so the count is at least 60, and may grow while this runs.
    const count = page.getByTestId('closed-count');
    await expect(count).toHaveText(/^[\d,]+ cuentas · últimos 7 días$/);
    expect(await countOf(page)).toBeGreaterThanOrEqual(60);
    await expect(page.getByTestId('closed-more')).toHaveText(/^Se muestran 30 de [\d,]+\.$/);

    // The 45th newest bill is not drawn yet; "Ver 30 más" draws it (bills other tests closed
    // meanwhile sort above it, so it may take another page).
    const bill45 = list.locator('.pos-card', { hasText: folioOf(45) });
    await expect(bill45).toHaveCount(0);
    const more = page.getByTestId('closed-show-more');
    for (let tries = 0; tries < 10; tries += 1) {
      const before = await list.locator('.pos-card').count();
      await more.click();
      await expect.poll(() => list.locator('.pos-card').count()).toBeGreaterThan(before);
      if ((await bill45.count()) > 0 || (await more.count()) === 0) break;
    }
    await expect(bill45).toBeVisible();
    await bill45.click();
    await expect(page.getByTestId('closed-total')).toHaveText(`$${pesos(totalOf(45))}`);
    await leaveOrder(page);

    // The search reads every bill: its total finds it, alone, from the first page.
    await page.getByTestId('closed-search').fill(pesos(totalOf(45)));
    await expect(list.locator('.pos-card')).toHaveCount(1);
    await expect(list.locator('.pos-card').first()).toContainText(folioOf(45));
    await expect(page.getByTestId('closed-show-more')).toHaveCount(0);
  });

  test('1,000 closed bills at 1024x768: the list is drawn in pages and counts them all', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    await withClosedBills(page, 1000);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    const started = Date.now();
    await floorDrawn(page);
    const list = page.getByTestId('closed-checks');
    await expect(list.locator('.pos-card')).toHaveCount(30);
    await expect(page.getByTestId('closed-count')).toHaveText(/^[\d,]+ cuentas · últimos 7 días$/);
    expect(await countOf(page)).toBeGreaterThanOrEqual(1000);
    const drawn = Date.now() - started;
    const more = Date.now();
    await page.getByTestId('closed-show-more').click();
    await expect(list.locator('.pos-card')).toHaveCount(60);
    const paged = Date.now() - more;
    const searched = Date.now();
    await page.getByTestId('closed-search').fill(pesos(totalOf(987)));
    await expect(list.locator('.pos-card')).toHaveCount(1);
    await expect(list.locator('.pos-card').first()).toContainText(folioOf(987));
    const found = Date.now() - searched;
    // Times for the record (#1983 asks under 1 s); not asserted, a loaded runner is slower.
    console.log(
      `closed-1000: list ${String(drawn)} ms, page ${String(paged)} ms, search ${String(found)} ms`,
    );
  });
});

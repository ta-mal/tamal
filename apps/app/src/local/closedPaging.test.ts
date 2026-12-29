import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { S } from '../strings';
import { applySnapshot } from './apply';
import { capClosed, CLOSED_SHOWN, searchClosedChecks, shownClosed } from './closedSearch';
import { id, LOCATION_ID, order, snapshotOf } from './fixtures.testing';
import { CLOSED_CHECKS_CAP, readClosedChecks } from './queries';

// #1983 (waiter loop r93): "Cuentas cerradas" hid every bill past the newest 30 under a hint
// that promised more. Every bill of the window is reachable now: the heading counts them all,
// "Ver más" pages through them, and the search looks at all of them, not only the drawn page.
const NOW = Date.parse('2026-12-13T20:00:00Z');
const F = S.pos.floor;

function closed(n: number, ago: number, total = 10000 + n): Order {
  return {
    ...order(n, 'closed'),
    location_id: LOCATION_ID,
    closed_at: new Date(NOW - ago).toISOString(),
    table_label: String(n),
    table_id: id(400 + n),
    totals: { total },
  } as unknown as Order;
}

describe('Cuentas cerradas pages through every bill (#1983)', () => {
  const sixty = Array.from({ length: 60 }, (_, i) => closed(1000 + i, i * 60_000, 20000 + i * 137));

  it('draws 30 at first and each "Ver más" draws 30 more, until none is left out', () => {
    expect(CLOSED_SHOWN).toBe(30);
    const first = shownClosed(sixty, 1);
    expect(first.shown).toHaveLength(30);
    expect(first.more).toBe(30);
    const second = shownClosed(sixty, 2);
    expect(second.shown).toHaveLength(60);
    expect(second.more).toBe(0);
    // the 45th newest bill is on the second page
    expect(second.shown[44]?.id).toBe(id(1044));
    expect(first.shown.map((o) => o.id)).not.toContain(id(1044));
  });

  it('a page past the end draws them all and leaves none out', () => {
    expect(shownClosed(sixty, 5)).toEqual({ shown: sixty, more: 0 });
    expect(shownClosed(sixty, 0).shown).toHaveLength(30);
  });

  it('the search finds the 45th bill by its total, past the first page', () => {
    const total = sixty[44]?.totals.total ?? 0;
    const typed = `${String(Math.floor(total / 100))}.${String(total % 100).padStart(2, '0')}`;
    expect(searchClosedChecks(sixty, typed, {}).map((o) => o.id)).toEqual([id(1044)]);
  });

  it('a week of 1,000 bills is all read, none cut at 30', async () => {
    const db = openTestDb();
    await migrate(db);
    const week = Array.from({ length: 1000 }, (_, i) => closed(5000 + i, i * 9 * 60_000));
    await applySnapshot(db, snapshotOf({ shift_orders: week }));
    const found = await readClosedChecks(db, NOW);
    expect(found).toHaveLength(1000);
    expect(found.at(-1)?.id).toBe(id(5999));
  });

  it('reads each bill as a card, never its whole document (lines, payments, events)', async () => {
    const db = openTestDb();
    await migrate(db);
    const bill = {
      ...closed(7, 60_000, 14550),
      table_label: null,
      table_id: null,
      name: 'Sr. Pérez',
      channel: 'takeout',
      assigned_to: id(300),
      opened_by: id(301),
      totals: { total: 14550, due: 8500 },
      lines: [{ id: id(70), name: 'Pozole' }],
      payments: [{ id: id(71) }],
    } as unknown as Order;
    await applySnapshot(db, snapshotOf({ shift_orders: [bill] }));
    const [card] = await readClosedChecks(db, NOW);
    expect(card).toEqual({
      id: id(7),
      folio: 'A-7',
      channel: 'takeout',
      table_id: null,
      table_label: null,
      name: 'Sr. Pérez',
      assigned_to: id(300),
      opened_by: id(301),
      closed_at: bill.closed_at,
      totals: { total: 14550, due: 8500 },
    });
  });
});

describe('Cuentas cerradas says how many bills it holds (#1983)', () => {
  it('the heading counts every bill of the 7 days, never the drawn page', () => {
    expect(F.closedChecksCount(150, false)).toBe('150 cuentas · últimos 7 días');
    expect(F.closedChecksCount(1, false)).toBe('1 cuenta · últimos 7 días');
    expect(F.closedChecksCount(1200, false)).toBe('1,200 cuentas · últimos 7 días');
  });
  it('a list past the read cap says there are more', () => {
    expect(F.closedChecksCount(3500, true)).toBe('Más de 3,500 cuentas · últimos 7 días');
  });
  it('"Más de" only when the read brought a bill past the cap, never drawn', () => {
    const at = Array.from({ length: CLOSED_CHECKS_CAP }, (_, i) => i);
    expect(capClosed(at, CLOSED_CHECKS_CAP)).toEqual({ all: at, capped: false });
    const past = capClosed([...at, CLOSED_CHECKS_CAP], CLOSED_CHECKS_CAP);
    expect(past.capped).toBe(true);
    expect(past.all).toHaveLength(CLOSED_CHECKS_CAP);
    expect(past.all).not.toContain(CLOSED_CHECKS_CAP);
  });
  it('says how many are drawn and offers the next page', () => {
    expect(F.closedChecksMore(30, 150, false)).toBe('Se muestran 30 de 150.');
    expect(F.closedChecksMore(30, 45, true)).toBe('Se muestran 30 de 45 que coinciden.');
    expect(F.closedChecksShowMore(30)).toBe('Ver 30 más');
    expect(F.closedChecksShowMore(15)).toBe('Ver 15 más');
  });
});

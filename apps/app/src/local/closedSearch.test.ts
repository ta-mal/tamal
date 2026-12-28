import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { searchClosedChecks, shownClosed } from './closedSearch';
import { id, LOCATION_ID, order, snapshotOf } from './fixtures.testing';
import { readClosedChecks } from './queries';

// TM-1844: "Cuentas cerradas" keeps 7 days on the tablet and is searched by table, waiter or total.
const NOW = Date.parse('2026-12-13T20:00:00Z');
const DAY = 24 * 3600_000;

function closed(n: number, ago: number, more: Partial<Order> = {}): Order {
  return {
    ...order(n, 'closed'),
    location_id: LOCATION_ID,
    closed_at: new Date(NOW - ago).toISOString(),
    table_label: String(n),
    table_id: id(400 + n),
    totals: { total: 10000 + n },
    ...more,
  } as unknown as Order;
}

describe('readClosedChecks keeps 7 days (TM-1844)', () => {
  it('lists a bill of 6 days ago, not of 8, newest first, with no cap of 30', async () => {
    const db = openTestDb();
    await migrate(db);
    const many = Array.from({ length: 40 }, (_, i) => closed(600 + i, (i + 1) * 60_000));
    await applySnapshot(
      db,
      snapshotOf({
        shift_orders: [...many, closed(700, 6 * DAY), closed(701, 8 * DAY)],
      }),
    );
    const found = await readClosedChecks(db, NOW);
    const ids = found.map((o) => o.id);
    expect(ids).toContain(id(700));
    expect(ids).not.toContain(id(701));
    expect(found).toHaveLength(41);
    expect(found[0]?.id).toBe(id(600));
    expect(found.at(-1)?.id).toBe(id(700));
  });
});

describe('shownClosed (TM-1844)', () => {
  it('draws the newest 30 and counts the rest, searched or not', () => {
    const many = Array.from({ length: 45 }, (_, i) => closed(800 + i, i));
    const { shown, more } = shownClosed(many);
    expect(shown).toHaveLength(30);
    expect(shown[0]?.id).toBe(id(800));
    expect(more).toBe(15);
    expect(shownClosed(many.slice(0, 30)).more).toBe(0);
  });
  it('a one-digit search is a table or a total, never a folio', () => {
    const bills = [closed(5, 1, { folio: 'A-0013' }), closed(6, 2, { folio: 'A-0007' })];
    expect(searchClosedChecks(bills, '3', {}).map((o) => o.id)).toEqual([]);
    expect(searchClosedChecks(bills, 'a-0013', {}).map((o) => o.id)).toEqual([id(5)]);
  });
});

describe('searchClosedChecks (TM-1844)', () => {
  const names = { [id(300)]: 'Ana López', [id(301)]: 'Beto Ruiz' };
  const bills = [
    closed(1, 1, { table_label: '12', assigned_to: id(300), totals: { total: 14550 } as never }),
    closed(2, 2, { table_label: '3', assigned_to: id(301), totals: { total: 8000 } as never }),
    closed(3, 3, {
      table_label: null,
      table_id: null,
      name: 'Sr. Pérez',
      totals: { total: 23000 } as never,
    }),
  ];
  const find = (q: string) => searchClosedChecks(bills, q, names).map((o) => o.id);

  it('an empty search lists everything', () => {
    expect(find('  ')).toEqual(bills.map((o) => o.id));
  });
  it('finds by table, with or without the word Mesa', () => {
    expect(find('12')).toEqual([id(1)]);
    expect(find('mesa 3')).toEqual([id(2)]);
  });
  it('finds by waiter, ignoring case and accents', () => {
    expect(find('lopez')).toEqual([id(1)]);
    expect(find('BETO')).toEqual([id(2)]);
  });
  it('finds by the name given to the order', () => {
    expect(find('perez')).toEqual([id(3)]);
  });
  it('finds by total, as typed from the card', () => {
    expect(find('$145.50')).toEqual([id(1)]);
    expect(find('145')).toEqual([id(1)]);
    expect(find('230')).toEqual([id(3)]);
    expect(find('80.00')).toEqual([id(2)]);
  });
  it('says nothing for what no bill has', () => {
    expect(find('999')).toEqual([]);
  });
});

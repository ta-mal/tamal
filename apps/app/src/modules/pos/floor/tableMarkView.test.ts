import type { PinSession, Table } from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import { openTestDb } from '../../../db/drivers/node.testing';
import { migrate } from '../../../db/schema';
import { applySnapshot } from '../../../local/apply';
import { id, snapshotOf } from '../../../local/fixtures.testing';
import { markTable } from '../../../local/tableMarks';
import { freeCount, holdTimes, seatAnyway, tableMark } from './tableMarkView';

/**
 * #1923 (proposed, "apartar-mesa"): what a table shows, the hours offered, the area's count of free
 * tables, and "Sentar" (takes a hold off, never the out-of-service mark, and always opens).
 */
const HELD = { held: true, held_for: '21:00', name: 'García', changed_at: '2026-12-28T20:00:00Z' };
const OUT = { out_of_service: true, changed_at: '2026-12-28T20:00:00Z' };
const table = (over: Partial<Table> = {}): Table => ({
  id: id(401),
  area_id: id(400),
  label: '1',
  version: 1,
  ...over,
});

describe('what a table shows', () => {
  it('none, held, or out of service (which wins)', () => {
    expect(tableMark(table())).toBeNull();
    expect(tableMark(table({ hold: { ...HELD, held: false } }))).toBeNull();
    expect(tableMark(table({ hold: HELD }))).toBe('held');
    expect(tableMark(table({ hold: HELD, service: OUT }))).toBe('out');
    expect(tableMark(table({ service: { ...OUT, out_of_service: false } }))).toBeNull();
  });
});

describe('the area\'s "N de M libres"', () => {
  it('does not count a held or an out-of-service table as free', () => {
    const tables = [
      { table: table({ id: id(1) }), orders: [] },
      { table: table({ id: id(2), hold: HELD }), orders: [] },
      { table: table({ id: id(3), service: OUT }), orders: [] },
      { table: table({ id: id(4) }), orders: [{} as never] },
    ];
    expect(freeCount(tables)).toBe(1);
  });
});

describe('the hours a hold is offered', () => {
  it("are the next half hours in the location's time", () => {
    // 20:40 UTC is 14:40 in Mexico City (no daylight time in December)
    const times = holdTimes(Date.parse('2026-12-28T20:40:00Z'), 'America/Mexico_City');
    expect(times.slice(0, 3)).toEqual(['15:00', '15:30', '16:00']);
    expect(times).toHaveLength(8);
  });

  it('goes on past midnight', () => {
    const times = holdTimes(Date.parse('2026-12-29T05:20:00Z'), 'America/Mexico_City'); // 23:20
    expect(times.slice(0, 3)).toEqual(['23:30', '00:00', '00:30']);
  });
});

describe('"Sentar" on a marked table', () => {
  const SESSION: PinSession = {
    id: id(77),
    staff_id: id(44),
    device_id: id(900),
    started_at: '2026-12-28T19:00:00Z',
    proof: 'B'.repeat(43) + '=',
  };
  async function floorWith(over: Partial<Table>) {
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ tables: [{ id: id(401), area_id: id(400), label: '1', version: 1, ...over }] }),
    );
    return db;
  }
  const read = async (db: Awaited<ReturnType<typeof floorWith>>) => {
    const [row] = await db.query(`SELECT doc FROM floor_table WHERE id = ?`, [id(401)]);
    return JSON.parse(String(row?.doc)) as Table;
  };

  it('takes the hold off, then opens the table', async () => {
    const db = await floorWith({ hold: { ...HELD, by: id(5) } });
    const open = vi.fn();
    await seatAnyway({
      table: table({ hold: HELD }),
      clear: () =>
        markTable(db, {
          tableId: id(401),
          kind: 'hold',
          on: false,
          session: SESSION,
          nowMs: Date.parse('2026-12-28T21:00:00Z'),
        }),
      open,
    });
    expect((await read(db)).hold?.held).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens a table out of service and leaves the mark on', async () => {
    const db = await floorWith({ service: { ...OUT, by: id(5) } });
    const open = vi.fn();
    const clear = vi.fn();
    await seatAnyway({ table: table({ service: OUT }), clear, open });
    expect(clear).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
    expect((await read(db)).service?.out_of_service).toBe(true);
  });

  it('opens the table even when taking the hold off fails', async () => {
    const open = vi.fn();
    await seatAnyway({
      table: table({ hold: HELD }),
      clear: () => Promise.reject(new Error('no database')),
      open,
    });
    expect(open).toHaveBeenCalledTimes(1);
  });
});

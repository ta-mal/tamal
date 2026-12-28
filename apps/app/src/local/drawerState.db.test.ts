import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { readDrawerState, readEarlyCash } from './drawerState';

/**
 * #1954 (proposed, "caja-cerrada"): the reads behind "Caja cerrada" and "Efectivo cobrado antes
 * de abrir caja", on a real SQLite: the shift a charge here goes into, its opener's name, and
 * only the orders holding a cash payment of this tablet (the query filters them before parsing).
 */
const HERE = 'dev-fresh';
const LOC = 'loc-1';

async function tablet(shifts: object[], orders: object[]) {
  const db = openTestDb();
  await migrate(db);
  await db.batch([
    { sql: `INSERT INTO local_state (key, value) VALUES ('location_id', ?)`, params: [LOC] },
    {
      sql: `INSERT INTO staff (id, sort_order, name, doc) VALUES ('beto', 1, 'Beto', '{}')`,
      params: [],
    },
    ...shifts.map((s) => ({
      sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
      params: [(s as { id: string }).id, (s as { status: string }).status, JSON.stringify(s)],
    })),
    ...orders.map((o) => ({
      sql: `INSERT INTO pos_order (id, status, doc) VALUES (?, 'closed', ?)`,
      params: [(o as { id: string }).id, JSON.stringify(o)],
    })),
  ]);
  return db;
}

const BETO = {
  id: 'beto-shift',
  location_id: LOC,
  device_id: 'dev-caja',
  opened_at: '2026-12-28T13:00:00Z',
  opened_by: 'beto',
  status: 'open',
};
const cash = (id: string, over: object = {}) => ({
  id,
  shift_id: 'beto-shift',
  method: 'cash',
  amount: 8500,
  tip: 500,
  at_table: false,
  created_at: '2026-12-28T15:00:00Z',
  device_id: HERE,
  reversal: null,
  ...over,
});

describe('the drawer reads on the tablet database (#1954)', () => {
  it('names the other register a charge here goes into, while this tablet has none', async () => {
    const db = await tablet([BETO], []);
    expect(await readDrawerState(db, HERE)).toEqual({
      mine: false,
      other: { shiftId: 'beto-shift', name: 'Beto' },
    });
    expect(await readDrawerState(db, 'dev-caja')).toEqual({ mine: true, other: null });
  });

  it('sums only this tablet cash, past orders with none, another tablet or no payments', async () => {
    const db = await tablet(
      [BETO],
      [
        { id: 'o1', location_id: LOC, payments: [cash('p1'), cash('p2', { method: 'card' })] },
        { id: 'o2', location_id: LOC, payments: [cash('p3', { device_id: 'dev-caja' })] },
        { id: 'o3', location_id: LOC },
        { id: 'o4', location_id: LOC, payments: [] },
        { id: 'o5', location_id: LOC, payments: [cash('p4', { amount: 1000, tip: 0 })] },
      ],
    );
    expect(await readEarlyCash(db, HERE)).toEqual([
      { shiftId: 'beto-shift', openedBy: 'beto', amount: 8500 + 500 + 1000 },
    ]);
  });

  it('reads nothing while no other register is open', async () => {
    const db = await tablet([], [{ id: 'o1', location_id: LOC, payments: [cash('p1')] }]);
    expect(await readEarlyCash(db, HERE)).toEqual([]);
  });
});

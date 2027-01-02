import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { id, LOCATION_ID, order, snapshotOf } from './fixtures.testing';
import { readClosedChecks } from './queries';

// #1994 on main's card list (#1983 reads cards, not whole bills): a bill a guest left without
// paying, with a manager's say-so, owes no "Falta cobrar" on "Cuentas cerradas"; only a dish
// added after the walkout does, and a walkout with no manager counts for nothing.
const NOW = Date.parse('2026-12-28T21:00:00Z');

const walk: OrderEvent = {
  id: id(501),
  kind: 'walked_out',
  at: '2026-12-28T20:00:40Z',
  by: id(11),
  authorized_by: id(301),
  device_id: id(900),
  data: { cycle: 0, amount: 8000 },
} as unknown as OrderEvent;

function walkedOut(n: number, due: number, events: OrderEvent[] = [walk]): Order {
  return {
    ...order(n, 'closed'),
    location_id: LOCATION_ID,
    closed_at: '2026-12-28T20:00:40Z',
    table_label: String(n),
    table_id: id(400 + n),
    lines: [],
    checks: [],
    payments: [],
    events,
    reopen_count: 0,
    totals: { total: 13000 + due - 8000, paid: 5000, due },
  } as unknown as Order;
}

async function dueOf(bill: Order): Promise<number | undefined> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ shift_orders: [bill] }));
  const [card] = await readClosedChecks(db, NOW);
  return card?.totals.due;
}

async function walkoutOf(bill: Order) {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ shift_orders: [bill] }));
  const [card] = await readClosedChecks(db, NOW);
  return card?.walkout;
}

describe('Cuentas cerradas card names a walkout (TM-2342)', () => {
  it('carries the amount and who allowed it', async () => {
    expect(await walkoutOf(walkedOut(4, 8000))).toEqual({ amount: 8000, by: id(301) });
  });

  it('carries nothing without a manager, or on a bill that was not walked out', async () => {
    expect(await walkoutOf(walkedOut(5, 8000, [{ ...walk, authorized_by: null }]))).toBeNull();
    expect(await walkoutOf(walkedOut(6, 0, []))).toBeNull();
  });
});

describe('Cuentas cerradas and a walkout (#1994)', () => {
  it('owes nothing when the manager let the unpaid rest go', async () => {
    expect(await dueOf(walkedOut(1, 8000))).toBe(0);
  });

  it('owes only a dish added after the walkout', async () => {
    expect(await dueOf(walkedOut(2, 10000))).toBe(2000);
  });

  it('owes the whole due when the walkout has no manager', async () => {
    expect(await dueOf(walkedOut(3, 8000, [{ ...walk, authorized_by: null }]))).toBe(8000);
  });
});

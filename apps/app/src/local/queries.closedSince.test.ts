import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { doubleCharges } from './doubleCharge';
import { billOf, instant } from './doubleCharge.testing';
import { id, pullOf, snapshotOf } from './fixtures.testing';
import { readClosedChecks, readClosedSince } from './queries';

/**
 * TM-2151: a check charged twice stays in Alertas and Caja until its extra payment is taken back,
 * however many bills close after it: `readClosedSince` reads every bill with two payments or more
 * closed in the last 12 hours (the floor's "Cuentas cerradas" shows only the newest 30), paid
 * take-outs included.
 */
const pay = (t: number, by: string, amount = 13000) => ({
  amount,
  tip: 0,
  t,
  by,
  reversed: false,
});

describe('readClosedSince (TM-2151)', () => {
  it('keeps a check charged twice after 40 more bills close, and a paid take-out', async () => {
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf());
    const twice = billOf(13000, [pay(10, id(12)), pay(12, id(13))], { id: id(5000) });
    // Half of them split in two payments (read, never a double charge); half paid once (not read).
    const later = Array.from({ length: 40 }, (_, n) =>
      billOf(
        13000,
        n % 2 === 0
          ? [pay(100 + n, id(12), 6500), pay(100 + n, id(13), 6500)]
          : [pay(100 + n, id(12))],
        { id: id(5001 + n), closed_at: instant(100 + n), updated_at: instant(100 + n) },
      ),
    );
    const takeout = billOf(13000, [pay(200, id(12)), pay(201, id(13))], {
      id: id(5100),
      channel: 'takeout',
      name: 'Rosa',
      closed_at: instant(201),
      updated_at: instant(201),
    });
    // A closed bill with no payments key at all (a $0 one): never read.
    const noPayments: Order = {
      ...billOf(0, [], { id: id(5200), closed_at: instant(202), updated_at: instant(202) }),
    };
    delete noPayments.payments;
    await applyPull(db, pullOf('1', { orders: [twice, ...later, takeout, noPayments] }));
    const now = Date.parse(instant(300));

    const floor = await readClosedChecks(db, now);
    expect(floor.map((o) => o.id)).not.toContain(twice.id);
    const all = await readClosedSince(db, now);
    expect(all).toHaveLength(22);
    expect(all.every((o) => (o.payments ?? []).length > 1)).toBe(true);
    expect(all.filter((o) => doubleCharges(o).length > 0).map((o) => o.id)).toEqual([
      takeout.id,
      twice.id,
    ]);
    // Older than 12 hours: gone.
    expect(await readClosedSince(db, Date.parse(instant(10)) + 13 * 3600_000)).toEqual([]);
  });
});

import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { id, order, pullOf, snapshotOf } from './fixtures.testing';

// TM-1844: the tablet keeps a week of closed bills (7 business days, today's included) so a
// waiter finds a regular's last order; an older one goes when a pull ends.
const closedOn = (n: number, day: string): Order => ({
  ...order(n, 'closed'),
  business_date: day,
  payments: [],
});

describe('closed bills kept for a week (TM-1844)', () => {
  it('keeps the closed bills of the last 7 business days and prunes older ones', async () => {
    const db = openTestDb();
    await migrate(db);
    // Server time 2026-12-13 18:00Z: the business today is 2026-12-13 (cutoff 04:00, Mexico).
    await applySnapshot(db, snapshotOf());
    await applyPull(
      db,
      pullOf('11', {
        orders: [
          closedOn(520, '2026-12-13'),
          closedOn(521, '2026-12-07'), // the 7th business day: still kept
          closedOn(522, '2026-12-06'), // the 8th: gone
        ],
      }),
    );
    const kept = (await db.query(`SELECT id FROM pos_order ORDER BY id`)).map((r) => r.id);
    expect(kept).toContain(id(520));
    expect(kept).toContain(id(521));
    expect(kept).not.toContain(id(522));
  });
});

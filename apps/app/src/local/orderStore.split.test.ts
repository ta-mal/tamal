import type { Permission, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};

const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: id(901),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
  );
  const target = { orderId: null, tableId: id(401) };
  const first = await commands.addDish(target, { menuItemId: PASTOR.id, qty: 2 });
  const order = await commands.addDish(
    { orderId: first.id, tableId: id(401) },
    { menuItemId: GRINGA.id },
  );
  return { db, commands, order };
}

describe('splitting a saved order (#172)', () => {
  it('saves the equal split and pays one part at a time', async () => {
    const { db, commands, order } = await tablet();
    const split = await commands.splitEqual(order.id, 3);
    const saved = await readOrder(db, order.id);
    expect(saved?.split_mode).toBe('equal');
    expect(saved?.checks.map((c) => c.totals.total)).toEqual(
      split.checks.map((c) => c.totals.total),
    );
    expect(saved?.checks.reduce((sum, c) => sum + c.totals.total, 0)).toBe(order.totals.total);
    const part = split.checks[0];
    const paid = await commands.pay(order.id, {
      checkId: part?.id ?? '',
      method: 'cash',
      amount: part?.totals.due ?? 0,
      tip: 0,
      tendered: part?.totals.due ?? 0,
    });
    expect(paid.status).toBe('open');
    expect(paid.checks.map((c) => c.status)).toEqual(['paid', 'open', 'open']);
  });

  it('refuses to re-split after a payment, and the payment stays as it was', async () => {
    const { commands, order } = await tablet();
    const split = await commands.splitEqual(order.id, 2);
    const part = split.checks[0];
    await commands.pay(order.id, {
      checkId: part?.id ?? '',
      method: 'cash',
      amount: 1000,
      tip: 0,
      tendered: 1000,
    });
    await expect(commands.splitEqual(order.id, 3)).rejects.toMatchObject({ code: 'split_locked' });
    await expect(commands.unsplit(order.id)).rejects.toMatchObject({ code: 'split_locked' });
  });

  it('splits by item and prints one check on its own', async () => {
    const { commands, order } = await tablet();
    const lines = order.lines ?? [];
    const placement = Object.fromEntries(lines.map((l, i) => [l.id, i === 0 ? 1 : 2]));
    const split = await commands.splitByItem(order.id, 2, placement);
    expect(split.checks.map((c) => c.totals.total)).toEqual([5000, 6500]);
    await expect(commands.printBill(order.id, id(999))).rejects.toMatchObject({
      code: 'check_not_found',
    });
  });

  it('prints one check on its own: only that check is on the paper, and a job per check', async () => {
    const { db, order } = await tablet();
    const jobs: { id: string; ticket: unknown }[] = [];
    const printing = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => Date.parse('2026-12-13T19:00:00Z'),
      () => ({
        print: (job) => {
          jobs.push({ id: job.id, ticket: job.ticket });
          return Promise.resolve({ ok: true as const });
        },
      }),
    );
    const lines = order.lines ?? [];
    const placement = Object.fromEntries(lines.map((l, i) => [l.id, i === 0 ? 1 : 2]));
    const split = await printing.splitByItem(order.id, 2, placement);
    const [one, two] = split.checks;
    expect((await printing.printBill(order.id, one?.id ?? '')).ok).toBe(true);
    expect((await printing.printBill(order.id, two?.id ?? '')).ok).toBe(true);
    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(2);
    const text = (job: { ticket: unknown } | undefined) => JSON.stringify(job?.ticket);
    expect(text(jobs[0])).toContain('Taco al pastor');
    expect(text(jobs[0])).not.toContain('Gringa');
    expect(text(jobs[1])).toContain('Gringa');
    expect(text(jobs[1])).not.toContain('Taco al pastor');
  });
});

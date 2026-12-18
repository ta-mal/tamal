import {
  ApiError,
  centavos,
  type CheckPayLink,
  type Permission,
  type PosSnapshot,
  type Shift,
  type Station,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';
import type { PayLinkCall } from './payLink';

// #905: the pre-check asks the server for the check's one-time pay link and prints it as a QR;
// with no answer it prints as always plus one short line, and it never holds the link.

const URL = 'https://tamal.app/p#q2sVb0mEYp9xK3TzA1cHfQ';
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const COCINA: Station = {
  id: id(750),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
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
const QR_ON = { qr_pay_enabled: true } as PosSnapshot['settings'];
const link = (checkId: string): CheckPayLink => ({
  order_id: 'o',
  check_id: checkId,
  url: URL,
  amount: centavos(100),
  created_at: '2026-12-17T14:00:00Z',
  expires_at: '2026-12-17T17:00:00Z',
});

interface Extras {
  /** #1073: the tablet's push, run before the link is asked for. */
  syncNow?: (db: LocalDb) => Promise<void>;
  /** #1073: what the printer says before the link is asked for. */
  ready?: () => Promise<PrintOutcome>;
}

async function tablet(settings: PosSnapshot['settings'], answer: PayLinkCall, extras: Extras = {}) {
  const jobs: PrintJob[] = [];
  const paper = { answer: { ok: true } as PrintOutcome };
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve(paper.answer);
    },
    ...(extras.ready === undefined ? {} : { ready: extras.ready }),
  };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      open_shifts: [SHIFT],
      staff: [ANA],
      stations: [COCINA],
      menu_items: [{ ...PASTOR, station_id: COCINA.id }],
      settings,
    }),
  );
  const asked: { orderId: string; checkId: string }[] = [];
  const call: PayLinkCall = (name, args) => {
    asked.push(args.path);
    return answer(name, args);
  };
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
    call,
    extras.syncNow === undefined ? undefined : () => extras.syncNow?.(db) ?? Promise.resolve(),
  );
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  return { commands, order, jobs, asked, db, paper };
}

const qrs = (job: PrintJob | undefined) =>
  (job?.ticket.blocks ?? []).filter((b) => b.type === 'qr');
const words = (job: PrintJob | undefined) =>
  (job?.ticket.blocks ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : []));
const refused = (status: number) =>
  new ApiError({
    operation: 'createCheckPayLink',
    code: status === 409 ? 'nothing_due' : 'not_found',
    status,
    message: 'no',
    messageEs: 'No.',
  });

describe('the pay link on the pre-check', () => {
  it('asks for the order’s only check and prints the link as a QR', async () => {
    const { commands, order, jobs, asked } = await tablet(QR_ON, (_, args) =>
      Promise.resolve(link(args.path.checkId)),
    );
    expect(await commands.printBill(order.id)).toEqual({ ok: true });
    expect(asked).toEqual([{ orderId: order.id, checkId: order.checks[0]?.id }]);
    expect(qrs(jobs[0])).toEqual([{ type: 'qr', data: URL }]);
  });

  it('prints as always, plus one short line, when the server cannot be reached', async () => {
    const { commands, order, jobs } = await tablet(QR_ON, () =>
      Promise.reject(new TypeError('offline')),
    );
    expect(await commands.printBill(order.id)).toEqual({ ok: true });
    expect(qrs(jobs[0])).toEqual([]);
    expect(words(jobs[0])).toContain('Sin QR por ahora: pide a tu mesero que te cobre.');
  });

  it('prints nothing extra when the server says nothing can be paid by QR', async () => {
    const { commands, order, jobs } = await tablet(QR_ON, () => Promise.reject(refused(409)));
    await commands.printBill(order.id);
    expect(qrs(jobs[0])).toEqual([]);
    expect(words(jobs[0]).join(' ')).not.toContain('QR');
  });

  it('never asks where pay at the table is off', async () => {
    const { commands, order, jobs, asked } = await tablet({} as PosSnapshot['settings'], (_, a) =>
      Promise.resolve(link(a.path.checkId)),
    );
    await commands.printBill(order.id);
    expect(asked).toEqual([]);
    expect(qrs(jobs[0])).toEqual([]);
  });

  it('a retry after a timed-out print is a new job, because its new link ended the first paper’s', async () => {
    const { commands, order, jobs, paper } = await tablet(QR_ON, (_, a) =>
      Promise.resolve(link(a.path.checkId)),
    );
    paper.answer = { ok: false, reason: 'timeout' };
    await commands.printBill(order.id);
    paper.answer = { ok: true };
    await commands.printBill(order.id);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]?.id).not.toBe(jobs[1]?.id);
    expect(jobs.map((j) => j.id).join()).not.toContain('q2sVb0mEYp9xK3TzA1cHfQ');
  });

  it('does not ask for a takeout or counter order: no guest sits at a table to scan it', async () => {
    const { commands, jobs, asked } = await tablet(QR_ON, (_, a) =>
      Promise.resolve(link(a.path.checkId)),
    );
    const takeout = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    expect(await commands.printBill(takeout.id)).toEqual({ ok: true });
    expect(asked).toEqual([]);
    expect(qrs(jobs[0])).toEqual([]);
    expect(words(jobs[0]).join(' ')).not.toContain('QR');
  });

  it('never holds another table’s commands while the server does not answer', async () => {
    const { commands, order } = await tablet(
      QR_ON,
      () => new Promise<CheckPayLink>(() => undefined),
    );
    const slow = commands.printBill(order.id); // waits for the server, up to 4 s
    const other = await Promise.race([
      commands
        .addDish(
          { orderId: null, tableId: null, channel: 'counter' },
          { menuItemId: PASTOR.id, qty: 1 },
        )
        .then(() => 'done'),
      new Promise((resolve) => {
        setTimeout(() => {
          resolve('held');
        }, 1500);
      }),
    ]);
    expect(other).toBe('done');
    void slow;
  });

  it('asks once per check on a split, and not for the whole bill of a split table', async () => {
    const { commands, order, jobs, asked } = await tablet(QR_ON, (_, a) =>
      Promise.resolve(link(a.path.checkId)),
    );
    const split = await commands.splitEqual(order.id, 2);
    await commands.printBill(order.id);
    expect(asked).toEqual([]);
    expect(qrs(jobs[0])).toEqual([]);
    const second = split.checks[1]?.id ?? '';
    await commands.printBill(order.id, second);
    expect(asked).toEqual([{ orderId: order.id, checkId: second }]);
    expect(qrs(jobs[1])).toHaveLength(1);
  });

  it('#1073: pushes the order before asking, so the amount is the one the guest owes', async () => {
    const trail: string[] = [];
    const { commands, order, jobs } = await tablet(
      QR_ON,
      (_, a) => {
        trail.push('link');
        return Promise.resolve(link(a.path.checkId));
      },
      {
        syncNow: async (db) => {
          trail.push('push');
          await db.batch([{ sql: 'DELETE FROM order_pending' }]);
        },
      },
    );
    expect(await commands.printBill(order.id)).toEqual({ ok: true });
    expect(trail).toEqual(['push', 'link']);
    expect(qrs(jobs[0])).toHaveLength(1);
  });

  it('#1073: an order the server already has costs no sync cycle', async () => {
    let cycles = 0;
    const { commands, order, db, jobs } = await tablet(
      QR_ON,
      (_, a) => Promise.resolve(link(a.path.checkId)),
      {
        syncNow: () => {
          cycles += 1;
          return Promise.resolve();
        },
      },
    );
    await db.batch([{ sql: 'DELETE FROM order_pending' }]);
    expect(await commands.printBill(order.id)).toEqual({ ok: true });
    expect(cycles).toBe(0);
    expect(qrs(jobs[0])).toHaveLength(1);
  });

  it('#1073: an order the push could not send gets no link, only the short line', async () => {
    const { commands, order, jobs, asked } = await tablet(
      QR_ON,
      (_, a) => Promise.resolve(link(a.path.checkId)),
      { syncNow: () => Promise.resolve() },
    );
    expect(await commands.printBill(order.id)).toEqual({ ok: true });
    expect(asked).toEqual([]);
    expect(qrs(jobs[0])).toEqual([]);
    expect(words(jobs[0])).toContain('Sin QR por ahora: pide a tu mesero que te cobre.');
  });

  it('#1073: a push that fails gets no link either', async () => {
    const { commands, order, asked } = await tablet(
      QR_ON,
      (_, a) => Promise.resolve(link(a.path.checkId)),
      { syncNow: () => Promise.reject(new TypeError('offline')) },
    );
    expect(await commands.printBill(order.id)).toEqual({ ok: true });
    expect(asked).toEqual([]);
  });

  it('#1073: an offline printer never makes a link, so the QR on the table stays good', async () => {
    const { commands, order, asked, paper } = await tablet(
      QR_ON,
      (_, a) => Promise.resolve(link(a.path.checkId)),
      { ready: () => Promise.resolve({ ok: false, reason: 'offline' }) },
    );
    paper.answer = { ok: false, reason: 'offline' };
    expect(await commands.printBill(order.id)).toEqual({ ok: false, reason: 'offline' });
    expect(asked).toEqual([]);
  });

  it('never keeps the link on the tablet: the order and its trail hold no token', async () => {
    const { commands, order, db } = await tablet(QR_ON, (_, a) =>
      Promise.resolve(link(a.path.checkId)),
    );
    expect(await commands.printBill(order.id)).toEqual({ ok: true });
    const saved = await readOrder(db, order.id);
    expect(saved?.events?.map((e) => e.kind)).toContain('precheck_printed');
    expect(JSON.stringify(saved)).not.toContain('q2sVb0mEYp9xK3TzA1cHfQ');
    for (const table of ['local_state', 'pos_order', 'order_pending']) {
      const rows = await db.query(`SELECT * FROM ${table}`, []);
      expect(JSON.stringify(rows)).not.toContain('q2sVb0mEYp9xK3TzA1cHfQ');
    }
  });
});

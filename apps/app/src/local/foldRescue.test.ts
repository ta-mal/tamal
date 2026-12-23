import type { Order, Permission, Shift, Station } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { saved } from './orderDocs';
import type { PrintDriver } from '../print/queue';
import { readOrder } from './queries';
import { mergeOrders } from './transferDocs';
import { strandedDishes } from './foldRescue';
import { stableId } from './foldIds';
import { changedAndSent, partlyOff, takenOff } from './partialVoid.testing';

/**
 * #1268: three tablets in one second. Tablet B folded its bill into A's while tablet C, which had
 * pulled only B's bill, folded C's into B's: C's dishes sit on a bill that is cancelled. The
 * tablet that made them moves them on to the bill B went into.
 */

const PERMISSIONS: Permission[] = ['pos.sell', 'pos.pay'];
const TABLE = id(401);
const DEVICE_A = id(900);
const DEVICE_B = id(901);
const DEVICE_C = id(902);

const COCINA: Station = {
  id: id(701),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

const shift: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: DEVICE_A,
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

async function must(db: Parameters<typeof readOrder>[0], orderId: string): Promise<Order> {
  const order = await readOrder(db, orderId);
  if (order === null) throw new Error(`no order ${orderId}`);
  return order;
}

/**
 * Three tablets over one local database, each with the bill it made on one table. `stable`: C's
 * fold writes its copies with ids made from the two bills, as a fold does since #1431.
 */
async function threeTablets(stable = false) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [{ ...PASTOR, station_id: COCINA.id }],
      open_shifts: [shift],
      tables: [TABLE, id(402), id(403), id(404), id(405)].map((tableId, index) => ({
        id: tableId,
        area_id: id(400),
        label: String(6 + index),
        version: 1,
      })),
      open_orders: [],
    }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const make = (deviceId: string, prefix: string) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId: ANA.id, deviceId, folioPrefix: prefix, permissions: PERMISSIONS },
      () => (clock += 1000),
      () => driver,
    );
  const [a, b, c] = [make(DEVICE_A, 'A'), make(DEVICE_B, 'B'), make(DEVICE_C, 'C')] as const;
  const write = (order: Order) =>
    db.batch([
      {
        sql: `UPDATE pos_order SET status = ?, table_id = ?, doc = ? WHERE id = ?`,
        params: [order.status, order.table_id ?? null, JSON.stringify(order), order.id],
      },
    ]);
  /** A bill a tablet opened on table 6 before it knew of any other (it opens on a table of its own). */
  const bill = async (who: typeof a, qty: number, own: string) => {
    const made = await who.addDish({ orderId: null, tableId: own }, { menuItemId: PASTOR.id, qty });
    const doc = { ...made, table_id: TABLE, table_label: '6' };
    await write(doc);
    return doc;
  };

  const first = await bill(a, 2, id(402));
  const second = await bill(b, 3, id(403));
  const third = await bill(c, 5, id(404));
  // Tablet B joins its bill into A's (it has not heard of C's yet).
  const onlyAB = (await b.joinTableBills(TABLE, 'auto')) === first.id;
  const cancelled = await must(db, second.id);
  // Tablet C, which knew only B's bill (still open then), folded its own into it. Its change
  // reaches the server only now, when B's bill is cancelled there: what its fold left on B is
  // new lines on a cancelled order.
  const reopened = { ...cancelled, status: 'open', cancelled_at: null } as Order;
  const copyIds: Record<string, string> = {};
  for (const line of stable ? (third.lines ?? []) : []) {
    copyIds[line.id] = await stableId('line', line.id, second.id);
  }
  const folded = mergeOrders(
    await must(db, third.id),
    reopened,
    { by: ANA.id, deviceId: DEVICE_C, now: clock + 500 },
    { automatic: true, sameParty: true, copyIds },
  );
  const stranded = saved(
    cancelled,
    folded.target.updated_at,
    { lines: folded.target.lines ?? [] },
    (folded.target.events ?? []).slice((cancelled.events ?? []).length),
  );
  await write(folded.source);
  await write(stranded);
  return { db, a, b, c, first, second, third, onlyAB, write, bill };
}

const standing = (order: Order | null) => (order?.lines ?? []).filter((line) => line.void == null);

describe('dishes left on a cancelled bill that was folded away (#1268)', () => {
  it('only the tablet that made them has stranded dishes to move', async () => {
    const t = await threeTablets();
    expect(t.onlyAB).toBe(true);
    const order = await must(t.db, t.second.id);
    expect(order.status).toBe('cancelled');
    expect(strandedDishes(order, DEVICE_C).map((line) => line.qty)).toEqual(['5']);
    expect(strandedDishes(order, DEVICE_A)).toEqual([]);
    expect(strandedDishes(order, DEVICE_B)).toEqual([]);
  });

  it('leaves a dish with an approved open price where it is: the server cannot back its copy', async () => {
    const t = await threeTablets();
    const order = await must(t.db, t.second.id);
    const approved = {
      ...order,
      lines: (order.lines ?? []).map((line) =>
        line.device_id === DEVICE_C
          ? { ...line, price_approval: { staff_id: ANA.id, proof: 'p' } }
          : line,
      ),
    } as unknown as Order;
    expect(strandedDishes(approved, DEVICE_C)).toEqual([]);
    await t.write(approved);
    expect(await t.c.rescueStrandedDishes()).toEqual([]);
  });

  it('the maker moves them to the bill the cancelled one went into: no dish lost, none twice', async () => {
    const t = await threeTablets();
    expect(await t.a.rescueStrandedDishes()).toEqual([]);
    expect(await t.b.rescueStrandedDishes()).toEqual([]);
    expect(await t.c.rescueStrandedDishes()).toEqual([t.first.id]);

    const stays = await readOrder(t.db, t.first.id);
    expect(stays?.status).toBe('open');
    expect(
      standing(stays)
        .map((line) => line.qty)
        .sort(),
    ).toEqual(['2', '3', '5']);
    expect(stays?.totals.total).toBe(
      t.first.totals.total + t.second.totals.total + t.third.totals.total,
    );
    const gone = await readOrder(t.db, t.second.id);
    expect(standing(gone)).toEqual([]);
    expect(gone).toMatchObject({ status: 'cancelled', merged_into_order_id: t.first.id });
    // The moved dishes are voided as a join does it (not prepared), and the audit trail says so.
    const moved = (gone?.lines ?? []).filter((line) => line.void?.reason_code === 'merged');
    expect(moved.length).toBe(2);
    expect(moved.every((line) => line.void?.was_prepared === false)).toBe(true);
    expect(
      gone?.events?.filter((e) => e.kind === 'merged_out' && e.device_id === DEVICE_C),
    ).toHaveLength(1);
    expect(
      stays?.events?.filter((e) => e.kind === 'merged_in' && e.device_id === DEVICE_C),
    ).toHaveLength(1);
    const pending = await t.db.query(`SELECT order_id FROM order_pending`);
    expect(pending.map((row) => String(row.order_id))).toEqual(
      expect.arrayContaining([t.first.id, t.second.id]),
    );
    // Done: asking again moves nothing.
    expect(await t.c.rescueStrandedDishes()).toEqual([]);
    expect(standing(await readOrder(t.db, t.first.id))).toHaveLength(3);
  });

  it('follows a chain of folds to the bill that is still open', async () => {
    const t = await threeTablets();
    // Bill A was folded away again into a newer bill D that this tablet knows.
    const d = await t.bill(t.a, 1, id(405));
    const a = await must(t.db, t.first.id);
    const joined = mergeOrders(a, d, {
      by: ANA.id,
      deviceId: DEVICE_A,
      now: Date.parse('2026-12-13T19:00:00Z'),
    });
    await t.write(joined.source);
    await t.write(joined.target);
    expect(await t.c.rescueStrandedDishes()).toEqual([d.id]);
    expect(
      standing(await readOrder(t.db, d.id))
        .map((line) => line.qty)
        .sort(),
    ).toEqual(['1', '2', '3', '5']);
  });

  // #1431: tablet C folded its bill into B's (ids made from the bills) and went away; tablet A's
  // tap, 20 seconds on, folded C's bill into A's with its own ids from the bills; B's bill went
  // into A's. C's dish must reach A's bill once, whichever tablet's write it holds first.
  const tapFold = async (t: Awaited<ReturnType<typeof threeTablets>>) => {
    const first = await must(t.db, t.first.id);
    const copyIds: Record<string, string> = {};
    for (const line of t.third.lines ?? []) {
      copyIds[line.id] = await stableId('line', line.id, first.id);
    }
    const now = Date.parse('2026-12-13T18:30:00Z');
    return mergeOrders(
      t.third,
      first,
      { by: ANA.id, deviceId: DEVICE_A, now },
      {
        automatic: true,
        sameParty: true,
        copyIds,
      },
    ).target;
  };
  const fives = (order: Order | null) => standing(order).filter((line) => line.qty === '5');

  it('does not copy a dish again that another tablet folded into the open bill (#1431)', async () => {
    const t = await threeTablets(true);
    await t.write(await tapFold(t));
    expect(fives(await readOrder(t.db, t.first.id))).toHaveLength(1);
    await t.c.rescueStrandedDishes();
    const stays = await readOrder(t.db, t.first.id);
    expect(fives(stays)).toHaveLength(1);
    expect(stays?.totals.total).toBe(
      t.first.totals.total + t.second.totals.total + t.third.totals.total,
    );
  });

  it('moves the dish with the id the other tablet fold gives it, so the server adds it once (#1431)', async () => {
    const t = await threeTablets(true);
    expect(await t.c.rescueStrandedDishes()).toEqual([t.first.id]);
    const dish = (t.third.lines ?? [])[0];
    const moved = fives(await readOrder(t.db, t.first.id));
    expect(moved.map((line) => line.id)).toEqual([
      await stableId('line', dish?.id ?? '', t.first.id),
    ]);
  });

  it('does not copy the dish again when the bill the tap put it on was folded on (#1431)', async () => {
    const t = await threeTablets(true);
    const a = await tapFold(t);
    // A's bill then went into a newer bill D with a manager's PIN join (new ids).
    const d = await t.bill(t.a, 1, id(405));
    const joined = mergeOrders(a, d, {
      by: ANA.id,
      deviceId: DEVICE_A,
      now: Date.parse('2026-12-13T19:00:00Z'),
    });
    await t.write(joined.source);
    await t.write(joined.target);
    await t.c.rescueStrandedDishes();
    expect(fives(await readOrder(t.db, d.id))).toHaveLength(1);
  });

  it('moves the dish under an id of its own when the tap copy was taken off (#1431)', async () => {
    const t = await threeTablets(true);
    await t.write(takenOff(await tapFold(t), '5'));
    await t.c.rescueStrandedDishes();
    const stays = await must(t.db, t.first.id);
    expect(fives(stays)).toHaveLength(1);
    const ids = (stays.lines ?? []).map((line) => line.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('moves nothing when the tap copy was partly taken off (#1431)', async () => {
    const t = await threeTablets(true);
    await t.write(partlyOff(await tapFold(t), '5', '4'));
    await t.c.rescueStrandedDishes();
    const stays = await must(t.db, t.first.id);
    expect(standing(stays).map((line) => line.qty)).not.toContain('5');
    expect(standing(stays).filter((line) => line.qty === '4')).toHaveLength(1);
  });

  it.each([1, 20])(
    'moves nothing when the tap copy was changed (%i times), sent and partly taken off (#1431)',
    async (versions) => {
      const t = await threeTablets(true);
      await t.write(partlyOff(changedAndSent(await tapFold(t), '5', versions), '5', '4'));
      await t.c.rescueStrandedDishes();
      const stays = await must(t.db, t.first.id);
      expect(standing(stays).map((line) => line.qty)).not.toContain('5');
      expect(standing(stays).filter((line) => line.qty === '4')).toHaveLength(1);
    },
  );

  it('moves the dish when the tap left its copy live on a bill folded on since (#1431)', async () => {
    const t = await threeTablets(true);
    const tapped = await tapFold(t);
    const copy = fives(tapped)[0];
    // A's bill went into D on a tablet that had not seen the tap's copy: it stays live on A.
    const d = await t.bill(t.a, 1, id(405));
    const joined = mergeOrders(await must(t.db, t.first.id), d, {
      by: ANA.id,
      deviceId: DEVICE_A,
      now: Date.parse('2026-12-13T19:00:00Z'),
    });
    const lines = [...(joined.source.lines ?? []), ...(copy === undefined ? [] : [copy])];
    await t.write({ ...joined.source, lines });
    await t.write(joined.target);
    await t.c.rescueStrandedDishes();
    expect(fives(await readOrder(t.db, d.id))).toHaveLength(1);
  });

  it('leaves the dishes where they are when the bill they should go to is no longer open', async () => {
    const t = await threeTablets();
    const a = await must(t.db, t.first.id);
    await t.write({ ...a, status: 'closed', closed_at: '2026-12-13T19:00:00.000Z' });
    expect(await t.c.rescueStrandedDishes()).toEqual([]);
    expect(standing(await readOrder(t.db, t.second.id))).toHaveLength(1);
  });
});

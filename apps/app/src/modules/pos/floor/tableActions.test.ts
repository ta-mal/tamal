import { centavos, type Order, type Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor, FloorTable } from '../../../local/queries';
import { S } from '../../../strings';
import { ANA_ID, BETO_ID, lineOf, openOrderOf } from './orders.testing';
import {
  actionRows,
  freeTables,
  heldBy,
  initialsOf,
  mineFirst,
  undoStillApplies,
} from './tableActions';

const A = S.pos.floor.actions;
const table = (n: number, label: string): Table => ({
  id: id(400 + n),
  area_id: id(11),
  label,
  version: 1,
});
const T1 = table(1, '1');
const T2 = table(2, '2');
const T3 = table(3, '3');
const DISH = lineOf(1, 'Taco', 4000);

function floorOf(orders: Order[], tables = [T1, T2, T3]): Floor {
  return {
    areas: [
      {
        area: { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 },
        tables: tables.map((each) => ({
          table: each,
          orders: orders.filter((order) => order.table_id === each.id),
        })),
      },
    ],
    elsewhere: [],
    names: { [ANA_ID]: 'Ana Ruiz', [BETO_ID]: 'Beto' },
    waiters: [
      { id: ANA_ID, name: 'Ana Ruiz' },
      { id: BETO_ID, name: 'Beto' },
    ],
  };
}
const reasons = (order: Order, floor: Floor, canSell = true) =>
  Object.fromEntries(actionRows(order, floor, canSell).map((row) => [row.id, row.reason]));

describe('where a move can go (#1923)', () => {
  it('is never a held or an out-of-service table', () => {
    const at = '2026-12-13T17:00:00Z';
    const held: Table = {
      ...T2,
      hold: { held: true, held_for: '21:00', name: 'García', changed_at: at, by: ANA_ID },
    };
    const out: Table = { ...T3, service: { out_of_service: true, changed_at: at, by: ANA_ID } };
    const T4 = table(4, '4');
    const order = openOrderOf(1, { table: T1, lines: [DISH] });
    const ids = freeTables(floorOf([order], [T1, held, out, T4]), order).map((t) => t.table.id);
    expect(ids).toEqual([T4.id]);
  });
});

describe('who a table is', () => {
  it('has initials of two words, or the first two letters of one', () => {
    expect(initialsOf('Ana Ruiz')).toBe('AR');
    expect(initialsOf('Beto')).toBe('BE');
    expect(initialsOf('  ')).toBeNull();
    expect(initialsOf(null)).toBeNull();
  });

  it('lists the own tables oldest first, and not the others', () => {
    const late = openOrderOf(1, { table: T1, lines: [DISH], minutes: 30 });
    const early = openOrderOf(2, { table: T2, lines: [DISH], minutes: 5 });
    const theirs = openOrderOf(3, { table: T3, lines: [DISH], by: BETO_ID });
    const floor = floorOf([late, early, theirs]);
    const tables: FloorTable[] = floor.areas.flatMap((each) => each.tables);
    expect(mineFirst(tables, ANA_ID).map((each) => each.table.label)).toEqual(['2', '1']);
    const theirTable = tables.find((each) => each.table.id === T3.id);
    expect(theirTable !== undefined && heldBy(theirTable, ANA_ID)).toBe(false);
  });
});

describe('Deshacer', () => {
  it('puts a move or a hand over back only while the order is still as this tablet left it', () => {
    const order = openOrderOf(1, { table: T2, lines: [DISH], by: BETO_ID });
    expect(undoStillApplies(order, { tableId: T2.id })).toBe(true);
    expect(undoStillApplies(order, { staffId: BETO_ID })).toBe(true);
    // Another tablet moved it on, or handed it to someone else, or it is gone (closed).
    expect(undoStillApplies(order, { tableId: T3.id })).toBe(false);
    expect(undoStillApplies(order, { staffId: ANA_ID })).toBe(false);
    expect(undoStillApplies(undefined, { tableId: T2.id })).toBe(false);
  });
});

describe('"Liberar mesa" (#1922)', () => {
  const ids = (order: Order, canSell = true) =>
    actionRows(order, floorOf([order]), canSell).map((row) => row.id);
  const off = (at: string, reason: string) => ({
    at,
    by: ANA_ID,
    reason_code: reason,
    was_prepared: false,
  });

  it('comes first on an open table with no dish, nothing sent and no payment', () => {
    const taken = lineOf(2, 'Corona', 3500, { void: off('2026-12-13T18:01:00Z', 'not_sent') });
    const empty = openOrderOf(1, { table: T1, lines: [taken], guests: 2 });
    const rows = actionRows(empty, floorOf([empty]), true);
    expect(rows[0]).toEqual({ id: 'free', label: S.pos.release.action, reason: null });
  });

  it('is not offered with a dish on the bill, a sent dish, a payment, or no pos.sell', () => {
    const withDish = openOrderOf(1, { table: T1, lines: [DISH] });
    expect(ids(withDish)).not.toContain('free');
    const sentThenVoided = openOrderOf(2, {
      table: T1,
      lines: [
        lineOf(3, 'Taco', 4000, {
          sent_at: '2026-12-13T18:01:00Z',
          void: off('2026-12-13T18:02:00Z', 'wrong_item'),
        }),
      ],
    });
    expect(ids(sentThenVoided)).not.toContain('free');
    const paid = { ...openOrderOf(3, { table: T1 }), payments: [{ id: id(1) }] } as Order;
    expect(ids(paid)).not.toContain('free');
    expect(ids(openOrderOf(4, { table: T1 }), false)).not.toContain('free');
  });
});

describe('the actions of a table', () => {
  it('allows all six on an ordinary order', () => {
    const order = openOrderOf(1, { table: T1, lines: [DISH] });
    const other = openOrderOf(2, { table: T2, lines: [DISH], by: BETO_ID });
    expect(Object.values(reasons(order, floorOf([order, other])))).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('offers "Personas" for a table order (TM-2172), greyed when the role cannot sell', () => {
    const order = openOrderOf(1, { table: T1, lines: [DISH], guests: 4 });
    const row = actionRows(order, floorOf([order]), true).find((each) => each.id === 'guests');
    expect(row).toEqual({ id: 'guests', label: 'Personas', reason: null });
    expect(reasons(order, floorOf([order]), false).guests).toBe(A.noSell);
    // An order with no table has no guests to count.
    const takeout = openOrderOf(2, { channel: 'takeout', lines: [DISH] });
    expect(actionRows(takeout, floorOf([takeout]), true).map((each) => each.id)).not.toContain(
      'guests',
    );
  });

  it('says why each row is greyed: no dishes, already paid, split by dish, discounted', () => {
    const empty = openOrderOf(1, { table: T1 });
    expect(reasons(empty, floorOf([empty])).bill).toBe(A.noLines);
    expect(reasons(empty, floorOf([empty])).split).toBe(A.noLines);

    const paid = openOrderOf(2, { table: T1, lines: [DISH], paid: 4000 });
    const withPayment = {
      ...paid,
      payments: [{ id: id(1) }],
      totals: { ...paid.totals, due: centavos(0) },
    } as unknown as Order;
    const rows = reasons(withPayment, floorOf([withPayment]));
    expect(rows.bill).toBe(A.paidAll);
    // #1996: a paid bill is not greyed for its payment: the other bill joins into it.
    expect(rows.merge).toBe(A.noMerge);
    const other = openOrderOf(4, { table: T2, lines: [DISH] });
    expect(reasons(withPayment, floorOf([withPayment, other])).merge).toBeNull();
    const otherPaid = { ...other, payments: [{ id: id(2) }] } as unknown as Order;
    expect(reasons(withPayment, floorOf([withPayment, otherPaid])).merge).toBe(
      S.pos.transferSheet.mergePaidAll,
    );

    const split = {
      ...openOrderOf(3, { table: T1, lines: [DISH] }),
      split_mode: 'by_item',
    } as Order;
    expect(reasons(split, floorOf([split])).merge).toBe(S.pos.transferSheet.mergeSplit);
    const bySeat = { ...split, split_mode: 'by_seat' } as Order; // #1289
    expect(reasons(bySeat, floorOf([bySeat])).merge).toBe(S.pos.transferSheet.mergeSplit);

    const discounted = {
      ...openOrderOf(4, { table: T1, lines: [DISH] }),
      discount: { kind: 'percent' },
    } as unknown as Order;
    expect(reasons(discounted, floorOf([discounted])).merge).toBe(
      S.pos.transferSheet.mergeDiscounted,
    );
    // #1996: a bill with a payment and a discount on all of it still takes the discount off first,
    // even with another bill that could come in.
    const paidDiscounted = { ...discounted, payments: [{ id: id(3) }] } as unknown as Order;
    const joinable = openOrderOf(5, { table: T2, lines: [DISH] });
    expect(reasons(paidDiscounted, floorOf([paidDiscounted, joinable])).merge).toBe(
      S.pos.transferSheet.mergeDiscounted,
    );
  });

  it('greys move with no free table, join with no other check, hand over with nobody else', () => {
    const order = openOrderOf(1, { table: T1, lines: [DISH] });
    const full = floorOf([order], [T1]);
    expect(reasons(order, full).move).toBe(A.noFree);
    expect(reasons(order, full).merge).toBe(A.noMerge);
    const alone = { ...full, waiters: [{ id: ANA_ID, name: 'Ana Ruiz' }] };
    expect(reasons(order, alone).waiter).toBe(A.noWaiters);
  });

  it('greys everything that changes the order when the role cannot sell (permissions kept)', () => {
    const order = openOrderOf(1, { table: T1, lines: [DISH] });
    const rows = reasons(order, floorOf([order]), false);
    expect(rows.bill).toBeNull();
    for (const id of ['split', 'move', 'merge', 'waiter']) expect(rows[id]).toBe(A.noSell);
  });
});

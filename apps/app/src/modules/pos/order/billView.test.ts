import type { DecimalString, Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { splitBySeat, splitEqual } from '../../../local/splitDocs';
import { billView } from './billView';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const TIPS = ['10', '15', '20'] as DecimalString[];

function twoDishes(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(403), label: '3' } },
    ana(),
  );
  return computeOrder(addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2)));
}

describe('the bill on screen (#1131)', () => {
  it('shows the dishes, the order total as computed, and the tip of each preset', () => {
    const order = twoDishes();
    const view = billView(order, undefined, TIPS);
    expect(view.seq).toBeNull();
    expect(view.rows.map((row) => row.name)).toEqual((order.lines ?? []).map((l) => l.name));
    expect(view.total).toBe(order.totals.total);
    expect(view.tips.map((tip) => tip.percent)).toEqual(TIPS);
    // 10 % of the total, whole centavos, rounded half up by @tamal/money.
    expect(view.tips[0]?.amount).toBe(Math.round(order.totals.total / 10));
  });

  it('carries the free choices and the note of a dish, and keeps unlike notes apart (#1286)', () => {
    const order = twoDishes();
    const [first, second] = order.lines ?? [];
    if (first === undefined || second === undefined) throw new Error('no line');
    const modifier = {
      group_id: 'g',
      option_id: 'o',
      name: 'Maíz',
      price_delta: 0,
    };
    const asked = {
      ...order,
      lines: [
        { ...first, note: 'Sin cebolla', modifiers: [modifier] },
        { ...first, id: 'second-taco', note: null, modifiers: [modifier] },
        second,
      ],
    } as unknown as Order;
    const rows = billView(asked, undefined, []).rows;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ choices: ['Maíz'], extras: [], note: 'Sin cebolla' });
    expect(rows[1]).toMatchObject({ choices: ['Maíz'], note: null });
    expect(rows[2]).toMatchObject({ choices: [], note: null });
  });

  it('leaves out a voided dish', () => {
    const order = twoDishes();
    const [first, ...rest] = order.lines ?? [];
    if (first === undefined) throw new Error('no line');
    const voided = {
      ...order,
      lines: [{ ...first, void: { at: '2026-12-19T18:05:00Z' } }, ...rest],
    } as unknown as Order;
    expect(billView(voided, undefined, []).rows).toHaveLength(rest.length);
  });

  it('marks the dishes the kitchen has not received and still counts them in the total (#1214)', () => {
    const order = twoDishes();
    const [first, ...rest] = order.lines ?? [];
    if (first === undefined) throw new Error('no line');
    const sentFirst = {
      ...order,
      lines: [{ ...first, sent_at: '2026-12-19T18:05:00Z' }, ...rest],
    } as unknown as Order;
    const view = billView(sentFirst, undefined, []);
    expect(view.rows.map((row) => row.unsent)).toEqual([false, ...rest.map(() => true)]);
    expect(view.total).toBe(order.totals.total);
  });

  it('a check of a split by seat shows its own dishes and its part of the shared ones (#1289)', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0002', table: { id: id(404), label: '4' } },
      ana(),
    );
    const seated = addLine(
      addLine(addLine(empty, { item: PASTOR, seat: 1 }, ana(1)), { item: GRINGA, seat: 2 }, ana(2)),
      { item: AGUA },
      ana(3),
    );
    const split = splitBySeat(seated, ana(4));
    const [first, second] = split.checks;
    if (first === undefined || second === undefined) throw new Error('no checks');
    const one = billView(split, first.id, TIPS);
    expect(one.rows.map((row) => row.name)).toEqual(['Taco al pastor']);
    expect(one.shared).toEqual({ checks: 2, names: ['Agua de horchata'], amount: 1500 });
    expect(one.total).toBe(2500 + 1500);
    const two = billView(split, second.id, TIPS);
    expect(two.rows.map((row) => row.name)).toEqual(['Gringa']);
    expect(two.total).toBe(6500 + 1500);
    // the whole table shows every dish and no part
    const whole = billView(split, undefined, TIPS);
    expect(whole.rows).toHaveLength(3);
    expect(whole.shared).toBeNull();
  });

  it('a check of an equal split shows every dish and its own part of the total', () => {
    const split = splitEqual(twoDishes(), 2, ana(3));
    const second = split.checks.find((check) => check.seq === 2);
    if (second === undefined) throw new Error('no second check');
    const view = billView(split, second.id, TIPS);
    expect(view.seq).toBe(2);
    expect(view.total).toBe(second.totals.total);
    expect(view.rows).toHaveLength((split.lines ?? []).length);
  });

  it('says no tips when the location offers none', () => {
    expect(billView(twoDishes(), undefined, []).tips).toEqual([]);
  });
});

// #1148: the screen says what the paper bill says (`billTicket`).
describe('the bill on screen says what the paper bill says (#1148)', () => {
  const equalSplit = () => splitEqual(twoDishes(), 2, ana(3));
  const checkOf = (order: Order, seq: number) => {
    const found = order.checks.find((check) => check.seq === seq);
    if (found === undefined) throw new Error(`no check ${String(seq)}`);
    return found;
  };

  it('a check of an equal split shows the table total and which part it is', () => {
    const split = equalSplit();
    const second = checkOf(split, 2);
    const view = billView(split, second.id, TIPS);
    expect(view.tableTotal).toBe(split.totals.total);
    expect(view.part).toEqual({ part: 2, parts: 2 });
    // A whole order, and a split by dish, have neither.
    expect(billView(split, undefined, TIPS).tableTotal).toBeNull();
    expect(billView(twoDishes(), undefined, TIPS).part).toBeNull();
  });

  it('a check covered in part by another check payment shows what is paid, the credit and what is left', () => {
    const split = equalSplit();
    const first = checkOf(split, 1);
    const second = checkOf(split, 2);
    // Check 1 was paid 500 centavos above what it owed (#1058).
    const over = {
      ...split,
      checks: split.checks.map((check) =>
        check.id === first.id
          ? { ...check, totals: { ...check.totals, paid: check.totals.due + 500, due: -500 } }
          : check,
      ),
    } as Order;
    const view = billView(over, second.id, TIPS);
    expect(view.credit).toEqual({
      paid: null,
      taken: 500,
      due: second.totals.due - 500,
    });
    // The bill of the check that is over-paid has no credit of its own to show.
    expect(billView(over, first.id, TIPS).credit).toBeNull();
    expect(billView(split, second.id, TIPS).credit).toBeNull();
  });

  it('lists the modifiers that cost something, with their count, and not the free ones', () => {
    const order = twoDishes();
    const [first, ...rest] = order.lines ?? [];
    if (first === undefined) throw new Error('no line');
    const withMods = {
      ...order,
      lines: [
        {
          ...first,
          modifiers: [
            { id: 'm1', name: 'Queso', price_delta: 1000, qty: 2 },
            { id: 'm2', name: 'Aguacate', price_delta: 1500 },
            { id: 'm3', name: 'Sin cebolla', price_delta: 0 },
          ],
        },
        ...rest,
      ],
    } as unknown as Order;
    const [row] = billView(withMods, undefined, []).rows;
    expect(row?.extras).toEqual(['2 x Queso', 'Aguacate']);
  });

  it('#1266: two whole-kilo lines of one dish stay two rows, an old line too when the menu says kilos', () => {
    const two = addLine(addLine(twoDishes(), { item: PASTOR }, ana(3)), { item: PASTOR }, ana(4));
    const pastor = (two.lines ?? []).filter((line) => line.menu_item_id === PASTOR.id);
    expect(pastor.length).toBeGreaterThan(1);
    expect(
      billView(two, undefined, []).rows.filter((r) => r.menuItemId === PASTOR.id),
    ).toHaveLength(1);
    const flagged = (value: boolean | undefined): Order =>
      computeOrder({
        ...two,
        lines: (two.lines ?? []).map((line) =>
          line.menu_item_id === PASTOR.id ? { ...line, sold_by_weight: value } : line,
        ),
      } as Order);
    const kilos = (order: Order, items?: ReadonlySet<string>) =>
      billView(order, undefined, [], items).rows.filter((r) => r.menuItemId === PASTOR.id);
    expect(kilos(flagged(true))).toHaveLength(pastor.length);
    expect(kilos(flagged(undefined), new Set([PASTOR.id]))).toHaveLength(pastor.length);
    expect(kilos(flagged(false))).toHaveLength(1);
  });
});

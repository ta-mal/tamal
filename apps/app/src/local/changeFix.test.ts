import {
  centavos,
  type ChangeFix,
  type Order,
  type OrderEvent,
  type Payment,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  changeFixedSum,
  changeFixRows,
  drawerChangeFixed,
  fixData,
  keptChangeFixes,
  standingFixes,
} from './changeFix';

/**
 * #1810 (proposed, "corregir-cambio"): the tablet's rule for a "Corregir cambio", as the server's
 * `tamal_pos_core.change_fix` has it. The shared corte vectors prove the sums; these pin each
 * clause of the rule on small orders.
 */
const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SHIFT = uid(70);
const OTHER_SHIFT = uid(71);
const T = Date.parse('2026-12-27T18:00:00.000Z');
const at = (seconds: number): string => new Date(T + seconds * 1000).toISOString();

function payment(patch: Partial<Payment> = {}): Payment {
  return {
    id: uid(10),
    method: 'cash',
    amount: 4500,
    tip: 0,
    change: 5500,
    shift_id: SHIFT,
    created_by: uid(1),
    created_at: at(0),
    ...patch,
  } as Payment;
}

function fix(n: number, seconds: number, given: number, patch: Partial<OrderEvent> = {}) {
  return {
    id: uid(100 + n),
    kind: 'change_corrected',
    at: at(seconds),
    by: uid(1),
    device_id: uid(900),
    reason_code: 'change_fix',
    data: { payment_id: uid(10), shift_id: SHIFT, change_given: given, cycle: 0 },
    ...patch,
  } as OrderEvent;
}

const orderOf = (events: OrderEvent[], payments: Payment[] = [payment()]): Order =>
  ({ id: uid(5), folio: 'C-0001', payments, events }) as unknown as Order;

describe('a change correction (#1810)', () => {
  it('moves the drawer by the change due less the change given', () => {
    const order = orderOf([fix(1, 10, 500)]);
    expect(drawerChangeFixed([order], new Set([uid(10)]))).toBe(5000); // $55.00 due, $5.00 given
    const more = orderOf([fix(1, 10, 6500)]);
    expect(drawerChangeFixed([more], new Set([uid(10)]))).toBe(-1000); // $65.00 given
    expect(drawerChangeFixed([orderOf([fix(1, 10, 5500)])], new Set([uid(10)]))).toBe(0);
  });

  it('counts only in the drawer that counts the payment', () => {
    expect(drawerChangeFixed([orderOf([fix(1, 10, 500)])], new Set([uid(99)]))).toBe(0);
  });

  it('the latest by time stands, then by id; a second replaces the first', () => {
    const order = orderOf([fix(1, 10, 500), fix(2, 20, 5000)]);
    expect(standingFixes(order).get(uid(10))?.data.change_given).toBe(5000);
    // the same instant: the greater id stands
    const tie = orderOf([fix(2, 10, 5000), fix(1, 10, 500)]);
    expect(standingFixes(tie).get(uid(10))?.event.id).toBe(uid(102));
    // arrival order changes nothing
    const flipped = orderOf([fix(2, 20, 5000), fix(1, 10, 500)]);
    expect(drawerChangeFixed([flipped], new Set([uid(10)]))).toBe(500);
  });

  it('compares the instant to the millisecond: finer clocks are one instant', () => {
    const a = fix(1, 0, 500, { at: '2026-12-27T18:00:00.0004+00:00' });
    const b = fix(2, 0, 5000, { at: '2026-12-27T18:00:00.0009+00:00' });
    // both are 18:00:00.000: the greater id stands
    expect(standingFixes(orderOf([b, a])).get(uid(10))?.event.id).toBe(uid(102));
  });

  it('a marked correction counts nowhere and does not replace one that counts', () => {
    const order = orderOf([fix(1, 10, 500), fix(2, 20, 5000, { unproven: true })]);
    expect(drawerChangeFixed([order], new Set([uid(10)]))).toBe(5000);
    expect(standingFixes(order).get(uid(10))?.event.id).toBe(uid(101));
  });

  it('counts nothing for a payment that is not cash into the drawer, or another shift', () => {
    const card = orderOf([fix(1, 10, 500)], [payment({ method: 'card' })]);
    const table = orderOf([fix(1, 10, 500)], [payment({ at_table: true })]);
    const strange = orderOf([
      fix(1, 10, 500, {
        data: { payment_id: uid(10), shift_id: OTHER_SHIFT, change_given: 500, cycle: 0 },
      }),
    ]);
    const nobody = orderOf([fix(1, 10, 500)], []);
    for (const order of [card, table, strange, nobody]) {
      expect(drawerChangeFixed([order], new Set([uid(10)]))).toBe(0);
    }
  });

  it('a payment with no change has nothing to correct down to: a given change is a loss', () => {
    const order = orderOf([fix(1, 10, 1000)], [payment({ change: null })]);
    expect(drawerChangeFixed([order], new Set([uid(10)]))).toBe(-1000);
  });

  it('reads only the data the contract reads', () => {
    const bad = (data: Record<string, unknown>) => fixData(fix(1, 10, 0, { data } as never));
    const good = { payment_id: uid(10), shift_id: SHIFT, change_given: 500, cycle: 1 };
    expect(bad(good)).toEqual(good);
    expect(bad({ ...good, extra: 0 })).toBeNull(); // an extra field
    expect(bad({ ...good, cycle: undefined })).toBeNull(); // the cycle is needed
    expect(bad({ ...good, cycle: -1 })).toBeNull();
    expect(bad({ ...good, cycle: 10_000 })).toBeNull();
    expect(bad({ ...good, cycle: 1.5 })).toBeNull();
    expect(bad({ ...good, change_given: -1 })).toBeNull();
    expect(bad({ ...good, change_given: 5.5 })).toBeNull();
    expect(bad({ ...good, change_given: '500' })).toBeNull();
    expect(bad({ ...good, payment_id: 'ABCDEF00-0000-4000-8000-000000000010' })).toBeNull(); // not canonical
    expect(bad({ payment_id: uid(10), shift_id: SHIFT, cycle: 0 })).toBeNull();
    expect(fixData(fix(1, 10, 0, { kind: 'reopened' }))).toBeNull();
  });
});

describe('the corte rows of a change correction (#1810)', () => {
  it('lists the standing one and each marked one, by time then id', () => {
    const order = orderOf([
      fix(1, 10, 500),
      fix(2, 20, 5000),
      fix(3, 15, 9000, { unproven: true, by: uid(2) }),
    ]);
    const rows = changeFixRows([order], new Set([uid(10)]));
    expect(rows.map((r) => [r.event_id, r.counted, r.difference])).toEqual([
      [uid(103), false, 0],
      [uid(102), true, 500],
    ]);
    expect(rows[1]).toMatchObject({
      folio: 'C-0001',
      change: 5500,
      change_given: 5000,
      authorized_by: null,
    });
    expect(changeFixedSum(rows)).toBe(500);
  });

  it('names the manager who allowed it and leaves out another drawer', () => {
    const order = orderOf([fix(1, 10, 500, { authorized_by: uid(3) })]);
    expect(changeFixRows([order], new Set([uid(10)]))[0]?.authorized_by).toBe(uid(3));
    expect(changeFixRows([order], new Set())).toEqual([]);
  });

  it('keeps 50: the marked first, then the biggest difference either way', () => {
    const rows: ChangeFix[] = Array.from({ length: 53 }, (_, i) => ({
      order_id: uid(5),
      folio: 'C-0001',
      event_id: uid(200 + i),
      payment_id: uid(10),
      change: centavos(0),
      change_given: centavos(0),
      difference: centavos(i === 10 ? -9000 : i + 1),
      by: uid(1),
      at: at(i),
      counted: i !== 0,
    }));
    const kept = keptChangeFixes(rows);
    expect(kept).toHaveLength(50);
    expect(kept.some((r) => r.event_id === uid(200))).toBe(true); // the marked one
    expect(kept.some((r) => r.event_id === uid(210))).toBe(true); // the biggest, negative
    expect(kept.some((r) => r.event_id === uid(201))).toBe(false); // the smallest, left out
    expect(kept.map((r) => r.event_id)).toEqual([...kept.map((r) => r.event_id)].sort());
  });
});

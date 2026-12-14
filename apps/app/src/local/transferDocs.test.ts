import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError, sendLines } from './orderDocs';
import { changeWaiter, mergeOrders, moveTable } from './transferDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const by = (staff: number, offset = 0): Actor => ({
  by: id(staff),
  deviceId: id(900),
  now: T + offset,
});

function table(n: number, label: string, items = [PASTOR]) {
  let order = openOrder(
    {
      location: LOCATION,
      folio: `A-000${String(n)}`,
      table: { id: id(400 + n), label },
      guests: 2,
    },
    by(300),
  );
  for (const item of items) order = addLine(order, { item, qty: 2 }, by(300, 10));
  return order;
}

describe('moving a table (#170)', () => {
  it('moves the order, moves the table clock and writes table_changed', () => {
    const before = table(1, '1');
    const after = moveTable(before, { id: id(402), label: '2' }, by(300, 1000));
    expect(after.table_id).toBe(id(402));
    expect(after.table_label).toBe('2');
    expect(after.changed_at?.table).toBe('2026-12-13T18:00:01.000Z');
    expect(after.events?.at(-1)).toMatchObject({
      kind: 'table_changed',
      data: { from_table_id: id(401), to_table_id: id(402) },
    });
    expect(after.totals.total).toBe(before.totals.total);
  });

  it('is at least 1 ms after the clock it replaces, when this clock is behind', () => {
    const first = moveTable(table(1, '1'), { id: id(402), label: '2' }, by(300, 5000));
    const back = moveTable(first, { id: id(401), label: '1' }, by(300, 1000));
    expect(Date.parse(back.changed_at?.table ?? '')).toBe(
      Date.parse(first.changed_at?.table ?? '') + 1,
    );
  });

  it('changes nothing for the table it is on, and refuses a closed order or no table', () => {
    const order = table(1, '1');
    expect(moveTable(order, { id: id(401), label: '1' }, by(300, 1))).toBe(order);
    expect(() =>
      moveTable({ ...order, status: 'closed' }, { id: id(402), label: '2' }, by(300, 1)),
    ).toThrow(PosError);
    expect(() =>
      moveTable({ ...order, table_id: null }, { id: id(402), label: '2' }, by(300, 1)),
    ).toThrow(/no table/);
  });
});

describe('changing the waiter (#170)', () => {
  it('hands the order over with its own clock and an event', () => {
    const after = changeWaiter(table(1, '1'), id(301), by(300, 2000));
    expect(after.assigned_to).toBe(id(301));
    expect(after.changed_at?.assigned_to).toBe('2026-12-13T18:00:02.000Z');
    expect(after.changed_at?.table).toBeNull();
    expect(after.events?.at(-1)).toMatchObject({
      kind: 'waiter_changed',
      data: { from: id(300), to: id(301) },
    });
  });

  it('is at least 1 ms after the clock it replaces', () => {
    const first = changeWaiter(table(1, '1'), id(301), by(300, 5000));
    const back = changeWaiter(first, id(300), by(300, 100));
    expect(Date.parse(back.changed_at?.assigned_to ?? '')).toBe(
      Date.parse(first.changed_at?.assigned_to ?? '') + 1,
    );
  });

  it('changes nothing for the same waiter', () => {
    const order = table(1, '1');
    expect(changeWaiter(order, id(300), by(300, 1))).toBe(order);
  });
});

describe('merging two orders (#170)', () => {
  it('moves the dishes: the total is the sum, and the source is voided, merged out and ended', () => {
    const source = table(1, '1', [PASTOR]);
    const target = table(2, '2', [GRINGA]);
    const { source: s, target: t } = mergeOrders(source, target, by(300, 60_000));
    expect(t.totals.total).toBe(source.totals.total + target.totals.total);
    expect(s.totals.total).toBe(0);
    expect(s.merged_into_order_id).toBe(target.id);
    expect(s.status).toBe('cancelled');
    const out = s.events?.find((e) => e.kind === 'merged_out');
    const into = t.events?.find((e) => e.kind === 'merged_in');
    expect(out?.at).toBe(into?.at);
    expect(s.lines?.every((l) => l.void?.at === out?.at && l.void?.was_prepared === false)).toBe(
      true,
    );
    // the merge comes before the cancel
    expect(Date.parse(s.cancelled_at ?? '')).toBeGreaterThan(Date.parse(out?.at ?? ''));
    expect(t.guests).toBe(4);
    expect(t.changed_at?.guests).not.toBeNull();
  });

  it('copies the sent time of a sent dish and needs a manager for it', () => {
    let source = table(1, '1', [PASTOR]);
    const lineId = source.lines?.[0]?.id ?? '';
    source = sendLines(source, [lineId], null, by(300, 20));
    const target = table(2, '2', [GRINGA]);
    const copy = mergeOrders(source, target, by(300, 60_000), {
      authorizedBy: id(310),
      proofs: { [lineId]: 'proof' },
    });
    const moved = copy.target.lines?.find((l) => l.menu_item_id === PASTOR.id);
    expect(moved?.sent_at).toBe(source.lines?.[0]?.sent_at);
    expect(moved?.created_at).toBe(copy.source.events?.find((e) => e.kind === 'merged_out')?.at);
    const voided = copy.source.lines?.[0]?.void;
    expect(voided?.authorized_by).toBe(id(310));
    expect(voided?.authorization_proof).toBe('proof');
    // a manager named but no proof for the sent line: refused
    expect(() =>
      mergeOrders(source, target, by(300, 60_000), { authorizedBy: id(310), proofs: {} }),
    ).toThrow(/manager/);
  });

  it('only counting dishes are copied; a replaced version is voided but not copied', () => {
    let source = table(1, '1', [PASTOR]);
    source = addLine(source, { item: AGUA }, by(300, 50));
    const { target } = mergeOrders(source, table(2, '2'), by(300, 60_000));
    expect(target.lines?.filter((l) => l.void == null && l.superseded_by == null)).toHaveLength(3);
  });

  it('refuses a source with a discount, on a dish or on the order: no discount nobody proved is copied', () => {
    const plain = table(1, '1');
    const b = table(2, '2');
    const discount = {
      kind: 'percent',
      percent: '10',
      reason_code: 'promo',
      note: null,
      at: '2026-12-13T18:00:00.000Z',
      by: id(300),
      authorized_by: null,
      authorization_proof: null,
    } as never;
    const dished = {
      ...plain,
      lines: (plain.lines ?? []).map((l) => ({ ...l, discount })),
    };
    expect(() => mergeOrders(dished, b, by(300, 1))).toThrow(/discount/);
    expect(() => mergeOrders({ ...plain, discount }, b, by(300, 1))).toThrow(/discount/);
    expect(mergeOrders(plain, { ...b, discount }, by(300, 60_000)).target.discount).toEqual(
      discount,
    );
  });

  it('refuses itself, a paid source, a closed order and another location', () => {
    const a = table(1, '1');
    const b = table(2, '2');
    expect(() => mergeOrders(a, a, by(300, 1))).toThrow(/itself/);
    expect(() => mergeOrders({ ...a, status: 'closed' }, b, by(300, 1))).toThrow(PosError);
    expect(() => mergeOrders(a, { ...b, location_id: id(999) }, by(300, 1))).toThrow(/location/);
    expect(() => mergeOrders({ ...a, payments: [{ id: id(1) } as never] }, b, by(300, 1))).toThrow(
      /payments/,
    );
  });
});

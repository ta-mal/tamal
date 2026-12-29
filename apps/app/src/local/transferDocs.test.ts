import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError, sendLines } from './orderDocs';
import {
  changeWaiter,
  joinNeedsDiscount,
  mergeBlock,
  mergeCopyIds,
  mergeNeedsManager,
  mergeOrders,
  moveTable,
  setGuests,
  setName,
} from './transferDocs';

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

  it('changes nothing for the table it is on, and refuses a closed order', () => {
    const order = table(1, '1');
    expect(moveTable(order, { id: id(401), label: '1' }, by(300, 1))).toBe(order);
    expect(() =>
      moveTable({ ...order, status: 'closed' }, { id: id(402), label: '2' }, by(300, 1)),
    ).toThrow(PosError);
    // #1693: an order with no table moves too (transferDocs.seat.test.ts).
  });
});

describe('setting the guests later (#1134)', () => {
  it('sets the count with its own clock and no event, and clears it with null', () => {
    const open = openOrder(
      { location: LOCATION, folio: 'A-0009', table: { id: id(409), label: '9' } },
      by(300),
    );
    expect(open.guests).toBeNull();
    const four = setGuests(open, 4, by(300, 2000));
    expect(four.guests).toBe(4);
    expect(four.changed_at?.guests).toBe('2026-12-13T18:00:02.000Z');
    expect(four.changed_at?.table).toBeNull();
    expect(four.events ?? []).toHaveLength((open.events ?? []).length);
    const cleared = setGuests(four, null, by(300, 3000));
    expect(cleared.guests).toBeNull();
    expect(cleared.changed_at?.guests).toBe('2026-12-13T18:00:03.000Z');
  });

  it('changes nothing for the same count, and is 1 ms after a later clock', () => {
    const four = setGuests(table(1, '1'), 4, by(300, 5000));
    expect(setGuests(four, 4, by(300, 6000))).toBe(four);
    const back = setGuests(four, 5, by(300, 1000));
    expect(Date.parse(back.changed_at?.guests ?? '')).toBe(
      Date.parse(four.changed_at?.guests ?? '') + 1,
    );
  });

  it('refuses a closed order, a takeout order and a count outside 1 to 99', () => {
    const order = table(1, '1');
    expect(() => setGuests({ ...order, status: 'closed' }, 3, by(300, 1))).toThrow(PosError);
    expect(() => setGuests({ ...order, table_id: null }, 3, by(300, 1))).toThrow(/no table/);
    for (const bad of [0, 100, 2.5])
      expect(() => setGuests(order, bad, by(300, 1))).toThrow(PosError);
  });
});

describe('naming an order with no table (#1246)', () => {
  const takeout = () =>
    openOrder({ location: LOCATION, folio: 'C-0003', table: null, channel: 'takeout' }, by(300));

  it('opens with a name when one is given, and without one by default', () => {
    expect(takeout().name).toBeNull();
    const named = openOrder(
      { location: LOCATION, folio: 'C-0004', table: null, channel: 'takeout', name: 'Ana' },
      by(300),
    );
    expect(named.name).toBe('Ana');
  });

  it('sets the name with its own clock and no event, and clears it with null or blanks', () => {
    const open = takeout();
    const ana = setName(open, '  Ana   López ', by(300, 2000));
    expect(ana.name).toBe('Ana López');
    expect(ana.changed_at?.name).toBe('2026-12-13T18:00:02.000Z');
    expect(ana.changed_at?.note).toBeNull();
    expect(ana.events ?? []).toHaveLength((open.events ?? []).length);
    const cleared = setName(ana, '   ', by(300, 3000));
    expect(cleared.name).toBeNull();
    expect(cleared.changed_at?.name).toBe('2026-12-13T18:00:03.000Z');
    expect(setName(ana, null, by(300, 3000)).name).toBeNull();
  });

  it('changes nothing for the same name, and is 1 ms after a later clock', () => {
    const ana = setName(takeout(), 'Ana', by(300, 5000));
    expect(setName(ana, 'Ana', by(300, 6000))).toBe(ana);
    const back = setName(ana, 'Beto', by(300, 1000));
    expect(Date.parse(back.changed_at?.name ?? '')).toBe(
      Date.parse(ana.changed_at?.name ?? '') + 1,
    );
  });

  it('refuses a closed order, a table order and a name over 40 characters', () => {
    const order = takeout();
    expect(() => setName({ ...order, status: 'closed' }, 'Ana', by(300, 1))).toThrow(PosError);
    expect(() => setName(table(1, '1'), 'Ana', by(300, 1))).toThrow(/table/);
    expect(() => setName(order, 'x'.repeat(41), by(300, 1))).toThrow(PosError);
    expect(setName(order, 'x'.repeat(40), by(300, 1)).name).toBe('x'.repeat(40));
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

describe('merging two orders with no table keeps a name (#1246)', () => {
  const takeout = (n: number, name: string | null) =>
    addLine(
      openOrder(
        { location: LOCATION, folio: `C-000${String(n)}`, table: null, channel: 'takeout', name },
        by(300),
      ),
      { item: PASTOR, qty: 2 },
      by(300, 10),
    );

  it('puts the name of the bill joined away on the one that stays when it has none', () => {
    const { target } = mergeOrders(takeout(1, 'Lupe'), takeout(2, null), by(300, 60_000));
    expect(target.name).toBe('Lupe');
    expect(Date.parse(target.changed_at?.name ?? '')).toBeGreaterThan(0);
  });

  it('leaves the name of the one that stays, and a join of nameless orders nameless', () => {
    const kept = mergeOrders(takeout(1, 'Lupe'), takeout(2, 'Ana'), by(300, 60_000)).target;
    expect(kept.name).toBe('Ana');
    expect(kept.changed_at?.name).toBeNull();
    expect(mergeOrders(takeout(1, null), takeout(2, null), by(300, 60_000)).target.name).toBeNull();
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
    // #1090: the cancel names the cycle it ends, so the server counts it for this cycle
    expect(s.events?.find((e) => e.kind === 'cancelled')?.data).toMatchObject({ cycle: 0 });
    const again = mergeOrders({ ...source, reopen_count: 2 }, target, by(300, 60_000)).source;
    expect(again.events?.find((e) => e.kind === 'cancelled')?.data).toMatchObject({ cycle: 2 });
    expect(t.guests).toBe(4);
    expect(t.changed_at?.guests).not.toBeNull();
  });

  it('asks a PIN as the server does: sent anywhere on a waiter, or reopened and sent on a manager (#1096)', () => {
    const fresh = table(1, '1', [PASTOR]);
    const lineId = fresh.lines?.[0]?.id ?? '';
    const sent = sendLines(fresh, [lineId], null, by(300, 20));
    // nothing sent: nobody is asked
    expect(mergeNeedsManager(fresh, false)).toBe(false);
    expect(mergeNeedsManager({ ...fresh, reopen_count: 1 }, true)).toBe(false);
    // a sent dish: a waiter is asked, a manager is not (the check was never reopened)
    expect(mergeNeedsManager(sent, false)).toBe(true);
    expect(mergeNeedsManager(sent, true)).toBe(false);
    // the sent dish was voided since: the server still sees its sent_at, a waiter is asked
    const voided = {
      ...sent,
      lines: sent.lines?.map((l) => ({
        ...l,
        void: {
          at: '2026-12-13T18:00:30.000Z',
          by: id(300),
          reason_code: 'x',
          was_prepared: false,
        },
      })),
    } as typeof sent;
    expect(mergeNeedsManager(voided, false)).toBe(true);
    // a `sent` event alone counts as sent
    const byEvent = { ...fresh, events: [{ id: id(800), kind: 'sent' }] } as typeof fresh;
    expect(mergeNeedsManager(byEvent, false)).toBe(true);
    // a reopened check with sent dishes asks a manager too, by count or by event
    expect(mergeNeedsManager({ ...sent, reopen_count: 1 }, true)).toBe(true);
    const reopenedEvent = {
      ...sent,
      events: [...(sent.events ?? []), { id: id(801), kind: 'reopened' }],
    } as typeof sent;
    expect(mergeNeedsManager(reopenedEvent, true)).toBe(true);
  });

  it('copies the sent time of a sent dish and needs a manager for it', () => {
    let source = table(1, '1', [PASTOR]);
    const lineId = source.lines?.[0]?.id ?? '';
    source = sendLines(source, [lineId], null, by(300, 20));
    const target = table(2, '2', [GRINGA]);
    const copy = mergeOrders({ ...source, reopen_count: 2 }, target, by(300, 60_000), {
      authorizedBy: id(310),
      proofs: { [lineId]: 'proof' },
      cancelEventId: id(777),
      cancelProof: 'cancel-proof',
    });
    // #1093: the cancel the merge ends the check with carries the manager's approval, with the
    // id the proof was made for and the cycle it ends, so no reopening holds the merge.
    const cancelled = copy.source.events?.find((e) => e.kind === 'cancelled');
    expect(cancelled).toMatchObject({
      id: id(777),
      authorized_by: id(310),
      authorization_proof: 'cancel-proof',
      data: { cycle: 2 },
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
    // #1093: nor a proof for the cancel of the check
    expect(() =>
      mergeOrders(source, target, by(300, 60_000), {
        authorizedBy: id(310),
        proofs: { [lineId]: 'proof' },
      }),
    ).toThrow(/manager/);
    // a merge nobody approved leaves the cancel as the person's own
    const own = mergeOrders(source, target, by(300, 60_000)).source.events?.find(
      (e) => e.kind === 'cancelled',
    );
    expect(own?.authorized_by).toBeNull();
    expect(own?.authorization_proof).toBeUndefined();
  });

  it('only counting dishes are copied; a replaced version is voided but not copied', () => {
    let source = table(1, '1', [PASTOR]);
    source = addLine(source, { item: AGUA }, by(300, 50));
    const { target } = mergeOrders(source, table(2, '2'), by(300, 60_000));
    expect(target.lines?.filter((l) => l.void == null && l.superseded_by == null)).toHaveLength(3);
  });

  const promo = {
    kind: 'percent',
    percent: '10',
    reason_code: 'promo',
    note: null,
    at: '2026-12-13T18:00:00.000Z',
    by: id(300),
    authorized_by: id(310),
    authorization_proof: 'old-proof',
  } as never;

  it('refuses a source with a discount on the whole order (it would spread to the other dishes)', () => {
    const plain = table(1, '1');
    const b = table(2, '2');
    expect(() => mergeOrders({ ...plain, discount: promo }, b, by(300, 1))).toThrow(/discount/);
    expect(mergeOrders(plain, { ...b, discount: promo }, by(300, 60_000)).target.discount).toEqual(
      promo,
    );
  });

  it('#2001: a join into a bill discounted as a whole is signed on its merged_in by the manager', () => {
    const plain = table(1, '1');
    const b = { ...table(2, '2'), reopen_count: 1 };
    expect(joinNeedsDiscount(plain, b, false)).toBe(false);
    expect(joinNeedsDiscount(plain, { ...b, discount: promo }, false)).toBe(true);
    expect(joinNeedsDiscount(plain, { ...b, discount: promo }, true)).toBe(false);
    // An amount off the bill never grows; a bill with no dish standing brings nothing.
    const amount = { ...(promo as object), kind: 'amount', percent: null, amount: 500 } as never;
    expect(joinNeedsDiscount(plain, { ...b, discount: amount }, false)).toBe(false);
    const empty = { ...plain, lines: [] };
    expect(joinNeedsDiscount(empty, { ...b, discount: promo }, false)).toBe(false);
    expect(mergeOrders(plain, { ...b, discount: amount }, by(300, 60_000)).target.events).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'merged_in', authorized_by: null })]),
    );
    const joined = mergeOrders(plain, { ...b, discount: promo }, by(300, 60_000), {
      billDiscount: { by: id(311), eventId: id(777), proof: 'join-proof' },
    });
    const event = joined.target.events?.find((e) => e.kind === 'merged_in');
    expect(event).toMatchObject({
      id: id(777),
      by: id(300),
      authorized_by: id(311),
      authorization_proof: 'join-proof',
    });
    // The proof signs the event's cycle, the reopen count of the bill that stays.
    expect(event?.data?.cycle).toBe(1);
    // The discount itself is the one given, untouched: a later removal still wins.
    expect(joined.target.discount).toEqual(promo);
    // A manager named for the join's discounts must sign the bill's discount too.
    const dished = {
      ...plain,
      lines: (plain.lines ?? []).map((l) => ({ ...l, discount: promo })),
    };
    const copyIds = mergeCopyIds(dished, T + 60_000);
    const signed = { [Object.values(copyIds)[0] ?? '']: 'copy-proof' };
    expect(() =>
      mergeOrders(dished, { ...b, discount: promo }, by(300, 60_000), {
        copyIds,
        discountsBy: id(311),
        discountProofs: signed,
      }),
    ).toThrow(/manager/);
    expect(() =>
      mergeOrders(plain, { ...b, discount: promo }, by(300, 60_000), {
        billDiscount: { by: id(311), eventId: id(777), proof: '' },
      }),
    ).toThrow(/manager/);
  });

  it('carries the discount of a dish to its copy, with the proof made for the copy', () => {
    const plain = table(1, '1');
    const b = table(2, '2');
    const dished = {
      ...plain,
      lines: (plain.lines ?? []).map((l) => ({ ...l, discount: promo })),
    };
    const lineId = dished.lines[0]?.id ?? '';
    const copyIds = mergeCopyIds(dished, T + 60_000);
    expect(Object.keys(copyIds)).toEqual([lineId]);
    const joined = mergeOrders(dished, b, by(300, 60_000), {
      copyIds,
      discountsBy: id(311),
      discountProofs: { [copyIds[lineId] ?? '']: 'new-proof' },
    });
    const copy = joined.target.lines?.find((l) => l.id === copyIds[lineId]);
    const at = joined.source.events?.find((e) => e.kind === 'merged_out')?.at;
    expect(copy?.discount).toEqual({
      kind: 'percent',
      percent: '10',
      reason_code: 'promo',
      note: null,
      at,
      by: id(300),
      authorized_by: id(311),
      authorization_proof: 'new-proof',
    });
    expect(copy?.changed_at?.discount).toBe(at);
    expect(joined.target.totals.discount).toBeGreaterThan(0);
    // the old line stays voided with its own discount: nothing disappears
    expect(joined.source.lines?.[0]?.discount).toEqual(promo);
    // a manager named but no proof for a copy: refused
    expect(() =>
      mergeOrders(dished, b, by(300, 60_000), { copyIds, discountsBy: id(311) }),
    ).toThrow(/manager/);
  });

  it('refuses copy ids that repeat or are already on an order of the join (#929)', () => {
    const a = table(1, '1', [PASTOR, GRINGA]);
    const b = table(2, '2');
    const [one, two] = (a.lines ?? []).map((l) => l.id) as [string, string];
    const fresh = mergeCopyIds(a, T + 60_000);
    const join = (copyIds: Record<string, string>) => () =>
      mergeOrders(a, b, by(300, 60_000), { copyIds });
    expect(join(fresh)).not.toThrow();
    const clash = { code: 'merge_copy_ids' };
    expect(join({ ...fresh, [one]: 'same', [two]: 'same' })).toThrow(
      expect.objectContaining(clash),
    );
    expect(join({ ...fresh, [one]: b.lines?.[0]?.id ?? '' })).toThrow(
      expect.objectContaining(clash),
    );
    expect(join({ ...fresh, [one]: two })).toThrow(expect.objectContaining(clash));
    expect(join({ ...fresh, [one]: '' })).toThrow(expect.objectContaining(clash));
  });

  it('joins the notes of the two orders, and refuses notes that would not fit', () => {
    const a = { ...table(1, '1'), note: 'sin cebolla' };
    const b = table(2, '2');
    expect(mergeOrders(a, b, by(300, 60_000)).target.note).toBe('sin cebolla');
    const both = mergeOrders(a, { ...b, note: 'alergia' }, by(300, 60_000)).target;
    expect(both.note).toBe('alergia / sin cebolla');
    expect(both.changed_at?.note).toBe('2026-12-13T18:01:00.000Z');
    expect(mergeOrders(table(1, '1'), { ...b, note: 'alergia' }, by(300, 60_000)).target.note).toBe(
      'alergia',
    );
    expect(() =>
      mergeOrders({ ...a, note: 'x'.repeat(300) }, { ...b, note: 'y'.repeat(300) }, by(300, 1)),
    ).toThrow(/note/);
  });

  it('says plainly what to do when a payment was taken or reversed', () => {
    const paid = { ...table(1, '1'), payments: [{ id: id(1) } as never] };
    expect(mergeBlock(paid, table(2, '2'))?.code).toBe('merge_paid');
  });

  it('joins a source whose only payment was reversed, and still refuses one that stands (#1301)', () => {
    const reversed = {
      ...table(1, '1'),
      payments: [{ id: id(1), reversal: { at: '2026-12-13T18:00:00.000Z' } } as never],
    };
    expect(mergeBlock(reversed, table(2, '2'))).toBeNull();
    const standing = { ...reversed, payments: [...reversed.payments, { id: id(2) } as never] };
    expect(mergeBlock(standing, table(2, '2'))?.code).toBe('merge_paid');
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

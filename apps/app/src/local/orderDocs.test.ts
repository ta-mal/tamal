import { centavos, type MenuItem, type ModifierGroup } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import {
  addLine,
  businessDate,
  cameToNothing,
  cancelCycle,
  cancelOrder,
  cancelVoidedLineIds,
  type Actor,
  eventOf,
  openOrder,
  PosError,
  removeLine,
  reopenCycle,
  replaceLine,
  saved,
  sendLines,
  uuidv7,
  voidLine,
} from './orderDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const TABLE = { id: id(401), label: '1' };

const SALSAS: ModifierGroup = {
  id: id(600),
  name: 'Salsa',
  min_select: 1,
  max_select: 1,
  version: 1,
  options: [
    { id: id(601), name: 'Verde', price_delta: centavos(0) },
    { id: id(602), name: 'Roja con queso', price_delta: centavos(1000) },
  ],
};
const EXTRAS: ModifierGroup = {
  id: id(610),
  name: 'Extras',
  min_select: 0,
  max_select: 2,
  version: 1,
  options: [{ id: id(611), name: 'Piña', price_delta: centavos(500) }],
};
const TACO_SALSA: MenuItem = { ...PASTOR, modifier_group_ids: [SALSAS.id, EXTRAS.id] };

function fresh() {
  return openOrder({ location: LOCATION, folio: 'A-0001', table: TABLE }, ana());
}

describe('opening an order with no table', () => {
  it('is takeout unless a quick sale is asked for, and a table wins over both', () => {
    const base = { location: LOCATION, folio: 'A-0001' };
    expect(openOrder({ ...base, table: null }, ana()).channel).toBe('takeout');
    expect(openOrder({ ...base, table: null, channel: 'counter' }, ana()).channel).toBe('counter');
    expect(openOrder({ ...base, table: TABLE, channel: 'counter' }, ana()).channel).toBe('dine_in');
  });

  it('keeps the guests said when the table was opened, and none when nobody said', () => {
    const base = { location: LOCATION, folio: 'A-0001', table: TABLE };
    expect(openOrder({ ...base, guests: 4 }, ana()).guests).toBe(4);
    expect(openOrder({ ...base, guests: null }, ana()).guests).toBeNull();
    expect(openOrder(base, ana()).guests).toBeNull();
  });
});

describe('opening an order', () => {
  it('is a whole, empty document with the device facts and no amounts', () => {
    const order = fresh();
    expect(order).toMatchObject({
      status: 'open',
      folio: 'A-0001',
      channel: 'dine_in',
      table_id: TABLE.id,
      table_label: '1',
      device_id: id(900),
      opened_by: id(300),
      assigned_to: id(300),
      business_date: '2026-12-13',
      lines: [],
      payments: [],
    });
    expect(order.checks).toHaveLength(1);
    expect(order.events?.map((e) => e.kind)).toEqual(['opened']);
    expect(order.totals.total).toBe(0);
  });

  it('puts a sale before the cutoff on the day before', () => {
    // Mexico City is UTC-6: 10:30Z is 04:30 there, 09:30Z is 03:30.
    expect(businessDate('2026-12-13T10:30:00Z', 'America/Mexico_City', '04:00')).toBe('2026-12-13');
    expect(businessDate('2026-12-13T09:30:00Z', 'America/Mexico_City', '04:00')).toBe('2026-12-12');
  });

  it('makes ids that sort in the order they were made, even inside one millisecond', () => {
    const ids = Array.from({ length: 50 }, () => uuidv7(T));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(50);
  });
});

describe('adding dishes', () => {
  it('copies name, price and tax from the menu and computes the totals in centavos', () => {
    const order = addLine(fresh(), { item: PASTOR, qty: 2 }, ana(1));
    const [line] = order.lines ?? [];
    expect(line).toMatchObject({
      menu_item_id: PASTOR.id,
      name: 'Taco al pastor',
      price: 2500,
      qty: '2',
      tax_rate: '0.16',
      sent_at: null,
      device_id: id(900),
    });
    expect(order.totals.total).toBe(5000);
    expect(order.checks[0]?.totals.total).toBe(5000);
  });

  it('adds each modifier option at its price and shows it on the line', () => {
    const order = addLine(
      fresh(),
      {
        item: TACO_SALSA,
        groups: [SALSAS, EXTRAS],
        options: [{ optionId: id(602) }, { optionId: id(611) }],
      },
      ana(1),
    );
    expect(order.lines?.[0]?.modifiers?.map((m) => [m.name, m.price_delta])).toEqual([
      ['Roja con queso', 1000],
      ['Piña', 500],
    ]);
    expect(order.totals.total).toBe(2500 + 1000 + 500);
  });

  it('refuses a required group left empty, too many options, and an unknown option', () => {
    const base = { item: TACO_SALSA, groups: [SALSAS, EXTRAS] };
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return error instanceof PosError ? error.code : 'other';
      }
      return 'none';
    };
    expect(code(() => addLine(fresh(), { ...base, options: [] }, ana(1)))).toBe(
      'modifiers_required',
    );
    expect(
      code(() =>
        addLine(
          fresh(),
          { ...base, options: [{ optionId: id(601) }, { optionId: id(602) }] },
          ana(1),
        ),
      ),
    ).toBe('modifiers_too_many');
    expect(
      code(() =>
        addLine(
          fresh(),
          { ...base, options: [{ optionId: id(601) }, { optionId: id(999) }] },
          ana(1),
        ),
      ),
    ).toBe('invalid');
  });

  it('refuses a sold-out dish', () => {
    const soldOut = { ...GRINGA, is_available: false };
    expect(() => addLine(fresh(), { item: soldOut }, ana(1))).toThrow(PosError);
  });

  it('joins taps on the same dish into one line, by replacing, never rewriting', () => {
    let order = fresh();
    for (let tap = 1; tap <= 3; tap++) {
      order = addLine(order, { item: PASTOR, merge: true }, ana(tap));
    }
    const counting = (order.lines ?? []).filter((l) => l.superseded_by == null && l.void == null);
    expect(counting).toHaveLength(1);
    expect(counting[0]?.qty).toBe('3');
    // The first line is still there, untouched, and points to the one that took its place.
    expect(order.lines).toHaveLength(3);
    expect(order.lines?.[0]?.qty).toBe('1');
    expect(order.lines?.[0]?.superseded_by).toBe(counting[0]?.id);
    expect(order.totals.total).toBe(7500);
  });

  it('keeps a tap that would pass the quantity limit as a line of its own', () => {
    let order = addLine(fresh(), { item: PASTOR, qty: 9999, merge: true }, ana(1));
    order = addLine(order, { item: PASTOR, merge: true }, ana(2));
    expect((order.lines ?? []).filter((l) => l.superseded_by == null).map((l) => l.qty)).toEqual([
      '9999',
      '1',
    ]);
  });

  it('keeps different dishes, notes and options as separate lines', () => {
    let order = fresh();
    order = addLine(order, { item: PASTOR, merge: true }, ana(1));
    order = addLine(order, { item: PASTOR, merge: true, note: 'sin cebolla' }, ana(2));
    order = addLine(order, { item: AGUA, merge: true }, ana(3));
    expect((order.lines ?? []).filter((l) => l.superseded_by == null)).toHaveLength(3);
  });

  it('refuses an order that is not open', () => {
    const closed = { ...fresh(), status: 'closed' as const };
    expect(() => addLine(closed, { item: PASTOR }, ana(1))).toThrow(/is closed/);
  });
});

describe('changing and removing a dish nobody sent', () => {
  it('a new quantity is a new line that names the one it replaces', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    const first = order.lines?.[0];
    order = replaceLine(order, first?.id ?? '', { item: PASTOR, qty: 4 }, ana(2));
    const [old, next] = order.lines ?? [];
    expect(old?.void).toBeNull();
    expect(old?.superseded_by).toBe(next?.id);
    expect(next).toMatchObject({ qty: '4', replaces_line_id: first?.id });
    expect(order.totals.total).toBe(10000);
  });

  it('a change wins over the line it replaces even when this clock is behind that line', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(60_000));
    order = replaceLine(order, order.lines?.[0]?.id ?? '', { item: PASTOR, qty: 4 }, ana(0));
    order = addLine(order, { item: PASTOR, merge: true, qty: 1 }, ana(0));
    expect((order.lines ?? []).filter((l) => l.superseded_by == null).map((l) => l.qty)).toEqual([
      '5',
    ]);
    expect(order.totals.total).toBe(12500);
  });

  it('a second change replaces the one that counts, and the family has one line left', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = replaceLine(order, order.lines?.[0]?.id ?? '', { item: PASTOR, qty: 4 }, ana(2));
    order = replaceLine(order, order.lines?.[1]?.id ?? '', { item: PASTOR, qty: 2 }, ana(3));
    expect((order.lines ?? []).filter((l) => l.superseded_by == null)).toHaveLength(1);
    expect(order.totals.total).toBe(5000);
  });

  it('removing voids the line with its own reason and the total drops', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = addLine(order, { item: AGUA }, ana(2));
    order = removeLine(order, order.lines?.[0]?.id ?? '', ana(3));
    expect(order.lines?.[0]?.void).toMatchObject({ reason_code: 'not_sent', was_prepared: false });
    expect(order.totals.total).toBe(3000);
    // Removing again changes nothing: the same object comes back.
    expect(removeLine(order, order.lines?.[0]?.id ?? '', ana(4))).toBe(order);
  });

  it('removing a dish that was changed takes every version off, not just the newest', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = replaceLine(order, order.lines?.[0]?.id ?? '', { item: PASTOR, qty: 4 }, ana(2));
    order = replaceLine(order, order.lines?.[1]?.id ?? '', { item: PASTOR, qty: 2 }, ana(3));
    order = removeLine(order, order.lines?.[2]?.id ?? '', ana(4));
    expect(order.lines?.every((l) => l.void != null)).toBe(true);
    expect(order.totals.total).toBe(0);
  });

  it('refuses a line the kitchen already received', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = {
      ...order,
      lines: (order.lines ?? []).map((l) => ({ ...l, sent_at: '2026-12-13T18:05:00Z' })),
    };
    expect(() => removeLine(order, order.lines?.[0]?.id ?? '', ana(2))).toThrow(/line_sent|sent/);
    expect(() =>
      replaceLine(order, order.lines?.[0]?.id ?? '', { item: PASTOR, qty: 2 }, ana(2)),
    ).toThrow();
  });
});

describe('sending lines to a station', () => {
  const STATION = id(700);

  it('gives the lines the instant they were sent, and adds one sent event', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = addLine(order, { item: GRINGA }, ana(2));
    const [first, second] = order.lines ?? [];
    const sent = sendLines(order, [first?.id ?? ''], STATION, ana(10));
    const lines = sent.lines ?? [];
    expect(lines[0]?.sent_at).toBe(new Date(T + 10).toISOString());
    expect(lines[1]?.sent_at).toBeNull();
    // A line is never rewritten: only the sent fact is new (#1261: with the round it went in).
    expect(lines[0]?.round_id).toMatch(/^[0-9a-f-]{36}$/);
    expect({ ...lines[0], sent_at: null, round_id: null }).toEqual({
      ...first,
      sent_at: null,
      round_id: null,
    });
    expect(lines[1]).toEqual(second);
    const events = (sent.events ?? []).filter((e) => e.kind === 'sent');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      by: id(300),
      device_id: id(900),
      data: { station_id: STATION, line_ids: [first?.id] },
    });
  });

  it('skips lines already sent, voided or replaced, and a send of nothing changes nothing', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = replaceLine(order, order.lines?.[0]?.id ?? '', { item: PASTOR, qty: 3 }, ana(2));
    const all = (order.lines ?? []).map((l) => l.id);
    const sent = sendLines(order, all, STATION, ana(10));
    expect((sent.lines ?? []).filter((l) => l.sent_at != null)).toHaveLength(1);
    expect(sent.lines?.find((l) => l.sent_at != null)?.qty).toBe('3');
    expect(sendLines(sent, all, STATION, ana(20))).toBe(sent);
  });

  it('keeps the earliest sent_at when asked again later', () => {
    const order = addLine(fresh(), { item: PASTOR }, ana(1));
    const lineId = order.lines?.[0]?.id ?? '';
    const once = sendLines(order, [lineId], STATION, ana(10));
    const twice = sendLines(once, [lineId], STATION, ana(99));
    expect(twice.lines?.[0]?.sent_at).toBe(new Date(T + 10).toISOString());
  });

  it('refuses a cancelled order, and still sends what a paid, closed one never sent', () => {
    const order = addLine(fresh(), { item: PASTOR }, ana(1));
    const lineId = order.lines?.[0]?.id ?? '';
    const cancelled = { ...order, status: 'cancelled' as const };
    expect(() => sendLines(cancelled, [lineId], STATION, ana(2))).toThrow(/is cancelled/);
    const closed = { ...order, status: 'closed' as const };
    expect(sendLines(closed, [lineId], STATION, ana(2)).lines?.[0]?.sent_at).toBeTruthy();
  });
});

describe('the update clock of a saved order', () => {
  it('compares instants, not text, so an offset does not make an earlier moment look later', () => {
    // 12:00-06:00 is 18:00Z; the text "17:30:00Z" sorts after "12:00:00-06:00" but is earlier.
    const order = { ...fresh(), updated_at: '2026-12-13T12:00:00-06:00' };
    expect(saved(order, '2026-12-13T17:30:00Z', {}).updated_at).toBe('2026-12-13T12:00:00-06:00');
  });

  it('moves forward to a later instant written with another offset', () => {
    const order = { ...fresh(), updated_at: '2026-12-13T12:00:00-06:00' };
    expect(saved(order, '2026-12-13T18:30:00Z', {}).updated_at).toBe('2026-12-13T18:30:00Z');
  });
});

describe('voiding a line the kitchen received', () => {
  const MANAGER = id(301);
  const PROOF = 'wXI8ZoK7JfwaeFwI6QiluHLVjt2yWmCg7plN7hHS0jw=';
  const why = { reasonCode: 'customer_changed_mind', wasPrepared: false };
  const auth = { authorizedBy: MANAGER, authorizationProof: PROOF };

  function sentOrder() {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = addLine(order, { item: GRINGA }, ana(2));
    return sendLines(
      order,
      (order.lines ?? []).map((l) => l.id),
      null,
      ana(10),
    );
  }

  it('keeps the line, crossed out, with who, who allowed it, when, why and waste', () => {
    const order = sentOrder();
    const [first] = order.lines ?? [];
    const after = voidLine(
      order,
      first?.id ?? '',
      { ...why, wasPrepared: true, note: 'frío', ...auth },
      ana(50),
    );
    expect(after.lines).toHaveLength(2);
    expect(after.lines?.[0]?.void).toEqual({
      at: new Date(T + 50).toISOString(),
      by: id(300),
      authorized_by: MANAGER,
      authorization_proof: PROOF,
      reason_code: 'customer_changed_mind',
      note: 'frío',
      was_prepared: true,
    });
    // The voided line no longer counts: only the gringa is owed.
    expect(after.totals.total).toBe(6500);
  });

  it('does not bring back an older version of a dish tapped twice (a family goes together)', () => {
    let order = addLine(fresh(), { item: PASTOR, merge: true }, ana(1));
    order = addLine(order, { item: PASTOR, merge: true }, ana(2));
    // Two lines: the first replaced by the second; only the one that counts is sent.
    expect(order.lines).toHaveLength(2);
    order = sendLines(
      order,
      (order.lines ?? []).map((l) => l.id),
      null,
      ana(10),
    );
    const sent = (order.lines ?? []).find((l) => l.sent_at != null);
    const after = voidLine(order, sent?.id ?? '', { ...why, ...auth }, ana(50));
    expect(after.totals.total).toBe(0);
    expect((after.lines ?? []).every((l) => l.void != null)).toBe(true);
    // The older version was never sent: it goes off with no manager's name on it.
    const older = (after.lines ?? []).find((l) => l.id !== sent?.id);
    expect(older?.void).toMatchObject({ reason_code: 'not_sent', authorized_by: null });
  });

  it('stores a blank note as no note, like every other note (#1036)', () => {
    const order = sentOrder();
    const lineId = order.lines?.[0]?.id ?? '';
    const after = voidLine(order, lineId, { ...why, note: '   ', ...auth }, ana(50));
    expect(after.lines?.[0]?.void?.note).toBeNull();
    const trimmed = voidLine(order, lineId, { ...why, note: '  frío ', ...auth }, ana(50));
    expect(trimmed.lines?.[0]?.void?.note).toBe('frío');
  });

  it('refuses a sent line with no manager or no proof', () => {
    const order = sentOrder();
    const lineId = order.lines?.[0]?.id ?? '';
    const noProof = { ...why, authorizedBy: MANAGER, authorizationProof: '' };
    expect(() => voidLine(order, lineId, noProof, ana(50))).toThrow(PosError);
    expect(() =>
      voidLine(order, lineId, { ...why, authorizedBy: '', authorizationProof: PROOF }, ana(50)),
    ).toThrow(/authorization/);
  });

  it('refuses a line nobody sent (it is taken off, not voided), a voided one and a closed order', () => {
    const open = addLine(fresh(), { item: PASTOR }, ana(1));
    expect(() => voidLine(open, open.lines?.[0]?.id ?? '', { ...why, ...auth }, ana(2))).toThrow(
      /not sent|line_not_sent/,
    );
    const order = sentOrder();
    const lineId = order.lines?.[0]?.id ?? '';
    const once = voidLine(order, lineId, { ...why, ...auth }, ana(50));
    expect(() => voidLine(once, lineId, { ...why, ...auth }, ana(60))).toThrow(/no longer/);
    expect(() =>
      voidLine({ ...order, status: 'closed' }, lineId, { ...why, ...auth }, ana(50)),
    ).toThrow(/is closed/);
  });
});

describe('cancelling a whole order: edges (#1036)', () => {
  const MANAGER = id(301);
  const PROOF = 'wXI8ZoK7JfwaeFwI6QiluHLVjt2yWmCg7plN7hHS0jw=';
  const asked = { eventId: id(950), reasonCode: 'x', note: null };

  it('a guest paying by QR is its own refusal, not "reverse the payment"', () => {
    const order = addLine(fresh(), { item: PASTOR }, ana(1));
    const checkId = order.checks[0]?.id ?? '';
    const withQr = {
      ...order,
      events: [
        ...(order.events ?? []),
        {
          id: id(951),
          kind: 'qr_checkout_started',
          at: new Date(T + 5).toISOString(),
          by: id(300),
          authorized_by: null,
          device_id: id(900),
          reason_code: null,
          note: null,
          data: {
            checkout_id: id(952),
            check_id: checkId,
            amount: 2500,
            tip: 0,
            hold_until: new Date(T + 600_000).toISOString(),
          },
        },
      ],
    } as typeof order;
    expect(() =>
      cancelOrder(withQr, { ...asked, authorizedBy: '', authorizationProof: '' }, ana(100)),
    ).toThrow(expect.objectContaining({ code: 'qr_in_progress' }));
  });

  it('names only the dishes this cancel voided, never one voided just before by another tablet', () => {
    let order = addLine(fresh(), { item: PASTOR }, ana(1));
    order = addLine(order, { item: GRINGA }, ana(2));
    const ids = (order.lines ?? []).map((l) => l.id);
    order = sendLines(order, ids, null, ana(10));
    const auth = { authorizedBy: MANAGER, authorizationProof: PROOF };
    const why = { reasonCode: 'x', wasPrepared: false };
    // Another tablet voided the first dish; this tablet's screen has not seen it yet.
    order = voidLine(order, ids[0] ?? '', { ...why, ...auth }, ana(20));
    order = voidLine(order, ids[1] ?? '', { ...why, ...auth }, ana(30));
    const cancelled = cancelOrder(order, { ...asked, ...auth }, ana(30));
    expect(cancelVoidedLineIds(cancelled)).toEqual([ids[1]]);
  });

  it('a cancel names the cycle it ends: the reopen count now (#1090)', () => {
    const order = { ...addLine(fresh(), { item: PASTOR }, ana(1)), reopen_count: 2 };
    const auth = { authorizedBy: MANAGER, authorizationProof: PROOF };
    const cancelled = cancelOrder(order, { ...asked, ...auth }, ana(5));
    const event = cancelled.events?.find((e) => e.kind === 'cancelled');
    expect(event?.data).toEqual({ cycle: 2 });
    expect(cancelCycle(order)).toBe(2);
    expect(reopenCycle(order)).toBe(3);
  });

  it('a sent event counts as something sent, as the server reads it (#1090)', () => {
    const order = addLine(fresh(), { item: PASTOR }, ana(1));
    expect(cameToNothing(order)).toBe(true);
    const sent = eventOf('sent', ana(2), new Date(T + 2).toISOString());
    expect(cameToNothing({ ...order, events: [...(order.events ?? []), sent] })).toBe(false);
  });
});

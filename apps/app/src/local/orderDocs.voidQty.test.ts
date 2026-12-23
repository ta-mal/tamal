import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import {
  type Actor,
  addLine,
  liveLineIds,
  openOrder,
  PosError,
  recordKitchenReprint,
  recordKitchenReroute,
  recordPrintFailed,
  sendLines,
  unprintedKitchenLines,
  voidedQty,
  voidLine,
} from './orderDocs';

/**
 * #1302: voiding some of the units of a sent line. A line is never rewritten, so the whole line
 * is voided and a new line holds the rest, sent the same instant and in the same round.
 */

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const MANAGER = id(301);
const PROOF = 'wXI8ZoK7JfwaeFwI6QiluHLVjt2yWmCg7plN7hHS0jw=';
const base = {
  reasonCode: 'customer_changed_mind',
  wasPrepared: false,
  authorizedBy: MANAGER,
  authorizationProof: PROOF,
};
const ROUND = id(777);

/** Two tacos at $25.00 on one line, sent in one round. */
function twoTacos(qty = 2) {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const order = addLine(empty, { item: PASTOR, qty }, ana(1));
  return sendLines(
    order,
    (order.lines ?? []).map((l) => l.id),
    null,
    ana(10),
    ROUND,
  );
}

const refused = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return undefined;
};

describe('voiding one unit of a sent line of two (#1302)', () => {
  it('keeps the other unit, owed and in the same round, and says one was voided', () => {
    const order = twoTacos();
    const line = order.lines?.[0];
    expect(line?.qty).toBe('2');
    expect(order.totals.total).toBe(5000);
    const after = voidLine(order, line?.id ?? '', { ...base, qty: 1 }, ana(50));
    expect(after.totals.total).toBe(2500);
    expect(after.lines).toHaveLength(2);
    const [voided, rest] = after.lines ?? [];
    expect(voided?.void?.reason_code).toBe('customer_changed_mind');
    expect(rest).toMatchObject({
      qty: '1',
      // Contract 5.3 rule 2: the rest is a new line, never a replacement.
      replaces_line_id: null,
      void: null,
      superseded_by: null,
      sent_at: line?.sent_at,
      round_id: ROUND,
      check_id: line?.check_id,
      price: line?.price,
    });
    expect(rest?.id).not.toBe(line?.id);
    expect(rest?.amounts.gross).toBe(2500);
    expect(voidedQty(after, voided ?? ({} as never))).toBe('1');
  });

  it('#1314: an old partial void of a line now known as kilos still counts the units it took', () => {
    // The sheet once offered "¿Cuántos?" for 2 kilos; the server's rule (voided_qty.py) reads the
    // quantity alone, so the tablet's corte must too.
    const order = twoTacos();
    const after = voidLine(order, order.lines?.[0]?.id ?? '', { ...base, qty: 1 }, ana(50));
    const flagged = {
      ...after,
      lines: (after.lines ?? []).map((l) => ({ ...l, sold_by_weight: true })),
    };
    expect(voidedQty(flagged, flagged.lines[0] ?? ({} as never))).toBe('1');
  });

  it('#1314: a line of kilos cannot be voided in part', () => {
    const order = twoTacos();
    const kilos = {
      ...order,
      lines: (order.lines ?? []).map((l) => ({ ...l, sold_by_weight: true })),
    };
    expect(() => voidLine(kilos, kilos.lines[0]?.id ?? '', { ...base, qty: 1 }, ana(50))).toThrow(
      PosError,
    );
  });

  it('can void the other unit afterwards, and then nothing is owed', () => {
    const order = twoTacos();
    const first = voidLine(order, order.lines?.[0]?.id ?? '', { ...base, qty: 1 }, ana(50));
    const rest = first.lines?.[1];
    expect(rest?.qty).toBe('1');
    const second = voidLine(first, rest?.id ?? '', { ...base, qty: 1 }, ana(60));
    expect(second.totals.total).toBe(0);
    expect((second.lines ?? []).every((l) => l.void != null)).toBe(true);
    expect(voidedQty(second, second.lines?.[1] ?? ({} as never))).toBe('1');
  });

  it('stands a ticket that never came out on the line that holds the rest', () => {
    const order = twoTacos();
    const first = order.lines?.[0]?.id ?? '';
    const after = voidLine(order, first, { ...base, qty: 1 }, ana(50));
    const rest = after.lines?.[1]?.id ?? '';
    expect([...liveLineIds(after, [first])]).toEqual([rest]);
    // Voided again: nothing is left to stand for it.
    const again = voidLine(after, rest, { ...base, qty: 1 }, ana(60));
    expect([...liveLineIds(again, [first])]).toEqual([again.lines?.[1]?.id]);
    expect([...liveLineIds(order, [first])]).toEqual([first]);
  });

  it('owes the rest only until a retry or a copy covers it, whichever line the events name', () => {
    const station = id(700);
    const order = twoTacos();
    const first = order.lines?.[0]?.id ?? '';
    const failed = recordPrintFailed(
      order,
      { ticket: 'kitchen', station_id: station, line_ids: [first], sent_anyway: true },
      'paper_out',
      ana(20),
    );
    expect([...unprintedKitchenLines(failed, station)]).toEqual([first]);
    const after = voidLine(failed, first, { ...base, qty: 1 }, ana(50));
    const rest = after.lines?.[1]?.id ?? '';
    // The failure names the voided line; the rest is what is owed.
    expect([...unprintedKitchenLines(after, station)]).toEqual([rest]);
    // A retry made after the void names the rest: nothing is owed any more.
    const retried = recordKitchenReroute(
      after,
      { station_id: station, line_ids: [rest], printer: 'Barra' },
      ana(60),
    );
    expect(unprintedKitchenLines(retried, station).size).toBe(0);
    const copied = recordKitchenReprint(after, { station_id: station, line_ids: [rest] }, ana(60));
    expect(unprintedKitchenLines(copied, station).size).toBe(0);
  });

  it('voids all of it when asked for all, or when no count is given, with no new line', () => {
    const order = twoTacos();
    const id0 = order.lines?.[0]?.id ?? '';
    for (const input of [{ ...base, qty: 2 }, base]) {
      const after = voidLine(order, id0, input, ana(50));
      expect(after.lines).toHaveLength(1);
      expect(after.totals.total).toBe(0);
      expect(voidedQty(after, after.lines?.[0] ?? ({} as never))).toBe('2');
    }
  });

  it('refuses a count below 1, above the line or not whole', () => {
    const order = twoTacos();
    const id0 = order.lines?.[0]?.id ?? '';
    for (const qty of [0, 3, 1.5, -1]) {
      expect(refused(() => voidLine(order, id0, { ...base, qty }, ana(50)))).toBe('invalid');
    }
  });

  it('refuses one unit of a line that holds a discount: it is voided whole', () => {
    const order = twoTacos();
    const line = order.lines?.[0];
    const discounted = {
      ...order,
      lines: [{ ...line, discount: { kind: 'courtesy' } } as never],
    };
    expect(refused(() => voidLine(discounted, line?.id ?? '', { ...base, qty: 1 }, ana(50)))).toBe(
      'line_discounted',
    );
  });

  it('a line of one unit is voided whole, whatever count is said', () => {
    const order = twoTacos(1);
    const after = voidLine(order, order.lines?.[0]?.id ?? '', { ...base, qty: 1 }, ana(50));
    expect(after.lines).toHaveLength(1);
    expect(after.totals.total).toBe(0);
  });
});

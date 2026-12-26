import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { waiterAt } from './tipPayout';

/**
 * #1602 (proposed, recommended default): a hand-over counts toward who held the table (whose card
 * tips are whose) only when the server did not mark it `unproven` (or a manager vouched for it)
 * and its `from` held the table by the hand-overs counted before it, chained from who opened the
 * order. Parity with `packages/pos-core/tests/test_hand_over_check_1602.py`; the server sets the
 * marks, so here they are given. Fixed clocks.
 */

const PEDRO = id(11);
const ANA = id(15);
const BETO = id(16);
const CARLA = id(12);
const BASE = Date.parse('2026-12-01T20:00:00Z');
const at = (s: number) => new Date(BASE + s * 1000).toISOString();
const ms = (s: number) => BASE + s * 1000;

function move(
  n: number,
  s: number,
  from: string,
  to: string,
  unproven = false,
  by: string = from,
): OrderEvent {
  return {
    id: id(5000 + n),
    kind: 'waiter_changed',
    at: at(s),
    by,
    device_id: id(900),
    data: { from, to },
    ...(unproven ? { unproven: true } : {}),
  } as unknown as OrderEvent;
}

function vouch(n: number, target: string): OrderEvent {
  return {
    id: id(5900 + n),
    kind: 'event_vouched',
    at: at(80),
    by: id(13),
    authorized_by: id(13),
    device_id: id(900),
    data: { event_id: target, cycle: 0 },
  } as unknown as OrderEvent;
}

function table(events: OrderEvent[], assigned: string = PEDRO): Order {
  return {
    id: id(7000),
    location_id: LOCATION_ID,
    business_date: '2026-12-01',
    status: 'open',
    opened_by: PEDRO,
    assigned_to: assigned,
    payments: [],
    events,
  } as unknown as Order;
}

describe('#1602 the hand-overs that count', () => {
  it('an honest hand-over moves her tips, even with quick hand-overs on reversed clocks', () => {
    const handed = table([move(1, 20, PEDRO, ANA)], ANA);
    expect([waiterAt(handed, ms(10)), waiterAt(handed, ms(30))]).toEqual([PEDRO, ANA]);
    const back = table([move(1, 20, PEDRO, ANA), move(2, 25, ANA, PEDRO)]);
    expect([waiterAt(back, ms(22)), waiterAt(back, ms(30))]).toEqual([ANA, PEDRO]);
    // Ana hands it to Beto right after she got it on a slower tablet; Beto to Carla at 60
    const quick = table([
      move(1, 50, PEDRO, ANA),
      move(2, 47, ANA, BETO),
      move(3, 60, BETO, CARLA),
    ]);
    expect(waiterAt(quick, ms(55))).toBe(BETO);
  });

  it('a hand-over the server marked moves no tip until a manager vouches for it', () => {
    const marked = move(1, 20, PEDRO, ANA, true);
    // security review round 2: the tips stay Pedro's (the server flags a payout of them), so a
    // tablet that pushes a forged hand-over from Ana never makes hers nobody's
    const held = table([marked], ANA);
    expect([waiterAt(held, ms(10)), waiterAt(held, ms(30))]).toEqual([PEDRO, PEDRO]);
    expect(waiterAt(table([marked, vouch(1, marked.id)], ANA), ms(30))).toBe(ANA);
    // Ana's next hand-over does not count: she never held the table by the counted ones
    const on = table([marked, move(2, 40, ANA, BETO, false, BETO)], BETO);
    expect(waiterAt(on, ms(50))).toBe(PEDRO);
    // a `to` not in the canonical spelling is nobody, as on the server
    const bare = table([move(3, 20, PEDRO, ANA.replaceAll('-', ''))], ANA);
    expect(waiterAt(bare, ms(30))).toBeNull();
    // a reassign with no hand-over moves nothing either
    expect(waiterAt(table([], ANA), ms(30))).toBe(PEDRO);
  });

  it('two quick hand-overs with reversed clocks chain in their real order', () => {
    const held = table([move(1, 50, PEDRO, ANA), move(2, 47, ANA, BETO)], BETO);
    expect(waiterAt(held, ms(60))).toBe(BETO);
    // Ana's takes effect no earlier than the one that gave her the table
    expect(waiterAt(held, ms(48))).toBe(PEDRO);
  });

  it('two tablets handing the table on at once: the earlier counts, in any order', () => {
    const toAna = move(1, 40, PEDRO, ANA);
    const toBeto = move(2, 41, PEDRO, BETO);
    const onward = move(3, 60, BETO, CARLA);
    for (const events of [
      [toAna, toBeto, onward],
      [onward, toBeto, toAna],
    ]) {
      const held = table(events, CARLA);
      expect([waiterAt(held, ms(50)), waiterAt(held, ms(70))]).toEqual([ANA, ANA]);
      const fixed = table([...events, vouch(1, toBeto.id)], CARLA);
      expect([waiterAt(fixed, ms(50)), waiterAt(fixed, ms(70))]).toEqual([BETO, CARLA]);
    }
  });

  it('a receiver who took the table keeps it over a later hand-over of the giver', () => {
    // review round 2: offline, Ana takes Pedro's table on her tablet at 1 h; Pedro, who never
    // saw it, hands it to Carla at 3 h. The earlier counts (the server flags a payout of it)
    const h = 3600;
    const offline = table(
      [move(1, h, PEDRO, ANA, false, ANA), move(2, 3 * h, PEDRO, CARLA)],
      CARLA,
    );
    expect([2, 4].map((n) => waiterAt(offline, ms(n * h)))).toEqual([ANA, ANA]);
    // a hand-over of Pedro to himself afterwards changes nothing
    const self = table([move(1, 20, PEDRO, ANA, false, ANA), move(2, 30, PEDRO, PEDRO)], ANA);
    expect(waiterAt(self, ms(40))).toBe(ANA);
    // round 3: Pedro's backdated cycle through Beto pushes Ana's take to 30, as on the server
    // (which flags Beto's payout of the tip paid at 25)
    const cycled = table(
      [
        move(1, 20, PEDRO, ANA, false, ANA),
        move(6, 15, PEDRO, BETO),
        move(7, 30, BETO, PEDRO, false, PEDRO),
      ],
      ANA,
    );
    expect(waiterAt(cycled, ms(25))).toBe(BETO);
    // a receiver's in another time with the table still counts
    const cycle = table(
      [move(3, 20, PEDRO, ANA, false, ANA), move(4, 30, ANA, PEDRO), move(5, 40, PEDRO, BETO)],
      BETO,
    );
    expect([25, 35, 45].map((s) => waiterAt(cycle, ms(s)))).toEqual([ANA, PEDRO, BETO]);
  });

  it('a backdated hand-over never reaches into an earlier holder time', () => {
    const held = table([move(1, 10, PEDRO, ANA), move(2, 5, ANA, BETO)], BETO);
    expect([waiterAt(held, ms(7)), waiterAt(held, ms(20))]).toEqual([PEDRO, BETO]);
  });

  it('a hand-over from someone who never held the table moves no tip', () => {
    expect(waiterAt(table([move(1, 20, ANA, BETO)], BETO), ms(30))).toBe(PEDRO);
    // a reassign to Ana, then the app's Ana to Beto and Beto back to Ana
    const there = table([move(1, 40, ANA, BETO), move(2, 41, BETO, ANA)], ANA);
    expect(waiterAt(there, ms(50))).toBe(PEDRO);
  });
});

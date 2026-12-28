import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, OrderLine, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { AGUA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import {
  addLine,
  type Actor,
  cancelOrder,
  eventOf,
  instantOf,
  openOrder,
  PosError,
  removeLine,
  saved,
  sendLines,
} from './orderDocs';
import {
  canFreeTable,
  freesItself,
  isRelease,
  RELEASE_REASON,
  releasedOverALine,
  releaseOrder,
} from './release';
import { addPayment } from './paymentDocs';
import { countsAsTicket } from './shiftRules';

/**
 * #1922 "liberar-mesa": the tablet's half of `packages/api-contracts/vectors/table_release.json`
 * (the server's is `packages/pos-core/tests/test_table_release_1922.py`).
 */
interface Ops {
  remove?: string[];
  add?: string[];
  send?: string[];
  cancel?: boolean;
  pay?: boolean;
}
interface RawOrder {
  lines?: { void?: boolean; sent?: boolean }[];
  payment_reversed?: boolean;
  guests?: number;
  note?: string;
  table_allergy?: boolean;
  table?: boolean;
  status?: Order['status'];
}
const spec = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/table_release.json', import.meta.url),
    'utf8',
  ),
) as {
  release: { reason_code: string; data_key: string };
  merge: {
    name: string;
    a: Ops;
    b: Ops | null;
    expect: {
      status: string;
      live: string[];
      flags: string[];
      ticket: boolean;
      over_a_line?: boolean;
    };
  }[];
  can_release: { name: string; order: RawOrder; auto: boolean; menu: boolean }[];
};

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const TABLE = { id: id(401), label: '5' };
const STATION = id(700);
const SHIFT = id(800);
const tablet = (device: number, offset: number): Actor => ({
  by: id(300),
  deviceId: id(900 + device),
  now: T + offset,
});

/** Both tablets had the bill with one unsent dish, L1. */
function base(): { order: Order; names: Map<string, string> } {
  const opened = openOrder({ location: LOCATION, folio: 'A-0001', table: TABLE }, tablet(0, 0));
  const order = addLine(opened, { item: PASTOR }, tablet(0, 1));
  return { order, names: new Map([['L1', order.lines?.[0]?.id ?? '']]) };
}

function live(order: Order): string[] {
  return (order.lines ?? [])
    .filter((l) => l.void == null && l.superseded_by == null)
    .map((l) => l.id);
}

function run(order: Order, ops: Ops, names: Map<string, string>, device: number): Order {
  let next = order;
  for (const name of ops.add ?? []) {
    next = addLine(next, { item: AGUA }, tablet(device, 10));
    names.set(name, next.lines?.at(-1)?.id ?? '');
  }
  if (ops.send !== undefined) {
    next = sendLines(
      next,
      ops.send.map((n) => names.get(n) ?? ''),
      STATION,
      tablet(device, 11),
    );
  }
  for (const name of ops.remove ?? []) {
    next = removeLine(next, names.get(name) ?? '', tablet(device, 12));
  }
  if (ops.pay === true) {
    const checkId = next.checks[0]?.id ?? '';
    next = addPayment(
      next,
      { checkId, method: 'card', amount: 1000, tip: 0 },
      tablet(device, 12),
      SHIFT,
    );
  }
  if (ops.cancel === true) {
    next = cancelOrder(
      next,
      {
        eventId: id(950 + device),
        reasonCode: RELEASE_REASON,
        authorizedBy: '',
        authorizationProof: '',
      },
      tablet(device, 13),
    );
  }
  return next;
}

/** What the server keeps of two tablets' copies: lines and events by id, the end that stands. */
function union(a: Order, b: Order): Order {
  const byId = <X extends { id: string }>(xs: X[], ys: X[]) => [
    ...new Map([...xs, ...ys].map((x) => [x.id, x])).values(),
  ];
  const lines = new Map<string, OrderLine>();
  for (const l of [...(a.lines ?? []), ...(b.lines ?? [])]) {
    const kept = lines.get(l.id);
    lines.set(l.id, kept?.void != null ? kept : l);
  }
  const ended = a.status !== 'open' ? a : b;
  return {
    ...a,
    status: ended.status,
    cancelled_at: ended.cancelled_at ?? null,
    lines: [...lines.values()],
    events: byId<OrderEvent>(a.events ?? [], b.events ?? []),
    payments: byId<Payment>(a.payments ?? [], b.payments ?? []),
  };
}

describe('the shared vectors: what another tablet did meanwhile', () => {
  for (const c of spec.merge) {
    it(c.name, () => {
      const { order, names } = base();
      const a = releaseOrder(run(order, c.a, names, 1), tablet(1, 20));
      const merged = c.b === null ? a : union(a, run(order, c.b, names, 2));
      expect(merged.status).toBe(c.expect.status);
      expect(live(merged).sort()).toEqual(c.expect.live.map((n) => names.get(n)).sort());
      expect(releasedOverALine(merged)).toBe(
        c.expect.over_a_line ?? c.expect.flags.includes('sync_conflict'),
      );
      // The corte and the day's sales: a release nothing came of is no cancelled ticket.
      expect(countsAsTicket(merged)).toBe(c.expect.ticket);
    });
  }
});

function rawOrder(raw: RawOrder): Order {
  const { order: start } = base();
  let order: Order = { ...start, lines: [] };
  for (const [n, l] of (raw.lines ?? []).entries()) {
    order = addLine(order, { item: PASTOR }, tablet(0, 2 + n));
    const lineId = order.lines?.at(-1)?.id ?? '';
    if (l.sent === true) order = sendLines(order, [lineId], STATION, tablet(0, 20 + n));
    if (l.void === true) {
      order =
        l.sent === true
          ? {
              ...order,
              lines: (order.lines ?? []).map((x) =>
                x.id === lineId
                  ? {
                      ...x,
                      void: {
                        at: instantOf(T + 30),
                        by: id(301),
                        authorized_by: id(301),
                        reason_code: 'wrong_item',
                        note: null,
                        was_prepared: false,
                      },
                    }
                  : x,
              ),
            }
          : removeLine(order, lineId, tablet(0, 30 + n));
    }
  }
  const now = instantOf(T + 40);
  const patch: Partial<Order> = {};
  if (raw.guests !== undefined) patch.guests = raw.guests;
  if (raw.note !== undefined) patch.note = raw.note;
  if (raw.table === false) {
    patch.table_id = null;
    patch.table_label = null;
    patch.channel = 'takeout';
  }
  if (raw.status !== undefined) patch.status = raw.status;
  if (raw.status === 'closed') patch.closed_at = now;
  if (raw.payment_reversed === true) {
    patch.payments = [
      {
        id: id(800),
        check_id: order.checks[0]?.id ?? '',
        shift_id: id(801),
        method: 'cash',
        amount: 100 as never,
        tip: 0 as never,
        created_at: now,
        created_by: id(300),
        device_id: id(900),
        reversal: {
          at: now,
          by: id(301),
          authorized_by: id(301),
          reason_code: 'wrong_method',
          note: null,
        },
      } as never,
    ];
  }
  const events =
    raw.table_allergy === true
      ? [eventOf('table_allergy', tablet(0, 41), now, { allergens: ['peanut'] })]
      : [];
  return saved(order, now, patch, events);
}

describe('the shared vectors: when the tablet frees the table', () => {
  for (const c of spec.can_release) {
    it(c.name, () => {
      const order = rawOrder(c.order);
      expect(freesItself(order)).toBe(c.auto);
      expect(canFreeTable(order)).toBe(c.menu);
    });
  }
});

describe('releasing a table', () => {
  it('is the cancel of a bill nothing came of, marked as a release, with no manager', () => {
    const { order, names } = base();
    const emptied = removeLine(order, names.get('L1') ?? '', tablet(0, 5));
    const released = releaseOrder(emptied, tablet(0, 6));
    expect(released.status).toBe('cancelled');
    const event = released.events?.at(-1);
    expect(event).toMatchObject({
      kind: 'cancelled',
      reason_code: spec.release.reason_code,
      authorized_by: null,
      data: { cycle: 0, [spec.release.data_key]: true },
    });
    expect(event !== undefined && isRelease(event)).toBe(true);
    expect(releasedOverALine(released)).toBe(false);
  });

  it('is refused while a dish is on the bill', () => {
    const { order } = base();
    expect(() => releaseOrder(order, tablet(0, 6))).toThrow(PosError);
  });

  it('a one-tap "Cancelar cuenta" is no release', () => {
    const { order } = base();
    const cancelled = run(order, { cancel: true }, new Map(), 0);
    const event = cancelled.events?.at(-1);
    expect(event !== undefined && isRelease(event)).toBe(false);
  });
});

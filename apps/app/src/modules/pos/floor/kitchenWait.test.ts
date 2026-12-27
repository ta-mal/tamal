import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { S } from '../../../strings';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { KITCHEN_SLOW_MIN, kitchenWaitOf } from './kitchenWait';

/** The tile's kitchen clock (#1541), always against fixed clocks: `T0_MS` plus whole minutes. */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const STATION = id(700);

const sentEvent = (n: number, minutes: number, lineIds: string[]): OrderEvent =>
  ({
    id: id(800 + n),
    kind: 'sent',
    at: at(minutes),
    data: { station_id: STATION, line_ids: lineIds },
  }) as unknown as OrderEvent;

const readyEvent = (n: number, minutes: number, lineIds: string[]): OrderEvent =>
  ({
    id: id(820 + n),
    kind: 'kitchen_ready',
    at: at(minutes),
    data: { station_id: STATION, line_ids: lineIds },
  }) as unknown as OrderEvent;

/** An order opened at minute 0 with dishes sent at the given minutes (null: not sent yet). */
function orderOf(sends: (number | null)[], events: OrderEvent[] = []): Order {
  const lines = sends.map((sentAt, index) =>
    lineOf(index + 1, `Plato ${index + 1}`, 5000, sentAt === null ? {} : { sent_at: at(sentAt) }),
  );
  const sent = sends.flatMap((sentAt, index) =>
    sentAt === null ? [] : [sentEvent(index + 1, sentAt, [lines[index]?.id ?? ''])],
  );
  const base = openOrderOf(1, { lines });
  return { ...base, events: [...sent, ...events] };
}

describe('kitchenWaitOf', () => {
  it('counts from the oldest line sent and not yet ready, not from the opening', () => {
    // Opened at minute 0, the food went out at minute 30, now is minute 36.
    const wait = kitchenWaitOf([orderOf([30])], T0_MS + 36 * MINUTE);
    expect(wait).toEqual({ state: 'waiting', minutes: 6, slow: false });
  });

  it('keeps the oldest of several rounds, and a later round does not reset it', () => {
    const wait = kitchenWaitOf([orderOf([10, 25])], T0_MS + 30 * MINUTE);
    expect(wait).toEqual({ state: 'waiting', minutes: 20, slow: true });
  });

  it('turns slow at the same minute the Cocina ticket turns amber', () => {
    const order = orderOf([0]);
    expect(kitchenWaitOf([order], T0_MS + (KITCHEN_SLOW_MIN - 1) * MINUTE)).toMatchObject({
      slow: false,
    });
    expect(kitchenWaitOf([order], T0_MS + KITCHEN_SLOW_MIN * MINUTE)).toMatchObject({
      slow: true,
    });
  });

  it('says ready once the kitchen marked every sent line, and stops counting', () => {
    const first = orderOf([5]);
    const ready = { ...first, events: [...(first.events ?? []), readyEvent(1, 12, [id(901)])] };
    expect(kitchenWaitOf([ready as Order], T0_MS + 40 * MINUTE)).toEqual({ state: 'ready' });
  });

  it('goes back to waiting when a new round is sent after the ready', () => {
    const first = orderOf([5, 20]);
    const [one] = (first.lines ?? []).map((line) => line.id);
    const half = {
      ...first,
      events: [...(first.events ?? []), readyEvent(1, 12, [one ?? ''])],
    } as Order;
    // #1712: the first round's dish is done, not yet served: "1 de 2 listos".
    expect(kitchenWaitOf([half], T0_MS + 25 * MINUTE)).toEqual({
      state: 'waiting',
      minutes: 5,
      slow: false,
      done: { ready: 1, total: 2 },
    });
  });

  it('shows nothing when nothing was sent, or the only sent dish was voided', () => {
    expect(kitchenWaitOf([orderOf([null])], T0_MS + 5 * MINUTE)).toBeNull();
    const voided = orderOf([5]);
    const gone = {
      ...voided,
      lines: (voided.lines ?? []).map((line) => ({
        ...line,
        void: { reason_code: 'mistake' },
      })),
    } as unknown as Order;
    expect(kitchenWaitOf([gone], T0_MS + 9 * MINUTE)).toBeNull();
  });

  it('ignores a ticket forgotten for more than a shift, as Cocina does', () => {
    expect(kitchenWaitOf([orderOf([0])], T0_MS + 13 * 60 * MINUTE)).toBeNull();
  });

  it('takes the oldest wait across the orders of one table; ready only when all are', () => {
    const waiting = orderOf([20]);
    const done = orderOf([2]);
    const doneReady = {
      ...done,
      id: id(777),
      events: [...(done.events ?? []), readyEvent(2, 8, [id(901)])],
    } as Order;
    expect(kitchenWaitOf([doneReady, waiting], T0_MS + 24 * MINUTE)).toMatchObject({
      state: 'waiting',
      minutes: 4,
    });
    expect(kitchenWaitOf([doneReady], T0_MS + 24 * MINUTE)).toEqual({ state: 'ready' });
  });
});

describe('the words on the tile', () => {
  it('reads as waiting for food, and as ready to serve', () => {
    expect(S.pos.kitchen.waiting(13)).toBe('En cocina 13 min');
    expect(S.pos.kitchen.waitingSpoken(13)).toBe('En cocina 13 minutos');
    expect(S.pos.kitchen.ready).toBe('Lista para servir');
  });
});

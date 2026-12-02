import type { DecimalString, Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { isPosError } from './errors';
import { mergeOrder } from './merge';
import { addLine, recordTicket, reopenOrder, sendLines, setGuests } from './orders';
import { device, GROUPS, id, ITEMS, open, play } from './testing/sim';

/**
 * What contract v0.3 added to the functions that change an order: the short name a line is
 * sold with, the limit of every count, and the events of a ticket on its way to paper. The
 * rest of `orders.ts` is tested through the commands, with a real database
 * (`apps/app/src/local/commands.test.ts`), and against the server (`differential.test.ts`).
 */
const refusal = (run: () => unknown): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    if (isPosError(error)) return error.code;
    throw error;
  }
};

const dish = (n: number) => {
  const item = ITEMS[n];
  if (item === undefined) throw new Error(`no item ${n}`);
  return item;
};
const TORTILLA = [{ optionId: id(5, 1) }];

describe('a line', () => {
  it('carries the short name the menu had when it was sold', () => {
    const on = device(0);
    const order = addLine(open(on), { item: dish(0), groups: GROUPS, options: TORTILLA }, on.actor);
    expect(order.lines?.[0]).toMatchObject({ name: 'Taco al pastor', short_name: 'PASTOR' });
    // the menu changes afterwards: the line keeps what it was sold with
    const renamed = { ...dish(0), short_name: 'PASTOR GDE' };
    const again = addLine(order, { item: renamed, groups: GROUPS, options: TORTILLA }, on.actor);
    expect(again.lines?.map((line) => line.short_name)).toEqual(['PASTOR', 'PASTOR GDE']);
  });

  it('has none when the menu has none, or only spaces', () => {
    const on = device(0);
    let order = addLine(open(on), { item: dish(2), groups: GROUPS, options: [] }, on.actor);
    order = addLine(order, { item: dish(3), groups: GROUPS, options: [] }, on.actor);
    expect(order.lines?.map((line) => line.short_name)).toEqual([null, null]);
    const long = { ...dish(3), short_name: 'x'.repeat(25) };
    expect(
      refusal(() => addLine(order, { item: long, groups: GROUPS, options: [] }, on.actor)),
    ).toBe('invalid');
  });
});

describe('a line nobody sent yet is changed by replacing it (contract 0.4)', () => {
  const taco = { item: dish(0), groups: GROUPS, options: TORTILLA };
  const counting = (order: Order) =>
    (order.lines ?? []).filter((line) => line.void == null && line.superseded_by == null);

  it('leaves one line that counts, also when two devices changed the same one', () => {
    const mine = device(0);
    const base = addLine(open(mine), taco, mine.actor);
    const old = base.lines?.[0];
    if (old === undefined) throw new Error('the order has a line');

    mine.actor.now += 1000;
    const two = addLine(
      base,
      { ...taco, qty: '2' as DecimalString, replacesLineId: old.id },
      mine.actor,
    );
    const [first, second] = two.lines ?? [];
    expect(first?.void ?? null).toBeNull(); // replaced, not voided
    expect([first?.superseded_by, second?.replaces_line_id]).toEqual([second?.id, old.id]);
    expect(two.totals.total).toBe(second?.amounts.net);
    expect(first?.amounts.net).toBe(0);

    // another device changed the same line a moment later, from the same starting point
    const theirs = device(1, mine.actor.now + 1000);
    const three = addLine(
      base,
      { ...taco, qty: '3' as DecimalString, replacesLineId: old.id },
      theirs.actor,
    );
    const both = mergeOrder(two, three);
    expect(mergeOrder(three, two)).toEqual(both);
    expect(both.lines).toHaveLength(3);
    expect(counting(both).map((line) => line.id)).toEqual([three.lines?.[1]?.id]);
    expect(both.totals.total).toBe(three.totals.total);

    // only the line that counts goes to the kitchen
    const sent = sendLines(both, undefined, mine.actor);
    expect(
      (sent.lines ?? []).filter((line) => line.sent_at != null).map((line) => line.id),
    ).toEqual(counting(both).map((line) => line.id));
  });

  it('refuses to replace a line the order does not have', () => {
    const on = device(0);
    expect(
      refusal(() => addLine(open(on), { ...taco, replacesLineId: id(2, 999) }, on.actor)),
    ).not.toBeNull();
  });
});

describe('the counts of an order', () => {
  it('stop at 9,999, like the server', () => {
    const on = device(0);
    const order = open(on);
    expect(setGuests(order, 9999, on.actor).guests).toBe(9999);
    expect(refusal(() => setGuests(order, 10_000, on.actor))).toBe('invalid');
    const line = { item: dish(3), groups: GROUPS, options: [] };
    expect(addLine(order, { ...line, seat: 9999 }, on.actor).lines?.[0]?.seat).toBe(9999);
    expect(refusal(() => addLine(order, { ...line, seat: 10_000 }, on.actor))).toBe('invalid');
    expect(refusal(() => addLine(order, { ...line, seat: 0 }, on.actor))).toBe('invalid');
  });

  it('an order is not reopened more than 9,999 times', () => {
    const on = device(0);
    const cancelled = play(open(on), [{ what: 22, a: 0, b: 0, c: 0, wait: 1 }], on);
    expect(cancelled.status).toBe('cancelled');
    const reason = { reasonCode: 'customer_left' };
    expect(reopenOrder(cancelled, reason, on.actor).reopen_count).toBe(1);
    const worn = { ...cancelled, reopen_count: 9999 };
    expect(refusal(() => reopenOrder(worn, reason, on.actor))).toBe('invalid');
  });
});

describe('what happens to a ticket', () => {
  it('is an event of the order, with what the ticket was', () => {
    const on = device(0);
    const order = addLine(open(on), { item: dish(3), groups: GROUPS, options: [] }, on.actor);
    const lineId = order.lines?.[0]?.id ?? '';
    const failed = recordTicket(
      order,
      'print_failed',
      {
        ticket: 'kitchen',
        stationId: id(6, 9),
        lineIds: [lineId],
        printer: ' Cocina ',
        reason: 'paper_out',
      },
      on.actor,
    );
    const event = failed.events?.at(-1);
    expect(event).toMatchObject({ kind: 'print_failed', by: on.actor.by });
    expect(event?.data).toEqual({
      ticket: 'kitchen',
      station_id: id(6, 9),
      line_ids: [lineId],
      printer: 'Cocina',
      reason: 'paper_out',
    });
    expect(failed.lines).toEqual(order.lines); // nothing else changes
    const rerouted = recordTicket(
      failed,
      'print_rerouted',
      { ticket: 'kitchen', stationId: id(6, 9), printer: 'Barra', fromPrinter: 'Cocina' },
      on.actor,
    );
    expect(rerouted.events?.at(-1)?.data).toEqual({
      ticket: 'kitchen',
      station_id: id(6, 9),
      printer: 'Barra',
      from_printer: 'Cocina',
    });
  });

  it('can be written on an order that is no longer open: a receipt printed again', () => {
    const on = device(0);
    const cancelled = play(open(on), [{ what: 22, a: 0, b: 0, c: 0, wait: 1 }], on);
    const check = cancelled.checks[0]?.id ?? '';
    const again = recordTicket(
      cancelled,
      'reprinted',
      { ticket: 'receipt', checkId: check },
      on.actor,
    );
    expect(again.status).toBe('cancelled');
    expect(again.events?.at(-1)).toMatchObject({
      kind: 'reprinted',
      data: { ticket: 'receipt', check_id: check },
    });
    expect(
      refusal(() =>
        recordTicket(again, 'reprinted', { ticket: 'receipt', checkId: 'x' }, on.actor),
      ),
    ).toBe('not_found');
  });
});

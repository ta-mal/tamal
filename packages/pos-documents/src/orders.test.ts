import { decimal } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { isPosError } from './errors';
import {
  addLine,
  cancelIfEmpty,
  recordTicket,
  removeLine,
  reopenOrder,
  replaceLine,
  setGuests,
  UNSENT_REASON,
} from './orders';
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

describe('a line changed before it is sent (the order screen, #165), as a v0.3 document', () => {
  const agua = { item: dish(2), groups: GROUPS, options: [] };

  it('one more tap is joined with the lines like it, and the totals say so', () => {
    const on = device(0);
    let order = addLine(open(on), { ...agua, merge: true }, on.actor);
    order = addLine(order, { ...agua, merge: true }, on.actor);
    const live = (order.lines ?? []).filter((line) => line.void == null);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ qty: '2', short_name: null });
    expect(order.lines?.[0]?.void).toMatchObject({ reason_code: UNSENT_REASON.replaced });
    // 2 x $30.00. `gross` is of contract v0.3: what was sold before any discount.
    expect(order.totals).toMatchObject({ gross: 6000, total: 6000, due: 6000 });
  });

  it('is not joined with a line the kitchen ticket names differently', () => {
    const on = device(0);
    const taco = { item: dish(0), groups: GROUPS, options: TORTILLA, merge: true };
    let order = addLine(open(on), taco, on.actor);
    // The menu's short name changed between two taps: what was sold as PASTOR stays PASTOR.
    const renamed = { ...taco, item: { ...dish(0), short_name: 'PASTOR GDE' } };
    order = addLine(order, renamed, on.actor);
    expect(order.lines?.map((line) => [line.short_name, line.qty, line.void == null])).toEqual([
      ['PASTOR', '1', true],
      ['PASTOR GDE', '1', true],
    ]);
    // The same name again: joined with its own, not with the other.
    order = addLine(order, renamed, on.actor);
    const live = (order.lines ?? []).filter((line) => line.void == null);
    expect(live.map((line) => [line.short_name, line.qty])).toEqual([
      ['PASTOR', '1'],
      ['PASTOR GDE', '2'],
    ]);
  });

  it('the line that takes the place of another carries the short name, and one taken off leaves nothing', () => {
    const on = device(0);
    const taco = { item: dish(0), groups: GROUPS, options: TORTILLA };
    let order = addLine(open(on), taco, on.actor);
    const first = order.lines?.[0];
    if (first === undefined) throw new Error('no line');
    order = replaceLine(
      order,
      first.id,
      { ...taco, qty: decimal('3'), note: 'sin piña' },
      on.actor,
    );
    const second = order.lines?.[1];
    expect(second).toMatchObject({ short_name: 'PASTOR', qty: '3', note: 'sin piña', void: null });
    expect(order.totals).toMatchObject({ gross: 8400, total: 8400 });
    if (second === undefined) throw new Error('no line');
    order = removeLine(order, second.id, on.actor);
    expect(order.lines?.[1]?.void).toMatchObject({
      reason_code: UNSENT_REASON.removed,
      was_prepared: false,
      authorized_by: null,
    });
    expect(order.totals).toMatchObject({ gross: 0, total: 0, due: 0 });
    // Nothing came of the order: it can be cancelled as a table opened by mistake.
    const gone = cancelIfEmpty(order, { reasonCode: 'opened_by_mistake' }, on.actor);
    expect(gone.status).toBe('cancelled');
    expect(gone.totals).toMatchObject({ gross: 0, total: 0 });
  });

  it('a seat or a count out of the contract is refused with `invalid`, also when replacing', () => {
    const on = device(0);
    const order = addLine(open(on), agua, on.actor);
    const line = order.lines?.[0];
    if (line === undefined) throw new Error('no line');
    expect(refusal(() => replaceLine(order, line.id, { ...agua, seat: 10_000 }, on.actor))).toBe(
      'invalid',
    );
    expect(replaceLine(order, line.id, { ...agua, seat: 9999 }, on.actor).lines?.[1]?.seat).toBe(
      9999,
    );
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

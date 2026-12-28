import { centavos, type MenuItem, type ModifierGroup, type Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, item, LOCATION_ID } from './fixtures.testing';
import {
  addLine,
  type Actor,
  discountLine,
  openOrder,
  PosError,
  recordRemake,
  replaceLine,
  sendLines,
} from './orderDocs';

/**
 * #1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): Don Chuy makes the
 * birthday flan a courtesy with Marisol's PIN, then writes the kitchen's note. A change that
 * does not touch the price (the note, the allergy marks, the seat, an option that costs nothing)
 * is saved on a line with a discount or courtesy, with no PIN, and the new version carries the
 * courtesy as it was; the kitchen gets the note when the line is sent. Another count or a priced
 * option still asks to take the discount off first (`line_discounted`).
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T20:00:00Z');
const chuy = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const EXTRAS: ModifierGroup = {
  id: id(620),
  name: 'Extras',
  min_select: 0,
  max_select: 2,
  version: 1,
  options: [
    { id: id(621), name: 'Con canela', price_delta: centavos(0) },
    { id: id(622), name: 'Bola de helado', price_delta: centavos(1500) },
  ],
};
const FLAN: MenuItem = { ...item(210, 'Flan napolitano', 4500), modifier_group_ids: [EXTRAS.id] };
const courtesy = (qty?: number) => ({
  kind: 'courtesy' as const,
  ...(qty === undefined ? {} : { qty }),
  reasonCode: 'cumpleanos',
  authorizedBy: id(301),
  authorizationProof: 'proof',
});

/** The flan on Mesa 1 (`qty` of them), made a courtesy (of `free` units), nothing sent. */
function birthday(qty = 1, free?: number): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    chuy(),
  );
  const order = addLine(empty, { item: FLAN, groups: [EXTRAS], qty }, chuy(1));
  return discountLine(order, flanOf(order).id, courtesy(free), chuy(2));
}

function flanOf(order: Order) {
  const line = (order.lines ?? []).find((l) => l.void == null && l.superseded_by == null);
  if (line === undefined) throw new Error('no flan on the order');
  return line;
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'no refusal';
}

describe('a change that keeps the price on a line with a courtesy (#1838)', () => {
  it('saves the note with no PIN, keeps the courtesy and sends the note to the kitchen', () => {
    const order = birthday();
    const before = flanOf(order);
    expect(order.totals.total).toBe(0);
    const noted = replaceLine(
      order,
      before.id,
      { item: FLAN, groups: [EXTRAS], note: 'Cantar Las Mañanitas' },
      chuy(10),
    );
    const after = flanOf(noted);
    // In place: the manager's proof is for this id (contract v0.209.0).
    expect((noted.lines ?? []).map((l) => l.id)).toEqual([before.id]);
    expect(after.replaces_line_id ?? null).toBeNull();
    expect(after.note).toBe('Cantar Las Mañanitas');
    expect(after.discount).toEqual(before.discount);
    expect(after.changed_at?.discount).toBe(before.changed_at?.discount);
    expect(after.changed_at?.note).toBe(new Date(T + 10).toISOString());
    expect(noted.totals.total).toBe(0);

    const sent = sendLines(noted, [after.id], null, chuy(20));
    const cooking = (sent.lines ?? []).filter((l) => l.sent_at != null);
    expect(cooking.map((l) => l.note)).toEqual(['Cantar Las Mañanitas']);
    expect(cooking[0]?.discount?.kind).toBe('courtesy');
    expect(sent.totals.total).toBe(0);
  });

  it('saves an option that costs nothing, an allergy mark and another seat', () => {
    const order = birthday();
    const changed = replaceLine(
      order,
      flanOf(order).id,
      {
        item: FLAN,
        groups: [EXTRAS],
        options: [{ optionId: id(621) }],
        allergy: { allergens: ['milk'] },
        seat: 2,
      },
      chuy(10),
    );
    const after = flanOf(changed);
    expect(after.modifiers?.map((m) => m.name)).toEqual(['Con canela']);
    expect(after.allergy?.allergens).toEqual(['milk']);
    expect(after.seat).toBe(2);
    expect(after.discount?.kind).toBe('courtesy');
    expect(changed.totals.total).toBe(0);
  });

  it('moves the clock past the one the note had, even on a slow clock', () => {
    const order = birthday();
    const line = flanOf(order).id;
    const first = replaceLine(order, line, { item: FLAN, groups: [EXTRAS], note: 'a' }, chuy(10));
    const second = replaceLine(first, line, { item: FLAN, groups: [EXTRAS], note: 'b' }, chuy(5));
    const clock = (o: Order) => Date.parse(flanOf(o).changed_at?.note ?? '');
    expect(clock(second)).toBeGreaterThan(clock(first));
    expect(flanOf(second).note).toBe('b');
  });

  it("clocks the first note past the line's birth, even on a clock behind it", () => {
    // The server reads a line never changed by its birth: a note at that instant would look
    // unchanged to it.
    const order = birthday();
    const flan = flanOf(order);
    const noted = replaceLine(
      order,
      flan.id,
      { item: FLAN, groups: [EXTRAS], note: 'a' },
      chuy(-60),
    );
    expect(Date.parse(flanOf(noted).changed_at?.note ?? '')).toBeGreaterThan(
      Date.parse(flan.created_at),
    );
  });

  it('another seat stays on the same line', () => {
    const order = birthday();
    const line = flanOf(order).id;
    const seated = replaceLine(order, line, { item: FLAN, groups: [EXTRAS], seat: 2 }, chuy(10));
    expect(flanOf(seated).seat).toBe(2);
    expect(flanOf(seated).id).toBe(line);
  });

  it('keeps a courtesy on some units when only the note changes', () => {
    const order = birthday(2, 1);
    const noted = replaceLine(
      order,
      flanOf(order).id,
      { item: FLAN, groups: [EXTRAS], qty: 2, note: 'Uno con vela' },
      chuy(10),
    );
    expect(flanOf(noted).discount?.qty).toBe(1);
    expect(noted.totals.total).toBe(order.totals.total);
  });

  it('still asks to take the courtesy off for a priced option or another count', () => {
    const order = birthday();
    const line = flanOf(order).id;
    expect(
      refusal(() =>
        replaceLine(
          order,
          line,
          { item: FLAN, groups: [EXTRAS], options: [{ optionId: id(622) }] },
          chuy(10),
        ),
      ),
    ).toBe('line_discounted');
    expect(
      refusal(() =>
        replaceLine(order, line, { item: FLAN, groups: [EXTRAS], qty: 2, note: 'x' }, chuy(10)),
      ),
    ).toBe('line_discounted');
  });

  it('a sent courtesy still takes a note to the kitchen with Rehacer', () => {
    const order = birthday();
    const sent = sendLines(order, [flanOf(order).id], null, chuy(5));
    const remade = recordRemake(
      sent,
      flanOf(sent).id,
      { note: 'Cantar Las Mañanitas', reasonCode: null, stationId: null },
      chuy(10),
    );
    const event = (remade.events ?? []).find((e) => e.kind === 'line_remade');
    expect(event?.note).toBe('Cantar Las Mañanitas');
    expect(remade.totals.total).toBe(0);
  });
});

import { readFileSync } from 'node:fs';
import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { type Actor, openOrder } from './orderDocs';
import { setTableNote } from './tableNote';
import { setGuests } from './transferDocs';

/**
 * #1883 "Nota de mesa": what a tablet writes when it edits a table's note, read as the server
 * merges it. Both suites read the same cases (`packages/api-contracts/vectors/order_note.json`,
 * `packages/pos-core/tests/test_order_note_vectors_1883.py`): here each tablet's copy must be the
 * case's `writes`; the server's suite merges those copies in every order and must store `server`.
 */
interface Facts {
  note: string | null;
  note_clock: string | null;
  guests: number | null;
  guests_clock: string | null;
}

interface Tablet {
  from: 'base' | number;
  now: string;
  set?: string | null;
  guests?: number;
  writes: Facts;
}

interface Case {
  name: string;
  base: Facts;
  tablets: Tablet[];
  server: Facts;
}

const spec = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/order_note.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

const LOCATION = {
  id: '00000000-0000-0000-0000-000000000001',
  timezone: 'America/Mexico_City',
  business_day_cutoff: '05:00:00',
};

function withFacts(order: Order, facts: Facts): Order {
  return {
    ...order,
    note: facts.note,
    guests: facts.guests,
    changed_at: { ...order.changed_at, note: facts.note_clock, guests: facts.guests_clock },
  };
}

function factsOf(order: Order): Facts {
  return {
    note: order.note ?? null,
    note_clock: order.changed_at?.note ?? null,
    guests: order.guests ?? null,
    guests_clock: order.changed_at?.guests ?? null,
  };
}

describe('two tablets editing a table note write what the server merges alike (#1883)', () => {
  it.each(spec.cases)('$name', (c) => {
    const opener: Actor = { by: 'w1', deviceId: 'd0', now: Date.parse('2026-12-28T18:00:00Z') };
    const opened = openOrder(
      { location: LOCATION, folio: 'A-0001', table: { id: 'T3', label: '3' } },
      opener,
    );
    const base = withFacts(opened, c.base);
    const copies: Order[] = [];
    c.tablets.forEach((tablet, n) => {
      const start = tablet.from === 'base' ? base : copies[tablet.from];
      if (start === undefined) throw new Error(`tablet ${String(n)} starts from no copy`);
      const actor: Actor = {
        by: `w${String(n)}`,
        deviceId: `d${String(n)}`,
        now: Date.parse(tablet.now),
      };
      const copy =
        tablet.guests === undefined
          ? setTableNote(start, tablet.set ?? null, actor)
          : setGuests(start, tablet.guests, actor);
      expect(factsOf(copy)).toEqual(tablet.writes);
      copies.push(copy);
    });
  });
});

import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { ANSWER_GUARD_MS, answerAllowed, remakesAfterVoid, remakesToTell } from './remakeAfterVoid';

/**
 * TM-2195 (proposed, recommended default, waiter loop r140): a "Rehacer" made after another tablet
 * voided the dish, read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/remake_after_void.json`, `test_remake_after_void_2195.py`), in
 * every order of the events.
 */
interface Case {
  name: string;
  lines: { line: string; sent: boolean; void_at?: number; rest_of?: string }[];
  remakes: { id: string; line: string; at: number }[];
  expect: string[];
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/remake_after_void.json', import.meta.url),
    'utf-8',
  ),
) as { lines: Record<string, string>; ids: Record<string, string>; cases: Case[] };

const START = Date.UTC(2026, 11, 29, 20, 0, 0);
/** The instant `seconds` after the start, written to the microsecond ("…:20.000400Z"), so the
 * tablet's own parsing of a time finer than a millisecond is what the sub-millisecond cases test. */
function iso(seconds: number): string {
  const micros = Math.round(seconds * 1_000_000);
  const millis = Math.floor(micros / 1000);
  const rest = String(micros - millis * 1000).padStart(3, '0');
  return new Date(START + millis).toISOString().replace('Z', `${rest}Z`);
}
const TABLET_A = '00000000-0000-0000-0000-0000000000a1';
const TABLET_B = '00000000-0000-0000-0000-0000000000b2';

function named(symbol: string): string {
  const [name = '', spelling] = symbol.split('!');
  const found = VECTORS.lines[name] ?? name;
  if (spelling === 'upper') return found.toUpperCase();
  return spelling === 'bare' ? found.replaceAll('-', '') : found;
}

function orderOf(spec: Case, remakes: Case['remakes'], device = TABLET_A): Order {
  const voidOf = (name: string) => spec.lines.find((l) => l.line === name)?.void_at ?? 0;
  const lines = spec.lines.map(
    (each) =>
      ({
        id: VECTORS.lines[each.line] ?? each.line,
        name: 'Gringa de pastor',
        qty: '1',
        menu_item_id: 'gringa',
        // What a partial void leaves (#1302): made by the void's person at the void's instant.
        created_by: each.rest_of === undefined ? 'w' : 'm',
        created_at: iso(each.rest_of === undefined ? 0 : voidOf(each.rest_of)),
        sent_at: each.sent ? iso(10) : null,
        void:
          each.void_at === undefined
            ? null
            : { at: iso(each.void_at), by: 'm', reason_code: 'wrong_item', was_prepared: false },
      }) as unknown as OrderLine,
  );
  const events: OrderEvent[] = remakes.map((each) => ({
    id: VECTORS.ids[each.id] ?? each.id,
    kind: 'line_remade',
    at: iso(each.at),
    by: 'w',
    device_id: device,
    data: { line_id: named(each.line) },
  }));
  return { id: 'o', lines, events } as unknown as Order;
}

function* orders<T>(list: readonly T[]): Generator<T[]> {
  if (list.length <= 1) {
    yield [...list];
    return;
  }
  for (const [i, head] of list.entries()) {
    for (const rest of orders([...list.slice(0, i), ...list.slice(i + 1)])) yield [head, ...rest];
  }
}

describe('a Rehacer after another tablet voided the dish (TM-2195)', () => {
  for (const spec of VECTORS.cases) {
    it(spec.name, () => {
      const want = spec.expect.map((x) => VECTORS.ids[x]).sort();
      for (const arrival of orders(spec.remakes)) {
        const got = remakesAfterVoid(orderOf(spec, arrival)).map(({ event }) => event.id);
        expect(got.sort()).toEqual(want);
      }
    });
  }

  const [first] = VECTORS.cases;
  if (first === undefined) throw new Error('No vectors.');

  it('a tap right after an answer is the same double tap: ignored, the next notice kept', () => {
    // The first tap hides its notice and the next one moves up under the finger.
    expect(answerAllowed(null, 1_000)).toBe(true);
    expect(answerAllowed(1_000, 1_000 + ANSWER_GUARD_MS - 1)).toBe(false);
    expect(answerAllowed(1_000, 1_000 + ANSWER_GUARD_MS)).toBe(true);
  });

  it('only the tablet that made the remake tells its waiter, until answered', () => {
    const order = orderOf(first, first.remakes);
    const id = VECTORS.ids.R1 ?? '';
    expect(remakesToTell(order, TABLET_A, new Set()).map(({ event }) => event.id)).toEqual([id]);
    expect(remakesToTell(order, TABLET_B, new Set())).toEqual([]);
    expect(remakesToTell(order, TABLET_A, new Set([id]))).toEqual([]);
    expect(remakesToTell(order, null, new Set())).toEqual([]);
  });
});

import { readFileSync } from 'node:fs';
import type { OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { birthsOf, copiesIn } from './copyOf';
import { stableId } from './foldIds';
import { sha256, stableIdSync } from './stableIdSync';

/**
 * #1565 item 4: a birth in a fold's `copy_of` reads as on the server, and item 2: the ids a fold
 * makes are the server's, made at once. Both suites read the same cases
 * (`packages/pos-core/tests/vectors/copy_of.json`, `test_copy_of_births_1565.py`).
 */
const VECTORS = new URL(
  '../../../../packages/pos-core/tests/vectors/copy_of.json',
  import.meta.url,
);
const read = JSON.parse(readFileSync(VECTORS, 'utf-8')) as {
  births: { event_at: string; at: unknown; us: number | null }[];
  stable_ids: { parts: string[]; id: string }[];
};

const BILL = '00000000-0000-0000-0000-000000000009';
const VERSION = '00000000-0000-0000-0000-000000000003';
const COPY = stableIdSync('line', VERSION, BILL);

const fold = (at: string, born: unknown): OrderEvent =>
  ({
    id: 'e1',
    kind: 'merged_in',
    at,
    by: 'w1',
    data: { from_order_id: 'c', copy_of: [{ copy: COPY, dish: VERSION, line: VERSION, at: born }] },
  }) as unknown as OrderEvent;

describe('a birth in copy_of reads as on the server (#1565 item 4)', () => {
  it.each(read.births)('$at at a fold at $event_at', ({ event_at, at, us }) => {
    const event = fold(event_at, at);
    expect(copiesIn([event]).get(COPY)?.at !== undefined).toBe(us !== null);
    expect(birthsOf([event], BILL).get(COPY) ?? null).toBe(us);
  });
});

describe('the ids a fold makes, at once (#1565 item 2)', () => {
  it.each(read.stable_ids)('$id', async ({ parts, id }) => {
    expect(stableIdSync(...parts)).toBe(id);
    expect(await stableId(...parts)).toBe(id);
  });

  it('hashes as crypto.subtle does, at every length around a block', async () => {
    for (let length = 0; length <= 200; length++) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 131 + length * 7) % 256);
      const expected = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      expect([...sha256(bytes)]).toEqual([...expected]);
    }
  });
});

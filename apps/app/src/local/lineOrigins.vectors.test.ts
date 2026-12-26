import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { instantUs } from './copyOf';
import { lineOrigins, originKey, originSplit } from './lineOrigins';

/**
 * #1621: which table each dish of a joined bill came from, and the split "Por mesa de origen",
 * read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/line_origins.json`, `test_line_origins_1621.py`).
 */
interface BillSpec {
  table: string;
  label: string;
  lines: (string | null)[][];
  events: { id: string; kind: string; at: string; data: Record<string, unknown> }[];
}
interface Case {
  name: string;
  order: string;
  bills: Record<string, BillSpec>;
  expect: {
    joined_at: string | null;
    lines: Record<string, string>;
    tables: [string, string][];
    split: {
      count: number;
      shared: string[];
      placement: Record<string, number>;
      shares: Record<string, number[]>;
    } | null;
  };
}
const CASES = (
  JSON.parse(
    readFileSync(
      new URL('../../../../packages/pos-core/tests/vectors/line_origins.json', import.meta.url),
      'utf-8',
    ),
  ) as { cases: Case[] }
).cases;

const billOf = (id: string, spec: BillSpec): Order =>
  ({
    id,
    table_id: spec.table,
    table_label: spec.label,
    lines: spec.lines.map(
      ([lineId, createdAt, replaces, supersededBy]) =>
        ({
          id: lineId,
          created_at: createdAt,
          replaces_line_id: replaces ?? null,
          superseded_by: supersededBy ?? null,
          void: null,
        }) as unknown as OrderLine,
    ),
    events: spec.events.map((event) => ({ ...event, by: 'w', device_id: 'd' }) as OrderEvent),
  }) as unknown as Order;

const billsOf = (each: Case) =>
  new Map(Object.entries(each.bills).map(([id, spec]) => [id, billOf(id, spec)]));

const targetOf = (each: Case, bills: ReadonlyMap<string, Order>): Order => {
  const found = bills.get(each.order);
  if (found === undefined) throw new Error(`case ${each.name} has no bill ${each.order}`);
  return found;
};

describe('the origins of a joined bill are the vectors (#1621)', () => {
  it.each(CASES)('$name', (each) => {
    const bills = billsOf(each);
    const found = lineOrigins(targetOf(each, bills), bills);
    expect(found.joinedAt).toBe(
      each.expect.joined_at === null ? null : instantUs(each.expect.joined_at),
    );
    expect(
      Object.fromEntries(
        [...found.byLine].map(([id, origin]) => [
          id.toLowerCase(),
          origin === 'shared' ? origin : originKey(origin),
        ]),
      ),
    ).toEqual(each.expect.lines);
    expect(found.tables.map((table) => [originKey(table), table.label])).toEqual(
      each.expect.tables,
    );
  });
});

describe('the split by origin is the vectors (#1621)', () => {
  it.each(CASES)('$name', (each) => {
    const bills = billsOf(each);
    const split = originSplit(targetOf(each, bills), bills);
    if (each.expect.split === null) {
      expect(split).toBeNull();
      return;
    }
    expect(split?.count).toBe(each.expect.split.count);
    // The vectors name lines in canonical form (lower case); a bill may carry them in any case.
    expect(split?.shared.map((id) => id.toLowerCase())).toEqual(each.expect.split.shared);
    expect(
      Object.fromEntries(
        Object.entries(split?.placement ?? {}).map(([id, seq]) => [id.toLowerCase(), seq]),
      ),
    ).toEqual(each.expect.split.placement);
    // #1625: every check shares each dish added after the join, in equal parts.
    expect(
      Object.fromEntries(
        Object.entries(split?.shares ?? {}).map(([id, seqs]) => [id.toLowerCase(), seqs]),
      ),
    ).toEqual(each.expect.split.shares);
  });
});

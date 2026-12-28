import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { tableAllergyOf } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { checkedAllergies } from './allergy';

/**
 * #1775: a table's allergy, and what a "Revisado" checks on it, read as on the server: both
 * suites read the same cases (`packages/pos-core/tests/vectors/table_allergy.json`,
 * `test_table_allergy_1775.py`).
 */
interface RawEvent {
  kind?: string;
  id: string;
  at: string;
  allergens?: unknown;
  note?: string;
  line_ids?: string[];
  table_allergy_ids?: string[];
}

const spec = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../../packages/pos-core/tests/vectors/table_allergy.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  table: { name: string; events: RawEvent[]; expect: unknown }[];
  checked: {
    name: string;
    lines: { id: string; allergy: boolean }[];
    events: RawEvent[];
    expect: string[];
  }[];
};

const COOK = '00000000-0000-0000-0000-000000000015';

function eventOf(raw: RawEvent, kind: string): OrderEvent {
  const data: Record<string, unknown> = {};
  if ('allergens' in raw) data.allergens = raw.allergens;
  if (raw.line_ids !== undefined) data.line_ids = raw.line_ids;
  if (raw.table_allergy_ids !== undefined) data.table_allergy_ids = raw.table_allergy_ids;
  return {
    id: raw.id,
    kind: kind as OrderEvent['kind'],
    at: raw.at,
    by: kind === 'allergy_checked' ? COOK : '00000000-0000-0000-0000-000000000011',
    device_id: '00000000-0000-0000-0000-000000000020',
    note: raw.note ?? null,
    data: data as NonNullable<OrderEvent['data']>,
  };
}

describe('a table allergy reads alike on the server and the tablet (#1775)', () => {
  it.each(spec.table)('$name', (c) => {
    const order: Pick<Order, 'events'> = {
      events: c.events.map((raw) => eventOf(raw, 'table_allergy')),
    };
    expect(tableAllergyOf(order)).toEqual(c.expect);
  });

  it.each(spec.checked)('$name', (c) => {
    const lines = c.lines.map(
      (l) =>
        ({
          id: l.id,
          allergy: l.allergy ? { allergens: ['peanut'], other: false } : null,
        }) as OrderLine,
    );
    const events = c.events.map((raw) => eventOf(raw, raw.kind ?? 'table_allergy'));
    const checked = checkedAllergies({ lines, events }, new Map([[COOK, true]]));
    expect([...checked.keys()].sort()).toEqual(c.expect);
  });
});

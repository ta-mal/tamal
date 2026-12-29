import { readFileSync } from 'node:fs';
import type { Order, OrderEvent } from '@tamal/api-client';
import { tableAllergyCorrectionsOf, tableAllergyOf } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';

/**
 * TM-2089: "Quitar" on the table's allergy reads alike on the server and the tablet: both suites
 * read the "cleared" cases of `packages/pos-core/tests/vectors/table_allergy.json`
 * (`test_table_allergy_cleared_2089.py`).
 */
interface RawEvent {
  kind: string;
  id: string;
  at: string;
  allergens?: unknown;
  note?: string;
  event_ids?: unknown;
  event_id?: string;
  authorized?: boolean;
  unproven?: boolean;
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
  cleared: {
    name: string;
    events: RawEvent[];
    expect: {
      table: { ids: string[]; allergens: string[]; others: string[] } | null;
      corrections: { allergens: string[]; others: string[] };
    };
  }[];
};

const WAITER = '00000000-0000-0000-0000-000000000011';
const MANAGER = '00000000-0000-0000-0000-000000000013';

function eventOf(raw: RawEvent): OrderEvent {
  const data: Record<string, unknown> = {};
  if ('allergens' in raw) data.allergens = raw.allergens;
  if ('event_ids' in raw) data.event_ids = raw.event_ids;
  if (raw.event_id !== undefined) data.event_id = raw.event_id;
  return {
    id: raw.id,
    kind: raw.kind as OrderEvent['kind'],
    at: raw.at,
    by: WAITER,
    authorized_by: raw.authorized === true ? MANAGER : null,
    device_id: '00000000-0000-0000-0000-000000000020',
    note: raw.note ?? null,
    data: data as NonNullable<OrderEvent['data']>,
    unproven: raw.unproven === true,
  };
}

describe('a table allergy taken off reads alike on the server and the tablet (TM-2089)', () => {
  it.each(spec.cleared)('$name', (c) => {
    const order: Pick<Order, 'events'> = { events: c.events.map(eventOf) };
    expect(tableAllergyOf(order)).toEqual(c.expect.table);
    expect(tableAllergyCorrectionsOf(order)).toEqual(c.expect.corrections);
  });
});

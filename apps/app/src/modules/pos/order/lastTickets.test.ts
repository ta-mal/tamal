import type { Order, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lastTickets } from './lastTickets';

const station = (id: string, name: string, kind: Station['kind']): Station => ({
  id,
  name,
  kind,
  location_id: 'l',
  version: 1,
});
const BARRA = station('b', 'Barra', 'bar');
const COCINA = station('c', 'Cocina', 'kitchen');

const sent = (stationId: string, lineIds: string[], at: string) => ({
  id: `e${at}${stationId}`,
  kind: 'sent',
  at,
  data: { station_id: stationId, line_ids: lineIds },
});

function order(lines: object[], events: object[]): Order {
  return { lines, events } as unknown as Order;
}

describe('lastTickets', () => {
  it('lists the stations that got a ticket, kitchen first', () => {
    const o = order(
      [{ id: '1' }, { id: '2' }],
      [sent('b', ['2'], '2026-12-16T10:00:00Z'), sent('c', ['1'], '2026-12-16T10:00:01Z')],
    );
    expect(lastTickets(o, [BARRA, COCINA]).map((t) => t.stationName)).toEqual(['Cocina', 'Barra']);
  });

  it('leaves out a station whose last ticket was only voided dishes, and an unsent order', () => {
    const o = order(
      [{ id: '1', void: { reason_code: 'x' } }, { id: '2' }],
      [sent('c', ['1'], '2026-12-16T10:00:00Z'), sent('b', ['2'], '2026-12-16T10:00:01Z')],
    );
    expect(lastTickets(o, [BARRA, COCINA]).map((t) => t.stationName)).toEqual(['Barra']);
    expect(lastTickets(order([{ id: '1' }], []), [COCINA])).toEqual([]);
    expect(lastTickets(null, [COCINA])).toEqual([]);
  });
});

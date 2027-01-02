import type { Order, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lastTickets, lastVoidTickets, roundTickets } from './lastTickets';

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

describe('lastVoidTickets (#1036)', () => {
  it('lists the stations with a dish cancelled after it was sent; a dish nobody sent does not count', () => {
    const o = order(
      [
        { id: '1', station_id: 'b', sent_at: 'x', void: { reason_code: 'wrong_item' } },
        { id: '2', station_id: 'c', void: { reason_code: 'not_sent' } },
        { id: '3', station_id: 'c', sent_at: 'x' },
      ],
      [],
    );
    expect(lastVoidTickets(o, [BARRA, COCINA]).map((t) => t.stationName)).toEqual(['Barra']);
    expect(lastVoidTickets(null, [COCINA])).toEqual([]);
  });

  it('counts a dish with no station for the first kitchen station', () => {
    const o = order([{ id: '1', sent_at: 'x', void: { reason_code: 'wrong_item' } }], []);
    expect(lastVoidTickets(o, [BARRA, COCINA]).map((t) => t.stationName)).toEqual(['Cocina']);
  });
});

describe('roundTickets (TM-2272)', () => {
  it('names each station’s ticket of one round, kitchen first, not the last one', () => {
    const o = order(
      [{ id: '1' }, { id: '2' }, { id: '3' }],
      [
        sent('b', ['2'], '2026-12-16T10:00:00Z'),
        sent('c', ['1'], '2026-12-16T10:00:01Z'),
        sent('c', ['3'], '2026-12-16T10:05:00Z'),
      ],
    );
    const tickets = roundTickets(o, [BARRA, COCINA], ['1', '2']);
    expect(tickets.map((t) => [t.stationName, t.sentEventId])).toEqual([
      ['Cocina', 'e2026-12-16T10:00:01Zc'],
      ['Barra', 'e2026-12-16T10:00:00Zb'],
    ]);
  });

  it('leaves out a station whose dishes of the round were all voided, and a null order', () => {
    const o = order(
      [{ id: '1', void: { reason_code: 'x' } }, { id: '2' }],
      [sent('c', ['1'], '2026-12-16T10:00:00Z')],
    );
    expect(roundTickets(o, [COCINA], ['1', '2'])).toEqual([]);
    expect(roundTickets(null, [COCINA], ['1'])).toEqual([]);
  });
});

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

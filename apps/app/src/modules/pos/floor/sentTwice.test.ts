import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { S } from '../../../strings';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { firstName, sentTwiceByOthers, SENT_TWICE_WINDOW_MS } from './sentTwice';

/**
 * TM-2126 (proposed, recommended default, waiter loop r122): Marisol's tablet sent Mesa 6's gringa
 * 1.5 s after Ana's did; when the pull brings Ana's send, Marisol's floor says "Mesa 6: Ana ya
 * envió esto." once. Fixed clocks only.
 */

const at = (ms: number) => new Date(ms).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const ANA = id(311);
const MARISOL = id(312);
const TABLET_A = id(321);
const TABLET_B = id(322);
const GRINGA = lineOf(1, 'Gringa', 8500, { sent_at: at(T0_MS) });
const TABLE = id(406);

const sent = (n: number, by: string, device: string, ms: number): OrderEvent =>
  ({
    id: id(8900 + n),
    kind: 'sent',
    at: at(ms),
    by,
    device_id: device,
    data: { station_id: KITCHEN, line_ids: [GRINGA.id] },
  }) as unknown as OrderEvent;

const ANAS = sent(1, ANA, TABLET_A, T0_MS);
const MINE = sent(2, MARISOL, TABLET_B, T0_MS + 1500);
const orderOf = (events: OrderEvent[]): Order => ({
  ...openOrderOf(6, { lines: [GRINGA] }),
  events,
});
const now = T0_MS + MINUTE;
const judge = (events: OrderEvent[], told: Set<string>, nowMs = now) =>
  sentTwiceByOthers([{ order: orderOf(events), tableId: TABLE }], STATIONS, TABLET_B, nowMs, told);

describe('the second tablet is told (TM-2126)', () => {
  it('once the pull brings the earlier send, and only once', () => {
    const told = new Set<string>();
    expect(judge([MINE], told)).toEqual([]);
    expect(judge([MINE, ANAS], told)).toEqual([{ eventId: MINE.id, tableId: TABLE, by: ANA }]);
    expect(judge([MINE, ANAS], told)).toEqual([]);
  });

  it('the tablet whose send came first is told nothing', () => {
    const told = new Set<string>();
    const found = sentTwiceByOthers(
      [{ order: orderOf([ANAS, MINE]), tableId: TABLE }],
      STATIONS,
      TABLET_A,
      now,
      told,
    );
    expect(found).toEqual([]);
  });

  it('a send older than the window is history', () => {
    expect(judge([MINE, ANAS], new Set(), T0_MS + SENT_TWICE_WINDOW_MS + 2000)).toEqual([]);
  });

  it('two sends of this same tablet are no news from another', () => {
    const again = sent(3, MARISOL, TABLET_B, T0_MS);
    expect(judge([MINE, again], new Set())).toEqual([]);
  });
});

describe('the words (TM-2126)', () => {
  it('say the first name and the table', () => {
    expect(S.pos.floor.sentTwice('6', firstName('Ana López'))).toBe('Mesa 6: Ana ya envió esto.');
    expect(S.pos.floor.sentTwice(null, 'Ana')).toBe('Ana ya envió esto.');
    expect(S.pos.floor.sentTwice('6', firstName(undefined))).toBe(
      'Mesa 6: otra tablet ya envió esto.',
    );
  });
});

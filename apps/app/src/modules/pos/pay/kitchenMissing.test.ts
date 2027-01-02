import type { OrderEvent } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { noteServerTime, resetServerClock } from '../../../local/serverClock';
import { lineOf, MINUTE, openOrderOf } from '../floor/orders.testing';
import { kitchenMissingNow } from './kitchenMissing';

/**
 * TM-2153 (skeptic review of the main merge): on a tablet 27 h ahead that knows its gap, a dish
 * sent 6 minutes ago (stamped on the server's clock) still counts on Cobrar as missing from the
 * kitchen. Read on the tablet's own clock it would be 27 h old, past the kitchen's 12 h, and
 * Cobrar would say nothing.
 */

const SERVER = Date.parse('2026-12-28T20:00:00Z');
const HOUR = 3_600_000;

afterEach(() => {
  resetServerClock();
});

describe('Cobrar\'s "platos en cocina" on a tablet whose clock is ahead (TM-2153)', () => {
  it('counts a dish sent 6 minutes ago on the server clock', () => {
    const tablet = SERVER + 27 * HOUR;
    noteServerTime(new Date(SERVER).toISOString(), tablet);
    noteServerTime(new Date(SERVER).toISOString(), tablet);
    const sentAt = new Date(SERVER - 6 * MINUTE).toISOString();
    const line = lineOf(1, 'Plato 1', 5000, { sent_at: sentAt });
    const sent = {
      id: id(801),
      kind: 'sent',
      at: sentAt,
      data: { station_id: id(700), line_ids: [line.id] },
    } as unknown as OrderEvent;
    const order = { ...openOrderOf(1, { lines: [line] }), events: [sent] };
    expect(kitchenMissingNow([order], {}, tablet)).toBe(1);
  });
});

import type { OrderEvent } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import {
  noteServerTime,
  resetServerClock,
  startStamping,
  stampNow,
} from '../../../local/serverClock';
import { kitchenWaitOf } from './kitchenWait';
import { lineOf, MINUTE, openOrderOf } from './orders.testing';
import { useNow } from './useNow';

/**
 * TM-2153: a tablet 27 h ahead stamps its dishes on the server's clock, so the floor reads the
 * time passed on that clock too: the tile says "6 min", not nothing (a send 27 h old is past the
 * shift and dropped).
 */

const SERVER = Date.parse('2026-12-28T20:00:00Z');
const HOUR = 3_600_000;

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

function Minutes({ sentAt }: { sentAt: number }) {
  const now = useNow();
  const line = lineOf(1, 'Plato 1', 5000, { sent_at: new Date(sentAt).toISOString() });
  const sent = {
    id: id(801),
    kind: 'sent',
    at: new Date(sentAt).toISOString(),
    data: { station_id: id(700), line_ids: [line.id] },
  } as unknown as OrderEvent;
  const order = { ...openOrderOf(1, { lines: [line] }), events: [sent] };
  const wait = kitchenWaitOf([order], now);
  return <span>{wait?.state === 'waiting' ? `${String(wait.minutes)} min` : 'none'}</span>;
}

describe("the floor's clock on a tablet whose clock is ahead (TM-2153)", () => {
  it('reads a dish stamped on the server clock six minutes ago as six minutes', () => {
    vi.useFakeTimers({ now: SERVER + 27 * HOUR });
    noteServerTime(new Date(SERVER).toISOString(), SERVER + 27 * HOUR);
    noteServerTime(new Date(SERVER).toISOString(), SERVER + 27 * HOUR);
    startStamping();
    const sentAt = stampNow() - 6 * MINUTE;
    expect(renderToStaticMarkup(<Minutes sentAt={sentAt} />)).toBe('<span>6 min</span>');
  });
});

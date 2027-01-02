import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerClock, stampNow, startStamping } from '../../local/serverClock';
import { offerStands, type UndoOffer } from './undoOffer';

/**
 * TM-2153: on a tablet 27 h ahead the payment is stamped on the server's clock, so "Deshacer
 * cobro" counts its window on that clock: offered right after the charge, gone after it.
 */

const NOW = Date.parse('2026-12-28T10:00:00Z');
const HOUR = 3_600_000;

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

const offer = (at: number): UndoOffer => ({
  orderId: 'o',
  paymentId: 'p',
  by: 'ana',
  label: 'Mesa 1',
  tableId: null,
  tableLabel: null,
  at,
  closed: true,
});

describe('Deshacer cobro on a tablet whose clock is off (TM-2153)', () => {
  it('stands right after a charge stamped on the server clock, and ends after its window', () => {
    vi.useFakeTimers({ now: NOW + 27 * HOUR });
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    startStamping();
    const charged = offer(stampNow());
    expect(offerStands(charged)).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(offerStands(charged)).toBe(false);
  });
});

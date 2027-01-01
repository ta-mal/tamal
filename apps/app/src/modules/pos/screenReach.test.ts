import { describe, expect, it } from 'vitest';
import type { SendResult } from '../../local/orderStore';
import { reachedOnScreen } from './screenReach';

/** TM-2116: a send with no printer to a station that reads on its screen counts as sent there. */
describe('reachedOnScreen', () => {
  const base: SendResult = {
    sent: [{ stationName: 'Barra', lines: 1 }],
    failed: [],
    unprinted: [
      { stationId: 'c', stationName: 'Cocina', reason: 'no_printer', lineIds: ['l1', 'l2'] },
      { stationId: 'x', stationName: 'Postres', reason: 'no_printer', lineIds: ['l3'] },
    ],
  };

  it('a station whose screen reaches goes with the sent ones, so the order goes back to Mesas', () => {
    const out = reachedOnScreen(base, (id) => id === 'c' || id === 'x');
    expect(out.unprinted).toEqual([]);
    expect(out.sent).toEqual([
      { stationName: 'Barra', lines: 1 },
      { stationName: 'Cocina', lines: 2 },
      { stationName: 'Postres', lines: 1 },
    ]);
  });

  it('a station with no screen keeps #1130 warning', () => {
    const out = reachedOnScreen(base, (id) => id === 'c');
    expect(out.unprinted.map((u) => u.stationName)).toEqual(['Postres']);
    expect(out.sent.map((s) => s.stationName)).toEqual(['Barra', 'Cocina']);
  });

  it('a printer that failed keeps its banner even when the screen reaches', () => {
    const paper: SendResult = {
      sent: [],
      failed: [],
      unprinted: [{ stationId: 'c', stationName: 'Cocina', reason: 'paper_out', lineIds: ['l1'] }],
    };
    expect(reachedOnScreen(paper, () => true)).toEqual(paper);
  });

  it('nothing reaches: the result is the same', () => {
    expect(reachedOnScreen(base, () => false)).toEqual(base);
  });
});

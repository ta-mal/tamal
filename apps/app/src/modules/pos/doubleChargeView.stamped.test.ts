import { afterEach, describe, expect, it, vi } from 'vitest';
import { openTestDb } from '../../db/drivers/node.testing';
import { migrate } from '../../db/schema';
import { applyPull, applySnapshot } from '../../local/apply';
import { billOf, instant } from '../../local/doubleCharge.testing';
import { id, pullOf, snapshotOf } from '../../local/fixtures.testing';
import { readClosedSince } from '../../local/queries';
import { noteServerTime, resetServerClock, startStamping } from '../../local/serverClock';
import { doubleChargeRows, myDoubleCharges, noticeOf } from './doubleChargeView';

/**
 * TM-2153 with TM-2151: payments and closes are stamped on the server's clock (`stampNow`), so a
 * check charged twice is read on that clock too, on a tablet whose own clock is a day off: the
 * extra payment's "Deshacer mi cobro" keeps its window (10 s for this one), and the bill stays
 * among the last 12 hours' closed bills.
 */

const HOUR = 3_600_000;
const BETO = id(12);
const MARISOL = id(13);
const TABLET_B = id(22);
const NAMES = new Map([
  [BETO, 'Beto Ramírez'],
  [MARISOL, 'Marisol Pérez'],
]);

const twice = () =>
  billOf(
    13000,
    [
      { amount: 13000, tip: 0, t: 10, by: BETO, reversed: false, device: id(21) },
      { amount: 13000, tip: 0, t: 12, by: MARISOL, reversed: false, device: TABLET_B },
    ],
    { table_label: '4' },
  );

/** The tablet's clock `gapMs` off the server's, measured before the PIN (it stamps with it). */
function tabletOff(serverMs: number, gapMs: number): void {
  vi.useFakeTimers({ now: serverMs + gapMs });
  noteServerTime(new Date(serverMs).toISOString(), serverMs + gapMs);
  noteServerTime(new Date(serverMs).toISOString(), serverMs + gapMs);
  startStamping();
}

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

describe('a check charged twice on a tablet whose clock is a day off (TM-2153)', () => {
  it('offers the undo for its window on the stamped clock, a day ahead or behind', () => {
    const [row] = myDoubleCharges(doubleChargeRows([twice()]), MARISOL, TABLET_B);
    if (row === undefined) throw new Error('no notice');
    tabletOff(Date.parse(instant(22)), 27 * HOUR);
    expect(noticeOf(row, NAMES).canUndo).toBe(true);
    resetServerClock();
    tabletOff(Date.parse(instant(23)), -27 * HOUR);
    expect(noticeOf(row, NAMES).canUndo).toBe(false);
  });

  it('reads the bill among the last 12 hours on a tablet a day ahead', async () => {
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf());
    const bill = twice();
    await applyPull(db, pullOf('1', { orders: [bill] }));
    tabletOff(Date.parse(instant(300)), 27 * HOUR);
    expect((await readClosedSince(db)).map((o) => o.id)).toEqual([bill.id]);
  });
});

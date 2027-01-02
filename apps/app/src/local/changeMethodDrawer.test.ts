import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { drawerBlockOf, drawerDeciding, readTakenShift } from './changeMethodDrawer';

describe('the shift a payment was taken in, as the tablet holds it', () => {
  const doc = JSON.stringify({ id: 'shift-a', status: 'open', opened_by: 'staff-1' });

  it('is open only while the row says open; a stale row whose doc still says open is not', async () => {
    const db = openTestDb();
    await migrate(db);
    await db.query(`INSERT INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`, [
      'shift-a',
      'open',
      doc,
    ]);
    await db.query(`INSERT INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`, [
      'shift-b',
      'stale',
      doc,
    ]);
    expect((await readTakenShift(db, 'shift-a'))?.open).toBe(true);
    expect((await readTakenShift(db, 'shift-b'))?.open).toBe(false);
    expect(await readTakenShift(db, 'shift-none')).toBeNull();
  });
});

/**
 * TM-2340 (proposed, recommended default, blind loop r174): the sheet decides, before any method
 * chip, whether this tablet is the drawer that took the payment (#1829's rule, unchanged).
 */
const HERE = 'shift-a';
const OTHER = 'shift-b';

describe('where "Cambiar forma de pago" stops', () => {
  it('goes on when this tablet pays into the drawer that took the payment', () => {
    expect(drawerBlockOf(HERE, HERE, null)).toBeNull();
    expect(drawerDeciding(HERE, HERE, undefined)).toBe(false);
  });

  it('waits, showing nothing to pick, while the tablet still reads', () => {
    expect(drawerBlockOf(undefined, HERE, undefined)).toBeNull();
    expect(drawerDeciding(undefined, HERE, undefined)).toBe(true);
    expect(drawerDeciding(OTHER, HERE, undefined)).toBe(true);
    expect(drawerBlockOf(OTHER, HERE, undefined)).toBeNull();
  });

  it('names the cashier of the open drawer that took the payment', () => {
    const taken = { open: true, openedBy: 'Beto' };
    expect(drawerBlockOf(OTHER, HERE, taken)).toEqual({ kind: 'open_elsewhere', cashier: 'Beto' });
    expect(drawerDeciding(OTHER, HERE, taken)).toBe(false);
  });

  it('says the shift closed when the tablet does not hold it open', () => {
    expect(drawerBlockOf(OTHER, HERE, null)).toEqual({ kind: 'closed' });
    expect(drawerBlockOf(OTHER, HERE, { open: false, openedBy: 'Beto' })).toEqual({
      kind: 'closed',
    });
  });

  it('keeps the no-open-shift refusal when this tablet pays into nothing', () => {
    expect(drawerBlockOf(null, HERE, null)).toEqual({ kind: 'no_open_shift' });
    expect(drawerDeciding(null, HERE, undefined)).toBe(false);
  });
});

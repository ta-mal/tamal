import { describe, expect, it } from 'vitest';
import { billOf, instant, OPENED_MS } from '../../local/doubleCharge.testing';
import { id } from '../../local/fixtures.testing';
import {
  alertOf,
  corteLines,
  doubleChargeRows,
  myDoubleCharges,
  noticeOf,
  undoOutcome,
} from './doubleChargeView';

/**
 * TM-2151 (waiter loop r130): Beto charges Mesa 4 ($130.00) at 14:00:10 and Marisol, on another
 * tablet, two seconds later. Marisol's tablet tells her; Alertas and the corte of her drawer list
 * it; once her payment is taken back every one of them goes.
 */
const BETO = id(12);
const MARISOL = id(13);
const TABLET_A = id(21);
const TABLET_B = id(22);
const DRAWER_A = id(31);
const DRAWER_B = id(32);
const NAMES = new Map([
  [BETO, 'Beto Ramírez'],
  [MARISOL, 'Marisol Pérez'],
]);
const ZONE = 'America/Mexico_City';

const twice = (reversed = false) =>
  billOf(
    13000,
    [
      {
        amount: 13000,
        tip: 0,
        t: 10,
        by: BETO,
        reversed: false,
        device: TABLET_A,
        shift: DRAWER_A,
      },
      { amount: 13000, tip: 0, t: 12, by: MARISOL, reversed, device: TABLET_B, shift: DRAWER_B },
    ],
    { table_label: '4' },
  );

const mine = (staffId: string, deviceId: string) =>
  myDoubleCharges(doubleChargeRows([twice()]), staffId, deviceId);

describe('a check charged twice, as the tablets say it (TM-2151)', () => {
  it('tells only the person who took the extra payment, on the tablet she took it on', () => {
    expect(mine(MARISOL, TABLET_B)).toHaveLength(1);
    expect(mine(MARISOL, TABLET_A)).toHaveLength(0);
    expect(mine(BETO, TABLET_A)).toHaveLength(0);
  });

  it('names who charged first and when, first name only, and what her payment took', () => {
    const [row] = mine(MARISOL, TABLET_B);
    if (row === undefined) throw new Error('no notice');
    const notice = noticeOf(row, NAMES, OPENED_MS + 14_000, ZONE);
    expect(notice.title).toBe('Mesa 4: cobrada dos veces');
    expect(notice.body).toBe(
      'Esta cuenta ya la cobró Beto a las 14:00. Tu cobro de $130.00 sobra.',
    );
    expect(notice.cash).toBe('Si recibiste el efectivo, devuélveselo al cliente.');
    expect(notice.canUndo).toBe(true);
  });

  it('offers the one-tap undo only while her own "Deshacer cobro" could (10 s for cash)', () => {
    const [row] = mine(MARISOL, TABLET_B);
    if (row === undefined) throw new Error('no notice');
    expect(noticeOf(row, NAMES, Date.parse(instant(22))).canUndo).toBe(true);
    expect(noticeOf(row, NAMES, Date.parse(instant(23))).canUndo).toBe(false);
  });

  it('says "otra persona" when the tablet does not know who charged first', () => {
    const [row] = mine(MARISOL, TABLET_B);
    if (row === undefined) throw new Error('no notice');
    expect(noticeOf(row, new Map(), OPENED_MS, ZONE).body).toBe(
      'Esta cuenta ya la cobró otra persona a las 14:00. Tu cobro de $130.00 sobra.',
    );
  });

  it('Alertas reads "Mesa 4 cobrada dos veces · $130.00 de más" and goes once it is taken back', () => {
    const [row] = doubleChargeRows([twice()]);
    if (row === undefined) throw new Error('no alert');
    expect(alertOf(row, NAMES)).toEqual({
      line: 'Mesa 4 cobrada dos veces · $130.00 de más',
      who: 'Cobró Beto y luego Marisol. Se resuelve al deshacer el segundo cobro.',
    });
    expect(doubleChargeRows([twice(true)])).toEqual([]);
  });

  it('the corte of the drawer that took the extra payment names who took it, until it is undone', () => {
    expect(corteLines([twice()], DRAWER_B, NAMES)).toEqual([
      { key: id(6002), text: 'Marisol · Mesa 4 · $130.00 de más' },
    ]);
    expect(corteLines([twice()], DRAWER_A, NAMES)).toEqual([]);
    expect(corteLines([twice(true)], DRAWER_B, NAMES)).toEqual([]);
  });

  it('after the undo: done if the bill closed again, else still open; cash is handed back either way', () => {
    const [row] = mine(MARISOL, TABLET_B);
    if (row === undefined) throw new Error('no notice');
    expect(undoOutcome(row, twice(true))).toEqual({
      done: 'Mesa 4: tu cobro de $130.00 se deshizo. Devuélvele el efectivo al cliente.',
      error: null,
    });
    // Someone reversed the first payment meanwhile: the bill does not close again.
    expect(undoOutcome(row, { ...twice(true), status: 'open' })).toEqual({
      done: null,
      error:
        'Mesa 4: tu cobro se deshizo, pero la cuenta sigue abierta. Revísala en Mesas. Devuélvele el efectivo al cliente.',
    });
  });
});
